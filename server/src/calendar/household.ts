/**
 * Collects events from both adults' iCloud accounts into one list:
 * hides calendars by name, marks shared calendars as "family", and removes duplicates
 * (a shared calendar shows up in both accounts).
 */
import { z } from 'zod';
import type { CalendarEvent, Person } from '../../../shared/types.js';
import { MONTHS_AHEAD, monthGrid, shiftMonth } from '../../../shared/calendarGrid.js';
import { addDays, dateKey, startOfDay } from '../../../shared/time.js';
import type { CalendarClient } from './caldav.js';
import { expandCalendarData } from './ics.js';

export interface CalendarAccount {
  person: 'you' | 'partner';
  client: CalendarClient;
}

export interface CalendarRules {
  /** Calendar names to leave out (case-insensitive), e.g. "Work". */
  hidden: readonly string[];
  /** Calendar names to colour as family (case-insensitive), e.g. "Family". */
  family: readonly string[];
  /** Calendar names to colour as the kids' (case-insensitive), e.g. "Kids". */
  kids?: readonly string[];
  /** Calendar names holding the meal plan (case-insensitive), e.g. "Meals". */
  meals?: readonly string[];
}

export type CalendarRole = Person | 'hidden' | 'meals';

export interface CalendarChoice {
  account: Person;
  name: string;
  shownAs: CalendarRole;
}

const norm = (s: string) => s.trim().toLowerCase();

export function classify(name: string, owner: 'you' | 'partner', rules: CalendarRules): CalendarRole {
  if (rules.hidden.some((h) => norm(h) === norm(name))) return 'hidden';
  if (rules.meals?.some((m) => norm(m) === norm(name))) return 'meals';
  if (rules.kids?.some((k) => norm(k) === norm(name))) return 'kids';
  if (rules.family.some((f) => norm(f) === norm(name))) return 'family';
  return owner;
}

/**
 * The window the display needs: yesterday through a week ahead, and the month grids from this month through
 * MONTHS_AHEAD months ahead (the month screen pages forward), for either week start (a few extra days, so the
 * server needn't know which one the display uses).
 */
export function calendarWindow(now: Date, timezone: string): { start: Date; end: Date } {
  const today = dateKey(now, timezone);
  const last = shiftMonth(today, MONTHS_AHEAD);
  const grids = [monthGrid(today, 0), monthGrid(today, 1), monthGrid(last, 0), monthGrid(last, 1)];
  const from = [addDays(today, -1), ...grids.map((g) => g.start)].sort()[0]!;
  const to = [addDays(today, 8), ...grids.map((g) => g.end)].sort().at(-1)!;
  return { start: startOfDay(from, timezone), end: startOfDay(to, timezone) };
}

/** For looking things up (Jarvis): yesterday through 18 months ahead, so every yearly thing is in it at least once. */
export const YEAR_WINDOW_DAYS = 548;
export function yearWindow(now: Date, timezone: string): { start: Date; end: Date } {
  const today = dateKey(now, timezone);
  return { start: startOfDay(addDays(today, -1), timezone), end: startOfDay(addDays(today, YEAR_WINDOW_DAYS), timezone) };
}

export async function fetchHouseholdEvents(
  accounts: readonly CalendarAccount[],
  rules: CalendarRules,
  now: Date,
  timezone: string,
  onError?: (message: string, err: unknown) => void,
  { start, end } = calendarWindow(now, timezone),
): Promise<CalendarEvent[]> {
  const lists: CalendarEvent[][] = [];

  // Any account failing fails the whole refresh, so the display keeps the last complete
  // picture rather than silently dropping one person's events.
  for (const account of accounts) {
    for (const cal of await account.client.listCalendars()) {
      const role = classify(cal.name, account.person, rules);
      if (role === 'hidden') continue;
      const data = await account.client.fetchCalendarData(cal.url, start, end);
      const meal = role === 'meals';
      lists.push(
        expandCalendarData(data, {
          person: meal ? 'family' : role,
          ...(meal ? { kind: 'meal' as const } : {}),
          rangeStart: start,
          rangeEnd: end,
          timezone,
          onError,
        }),
      );
    }
  }
  return mergeEvents(lists);
}

/**
 * Combines event lists from every source. The same occurrence (same UID and start) seen in more
 * than one place — a shared iCloud calendar, or an invite on both partners' calendars — is shown
 * once; if it came from different people it is coloured as family.
 */
export function mergeEvents(lists: readonly (readonly CalendarEvent[])[]): CalendarEvent[] {
  const byId = new Map<string, CalendarEvent>();
  for (const list of lists) {
    for (const event of list) {
      const seen = byId.get(event.id);
      byId.set(event.id, seen ? (seen.person !== event.person ? { ...seen, person: 'family' } : seen) : event);
    }
  }
  return [...byId.values()].sort((a, b) => a.start.localeCompare(b.start));
}

/** EVENT_NOTES=off: the events without their notes, so notes never reach the screen. */
export function withoutNotesIf(drop: boolean, events: CalendarEvent[]): CalendarEvent[] {
  if (!drop) return events;
  return events.map(({ notes: _notes, ...event }) => event);
}

export async function listHouseholdCalendars(accounts: readonly CalendarAccount[], rules: CalendarRules): Promise<CalendarChoice[]> {
  const out: CalendarChoice[] = [];
  for (const account of accounts) {
    for (const cal of await account.client.listCalendars()) {
      out.push({ account: account.person, name: cal.name, shownAs: classify(cal.name, account.person, rules) });
    }
  }
  return out;
}

export const calendarEventsSchema: z.ZodType<CalendarEvent[]> = z.array(
  z.object({
    id: z.string(),
    title: z.string(),
    person: z.enum(['you', 'partner', 'kids', 'family']),
    allDay: z.boolean(),
    start: z.string(),
    end: z.string(),
    location: z.string().optional(),
    notes: z.string().optional(),
    kind: z.literal('meal').optional(),
  }),
);
