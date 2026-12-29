/**
 * Calendar links (iCalendar feeds): Google Calendar's secret or public iCal address, school and
 * club "webcal" links, Outlook published calendars. Read-only, no sign-in.
 *
 * Configured in .env, one variable per feed; the name comes from the variable:
 *   CALENDAR_FEED_DAYCARE="family|https://calendar.google.com/calendar/ical/.../basic.ics"
 *   CALENDAR_FEED_SWIM_CLASS="webcal://example.com/swim.ics"      (person defaults to family)
 *   CALENDAR_FEED_MARATHI_FESTIVALS="preset:marathi-festivals"    (see presets.ts)
 *
 * A feed can drop events by words in their titles (whole words, any case), with a variable named after it:
 *   CALENDAR_SKIP_DAYCARE="birthday, weekly, open house"
 * and keep some of those anyway (keep wins over skip):
 *   CALENDAR_KEEP_DAYCARE="closed, closing"
 */
import type { CalendarEvent, Person } from '../../../shared/types.js';
import { addDays, dateKey } from '../../../shared/time.js';
import { calendarWindow } from './household.js';
import { expandCalendarData } from './ics.js';
import { PRESETS } from './presets.js';

export interface Feed {
  /** Display name derived from the variable: CALENDAR_FEED_SWIM_CLASS → "Swim class". */
  name: string;
  /** Variable suffix, stable id for cache files: "swim_class". */
  key: string;
  person: Person;
  /** "meal" when the link is a meal plan (value "meals|…"). */
  kind?: 'meal';
  url: string;
  /** Keep only these source titles (lower-case key), shown under the mapped title. */
  only?: Record<string, string>;
  /** Drop events whose title contains any of these words or phrases (whole words, any case). */
  skip?: string[];
  /** Never drop events with these words or phrases, even when they match `skip`. */
  keep?: string[];
  /** Fixed-date all-day events to add every year. */
  yearly?: { month: number; day: number; title: string }[];
}

const PREFIX = 'CALENDAR_FEED_';
const FILTERS = { CALENDAR_SKIP_: 'skip', CALENDAR_KEEP_: 'keep' } as const;
const ROLES = new Set(['you', 'partner', 'kids', 'family', 'meals']);
export const MAX_FEED_BYTES = 20 * 1024 * 1024;

