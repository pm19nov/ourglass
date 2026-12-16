/**
 * Adding events from the phone app, to the family's iCloud calendars (CalDAV).
 *
 * - One-off timed events are written in UTC (unambiguous). Repeating timed events are written in the household's
 *   zone by name (TZID), so "every Tuesday at 5" stays at 5 through daylight-saving changes; iCloud, Apple Calendar
 *   and our own reader (calendar/ics.ts) all resolve IANA zone names.
 * - All-day events use dates, end exclusive, as iCalendar requires.
 * - Calendars are offered by an opaque id (a hash of their address); addresses never leave the server.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { NewEvent, Repeat } from '../../../shared/phone.js';
import { addDays, zonedToInstant } from '../../../shared/time.js';
import type { CalDavClient, CalendarInfo } from './caldav.js';

/** RFC 5545 TEXT: backslash, semicolon, comma and newlines escaped. */
export function escapeText(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Lines longer than 75 octets are folded (CRLF + space), never inside a UTF-8 character. */
export function fold(line: string): string {
  const out: string[] = [];
  let current = '';
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += n;
  }
  out.push(current);
  return out.join('\r\n ');
}

const utc = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
const dateOnly = (key: string) => key.replace(/-/g, '');
const RRULE: Record<Exclude<Repeat, 'none'>, string> = {
  daily: 'FREQ=DAILY',
  weekly: 'FREQ=WEEKLY',
  monthly: 'FREQ=MONTHLY',
  yearly: 'FREQ=YEARLY',
};

/** "2026-12-17", "17:30" → "20261217T173000" (wall time, for a TZID property). */
const local = (date: string, time: string) => `${dateOnly(date)}T${time.replace(':', '')}00`;

export interface EventIcsInput extends Omit<NewEvent, 'calendarId'> {
  uid: string;
  timezone: string;
  now: Date;
  /** "Added by Riya with Ourglass" */
  note?: string;
}

/** The iCalendar text for one event. Validates times; throws on anything impossible. */
export function buildEventIcs(e: EventIcsInput): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date)) throw new Error('invalid date');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Ourglass//Phone app//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${e.uid}`,
    `DTSTAMP:${utc(e.now)}`,
    `SUMMARY:${escapeText(e.title.trim())}`,
  ];
  if (e.time === null) {
    lines.push(`DTSTART;VALUE=DATE:${dateOnly(e.date)}`, `DTEND;VALUE=DATE:${dateOnly(addDays(e.date, 1))}`);
  } else {
    const m = /^(\d{2}):(\d{2})$/.exec(e.time);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error('invalid time');
    const minutes = Math.round(e.durationMinutes);
    if (!(minutes >= 5 && minutes <= 24 * 60)) throw new Error('invalid duration');
    const start = zonedToInstant(e.date, Number(m[1]), Number(m[2]), e.timezone);
    const end = new Date(start.getTime() + minutes * 60_000);
    if (e.repeat === 'none') {
      lines.push(`DTSTART:${utc(start)}`, `DTEND:${utc(end)}`);
    } else {
      // Wall-clock end in the same zone (the duration may cross midnight).
      const endParts = new Intl.DateTimeFormat('en-CA', {
        timeZone: e.timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(end);
      const part = (t: string) => endParts.find((p) => p.type === t)?.value ?? '00';
      const endDate = `${part('year')}-${part('month')}-${part('day')}`;
      lines.push(
        `DTSTART;TZID=${e.timezone}:${local(e.date, e.time)}`,
        `DTEND;TZID=${e.timezone}:${local(endDate, `${part('hour')}:${part('minute')}`)}`,
      );
    }
  }
  if (e.repeat !== 'none') lines.push(`RRULE:${RRULE[e.repeat]}`);
  if (e.location?.trim()) lines.push(`LOCATION:${escapeText(e.location.trim())}`);
  if (e.note) lines.push(`DESCRIPTION:${escapeText(e.note)}`);
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

export interface WritableCalendar {
  id: string;
  name: string;
  color: string | null;
  /** Whose account it is in ('you' or 'partner'). */
  owner: 'you' | 'partner';
}

const calendarId = (url: string) => createHash('sha256').update(url).digest('base64url').slice(0, 16);

/** Lists the calendars a phone may add to, creates events, and undoes them. */
export class EventWriter {
  private calendars: { at: number; list: (WritableCalendar & { url: string; client: CalDavClient })[] } | null = null;
  /** Events created here, by uid, for Undo (an hour is plenty). */
  private created = new Map<string, { url: string; client: CalDavClient; at: number }>();

  constructor(
    private readonly opts: {
      accounts: { person: 'you' | 'partner'; client: CalDavClient }[];
      /** CALENDARS_HIDE and CALENDARS_MEALS: never offered. */
      skip: string[];
      timezone: () => string;
      now?: () => number;
    },
  ) {}

  private get now(): number {
    return (this.opts.now ?? Date.now)();
  }

  available(): boolean {
    return this.opts.accounts.length > 0;
  }

  async list(): Promise<WritableCalendar[]> {
    return (await this.load()).map(({ id, name, color, owner }) => ({ id, name, color, owner }));
  }

  private async load() {
    if (this.calendars && this.now - this.calendars.at < 10 * 60_000) return this.calendars.list;
    const skip = new Set(this.opts.skip.map((s) => s.trim().toLowerCase()));
    const all = await Promise.all(
      this.opts.accounts.map(async ({ person, client }) =>
        (await client.listCalendars())
          .filter((c: CalendarInfo) => !skip.has(c.name.trim().toLowerCase()))
          .map((c) => ({ id: calendarId(c.url), name: c.name, color: c.color, owner: person, url: c.url, client })),
      ),
    );
    this.calendars = { at: this.now, list: all.flat() };
    return this.calendars.list;
  }

  /** Creates the event; returns its uid (for Undo). */
  async create(event: NewEvent, note: string): Promise<string> {
    const target = (await this.load()).find((c) => c.id === event.calendarId);
    if (!target) throw new UnknownCalendarError();
    const uid = randomUUID();
    const ics = buildEventIcs({ ...event, uid, timezone: this.opts.timezone(), now: new Date(this.now), note });
    const url = await target.client.putEvent(target.url, uid, ics);
    this.sweep();
    this.created.set(uid, { url, client: target.client, at: this.now });
    return uid;
  }

  /** Deletes an event created here in the last hour. False when it isn't one of ours. */
  async undo(uid: string): Promise<boolean> {
    this.sweep();
    const made = this.created.get(uid);
    if (!made) return false;
    await made.client.deleteEvent(made.url);
    this.created.delete(uid);
    return true;
  }

  private sweep(): void {
    for (const [uid, e] of this.created) if (this.now - e.at > 60 * 60_000) this.created.delete(uid);
  }
}

export class UnknownCalendarError extends Error {
  constructor() {
    super('That calendar is not available. Pick another one.');
    this.name = 'UnknownCalendarError';
  }
}
