/**
 * Looking things up in the family's calendar, on this device. The model says what to look for ("January", "Riya's
 * birthday"); only what matches is sent to it, and the cards on screen are drawn from these real events, never from
 * dates the model wrote.
 */
import { formatTime, setClockFormat } from '../../../shared/format.js';
import { addDays, dateKey, isDateKey } from '../../../shared/time.js';
import { YEAR_WINDOW_DAYS } from '../calendar/household.js';
import type { CalendarEvent, ClockFormat } from '../../../shared/types.js';
import type { JarvisCard } from '../../../shared/voice.js';

export interface Search {
  /** YYYY-MM-DD, both included. */
  from: string;
  to: string;
  /** Alternatives ("diwali", "lakshmi pujan"): an event matches when it has every word of any one. Empty = everything. */
  terms: string[];
}

/** The same thing on several days (swim class each Tuesday) is one result. */
export interface Found {
  /** "E1": how the model points at it. */
  id: string;
  event: CalendarEvent;
  days: string[];
}

const words = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** Every word of the phrase begins a word of the title: "lakshmi puja" finds "Lakshmi Pujan". */
function has(title: string[], phrase: string): boolean {
  const wanted = words(phrase);
  return wanted.length > 0 && wanted.every((w) => title.some((t) => t === w || (w.length >= 3 && t.startsWith(w))));
}

const DIWALI = /^(diwali|divali|deepavali|deepawali|dipavali|dipawali)$/i;
/**
 * Festival calendars list the main day of Diwali as Lakshmi Pujan, next to "Diwali Padwa" the day after. Searched by
 * itself, "diwali" would find only the wrong one.
 */
export const withOtherNames = (s: Search): Search =>
  s.terms.some((t) => DIWALI.test(t.trim())) ? { ...s, terms: [...new Set([...s.terms, 'lakshmi puja', 'laxmi puja'])] } : s;

/** The last day that can be looked up, a day inside what is loaded. */
export const lastDay = (today: string) => addDays(today, YEAR_WINDOW_DAYS - 1);

/** Why a period can't be looked up at all, if so. */
export const outside = ({ from, to }: Search, today: string): 'past' | 'far' | null =>
  to < addDays(today, -1) ? 'past' : from > lastDay(today) ? 'far' : null;

/**
 * "May" asked in December means next May: a period that is long over moves on by whole years. One that has only just
 * passed ("last week") is really about the past, and stays.
 */
export function upcoming(s: Search, today: string): Search {
  let { from, to } = s;
  if (!isDateKey(from) || !isDateKey(to) || to >= addDays(today, -45)) return s;
  while (to < today) {
    from = nextYear(from);
    to = nextYear(to);
  }
  return { ...s, from, to };
}
/** February 29 becomes the 28th. */
const nextYear = (day: string) => `${Number(day.slice(0, 4)) + 1}${day.endsWith('-02-29') ? '-02-28' : day.slice(4)}`;

export const MAX_FOUND = 40;

/** What matches, first day first; `more` counts what didn't fit. */
export function search(events: CalendarEvent[], { from, to, terms }: Search, timezone: string): { found: Found[]; more: number } {
  if (!isDateKey(from) || !isDateKey(to) || from > to) return { found: [], more: 0 };
  // Every dinner of a month would crowd out everything else; asked for by name or for a few days, they are there.
  const meals = terms.length > 0 || addDays(from, 8) >= to;
  const groups = new Map<string, Found>();
  const rows = events
    .filter((e) => meals || e.kind !== 'meal')
    .map((e) => {
      const day = e.allDay ? e.start : dateKey(new Date(e.start), timezone);
      return { e, day, last: e.allDay ? addDays(e.end, -1) : day };
    })
    .filter(({ e, day, last }) => {
      if (day > to || last < from) return false;
      if (!terms.length) return true;
      const title = words(`${e.title} ${e.location ?? ''}`);
      return terms.some((t) => has(title, t));
    })
    .sort((a, b) => a.day.localeCompare(b.day) || Number(b.e.allDay) - Number(a.e.allDay) || a.e.start.localeCompare(b.e.start));
  for (const { e, day } of rows) {
    const time = e.allDay ? '' : new Intl.DateTimeFormat('en-GB', { timeZone: timezone, timeStyle: 'short' }).format(new Date(e.start));
    const key = [e.title, e.person, time].join('\n');
    const seen = groups.get(key);
    if (!seen) groups.set(key, { id: '', event: e, days: [day] });
    else if (!seen.days.includes(day)) seen.days.push(day);
  }
  const all = [...groups.values()];
  return { found: all.slice(0, MAX_FOUND).map((f, i) => ({ ...f, id: `E${i + 1}` })), more: Math.max(0, all.length - MAX_FOUND) };
}

const inUtc = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(new Date(`${day}T00:00:00Z`));

/** "Tue, Jan 5 · 5:00 PM", "Jan 5, Jan 12, Jan 19 +2 · 5:00 PM", with the year when it isn't this one's. */
export function foundCard({ event: e, days }: Found, now: Date, timezone: string, clock: ClockFormat): JarvisCard {
  setClockFormat(clock);
  const first = days[0]!;
  // A date months away needs its year; "Jan 5" next week doesn't.
  const year = first > addDays(dateKey(now, timezone), 180) ? ({ year: 'numeric' } as const) : {};
  const last = e.allDay ? addDays(e.end, -1) : first;
  const when =
    days.length > 1
      ? days
          .slice(0, 3)
          .map((d) => inUtc(d, { month: 'short', day: 'numeric' }))
          .join(', ') + (days.length > 3 ? ` +${days.length - 3}` : '')
      : inUtc(first, { weekday: 'short', month: 'short', day: 'numeric', ...year }) +
        (last > first ? ` – ${inUtc(last, { month: 'short', day: 'numeric' })}` : '');
  return {
    kind: 'event',
    title: e.title,
    detail: [when, e.allDay ? '' : formatTime(new Date(e.start), timezone)].filter(Boolean).join(' · '),
    person: e.person,
  };
}