/** Reads every CALENDAR_FEED_* variable. Throws one readable message listing all problems. */
export function parseFeeds(env: NodeJS.ProcessEnv): Feed[] {
  const feeds: Feed[] = [];
  const problems: string[] = [];
  for (const [variable, raw] of Object.entries(env)) {
    if (!variable.startsWith(PREFIX) || !raw?.trim()) continue;
    const suffix = variable.slice(PREFIX.length);
    if (!/^[A-Z0-9_]+$/.test(suffix)) {
      problems.push(`  ${variable}: use only A–Z, 0–9 and _ after ${PREFIX}`);
      continue;
    }
    const value = raw.trim();
    const bar = value.indexOf('|');
    const personPart = bar >= 0 ? value.slice(0, bar).trim().toLowerCase() : 'family';
    const urlPart = (bar >= 0 ? value.slice(bar + 1) : value).trim();
    if (!ROLES.has(personPart)) {
      problems.push(`  ${variable}: must start with you, partner, kids, family or meals (got "${personPart}")`);
      continue;
    }
    const words = suffix.toLowerCase().split('_').filter(Boolean).join(' ');
    const meal = personPart === 'meals';
    const base = {
      name: words.charAt(0).toUpperCase() + words.slice(1),
      key: suffix.toLowerCase(),
      person: (meal ? 'family' : personPart) as Person,
      ...(meal ? { kind: 'meal' as const } : {}),
    };
    if (urlPart.toLowerCase().startsWith('preset:')) {
      const preset = PRESETS[urlPart.slice('preset:'.length).trim().toLowerCase()];
      if (!preset) {
        problems.push(`  ${variable}: unknown preset (available: ${Object.keys(PRESETS).join(', ')})`);
        continue;
      }
      feeds.push({ ...base, url: preset.url, only: preset.only, yearly: preset.yearly });
      continue;
    }
    let url: URL;
    try {
      url = new URL(urlPart.replace(/^webcals?:\/\//i, 'https://'));
    } catch {
      problems.push(`  ${variable}: not a valid link. In .env, wrap the value in double quotes`);
      continue;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      problems.push(`  ${variable}: link must start with https://, http:// or webcal://`);
      continue;
    }
    feeds.push({ ...base, url: url.href });
  }
  for (const [variable, raw] of Object.entries(env)) {
    const prefix = (Object.keys(FILTERS) as (keyof typeof FILTERS)[]).find((p) => variable.startsWith(p));
    if (!prefix || !raw?.trim()) continue;
    const key = variable.slice(prefix.length).toLowerCase();
    const feed = feeds.find((f) => f.key === key);
    if (!feed) {
      problems.push(`  ${variable}: no calendar link named ${PREFIX}${key.toUpperCase()}`);
      continue;
    }
    feed[FILTERS[prefix]] = parseWords(raw);
  }
  if (problems.length) throw new Error(`Invalid calendar feeds (see .env.example):\n${problems.join('\n')}`);
  return feeds.sort((a, b) => a.name.localeCompare(b.name));
}

export async function downloadFeed(url: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(url, {
    signal: AbortSignal.timeout(30_000),
    headers: { accept: 'text/calendar, text/plain;q=0.9, */*;q=0.1' },
  });
  if (res.status === 404 || res.status === 410) throw new Error('calendar link no longer exists (was it reset or unpublished?)');
  if (res.status === 401 || res.status === 403)
    throw new Error('calendar link is not public (for Google, use the "Secret address in iCal format")');
  if (!res.ok) throw new Error(`calendar link responded ${res.status}`);
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_FEED_BYTES) throw new Error('calendar feed is too large');
  const text = await res.text();
  if (text.length > MAX_FEED_BYTES) throw new Error('calendar feed is too large');
  if (!text.includes('BEGIN:VCALENDAR')) {
    throw new Error('link is a web page, not a calendar feed (copy the "iCal" / ".ics" address instead)');
  }
  return text;
}

export async function fetchFeedEvents(
  feed: Feed,
  now: Date,
  timezone: string,
  fetchImpl: typeof fetch = fetch,
  onError?: (message: string, err: unknown) => void,
  { start, end } = calendarWindow(now, timezone),
): Promise<CalendarEvent[]> {
  const text = await downloadFeed(feed.url, fetchImpl);
  const events = expandCalendarData([text], {
    person: feed.person,
    ...(feed.kind ? { kind: feed.kind } : {}),
    rangeStart: start,
    rangeEnd: end,
    timezone,
    onError,
  });
  const kept = skipEvents(curate(events, feed.only), feed.skip, feed.keep);
  return [...kept, ...yearlyEvents(feed, dateKey(start, timezone), dateKey(end, timezone))];
}

/** "Birthday, open  house," → ["birthday", "open house"]. */
export function parseWords(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/\s+/g, ' '))
    .filter(Boolean);
}

/**
 * Drops events whose title has a skip phrase as whole words ("class" hides "Piano Class", not "Classes Resume"),
 * unless it also has a keep phrase ("closed" keeps "School Closed/Happy Birthday America" despite "birthday").
 */
export function skipEvents(events: CalendarEvent[], skip?: readonly string[], keep: readonly string[] = []): CalendarEvent[] {
  if (!skip?.length) return events;
  const skips = skip.map(phrase);
  const keeps = keep.map(phrase);
  return events.filter((e) => keeps.some((re) => re.test(e.title)) || !skips.some((re) => re.test(e.title)));
}

/** A whole-word, any-case, any-spacing matcher for a phrase; symbols match literally. */
function phrase(p: string): RegExp {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${p.split(' ').map(escape).join('\\s+')}(?![\\p{L}\\p{N}])`, 'iu');
}

/** Keeps only the listed titles, renamed; one entry per title per day (sources sometimes list variants). */
function curate(events: CalendarEvent[], only: Record<string, string> | undefined): CalendarEvent[] {
  if (!only) return events;
  const seen = new Set<string>();
  const out: CalendarEvent[] = [];
  for (const e of events) {
    const title = only[e.title.trim().toLowerCase()];
    if (!title || seen.has(`${title}|${e.start}`)) continue;
    seen.add(`${title}|${e.start}`);
    out.push({ ...e, title });
  }
  return out;
}

/** Fixed-date all-day events (e.g. Maharashtra Din, 1 May) for each date in [fromKey, toKey). */
function yearlyEvents(feed: Feed, fromKey: string, toKey: string): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  const pad = (n: number) => String(n).padStart(2, '0');
  for (const y of new Set([Number(fromKey.slice(0, 4)), Number(toKey.slice(0, 4))])) {
    for (const { month, day, title } of feed.yearly ?? []) {
      const key = `${y}-${pad(month)}-${pad(day)}`;
      if (key < fromKey || key >= toKey) continue;
      out.push({ id: `${feed.key}|${title}|${key}`, title, person: feed.person, allDay: true, start: key, end: addDays(key, 1) });
    }
  }
  return out;
}
