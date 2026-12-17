/**
 * The live demo (GitHub Pages): the real display, fed by made-up data instead of a server.
 * Built with VITE_DEMO=1 (`npm run build:demo`). Times follow the visitor's own clock and time zone.
 */
import { sampleEvents } from '../../shared/sample.js';
import { addDays, dateKey, zonedParts } from '../../shared/time.js';
import type { CalendarEvent, DisplayConfig, Photo, Sourced, SystemStats, TodoList, Weather } from '../../shared/types.js';

export const DEMO = import.meta.env.VITE_DEMO === '1';

const tz = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
  } catch {
    return 'America/New_York';
  }
})();

/** "America/New_York" → "New York". */
const city = tz.split('/').at(-1)?.replace(/_/g, ' ') ?? '';
const fahrenheit = /^America\/|^Pacific\/Honolulu/.test(tz);
const BASE = import.meta.env.BASE_URL;
const query = new URLSearchParams(location.search);
/** ?at=08:40 fakes the time on the display; the made-up weather follows it (day or night). */
const atHour = Number(/^(?:\d{4}-\d{2}-\d{2}T)?(\d{1,2}):\d{2}$/.exec(query.get('at') ?? '')?.[1] ?? NaN);

const config: DisplayConfig = {
  timezone: tz,
  locationName: city === 'UTC' ? '' : city,
  people: { you: { name: 'Sam' }, partner: { name: 'Priya' }, kids: { name: 'Maya' }, family: { name: 'Family' } },
  photoIntervalSeconds: 10,
  views: {
    week: null,
    rotation: [
      { view: 'today', minutes: 1 },
      { view: 'family', minutes: 1 },
      { view: 'week', minutes: 1 },
      { view: 'month', minutes: 1 },
      { view: 'ambient', minutes: 1 },
    ],
  },
  temperatureUnit: fahrenheit ? 'F' : 'C',
  clock: fahrenheit ? '12h' : '24h',
  weekStart: fahrenheit ? 0 : 1,
  systemStats: 'on',
  worldClocks: [
    { label: 'London', timeZone: 'Europe/London' },
    { label: 'Mumbai', timeZone: 'Asia/Kolkata' },
    { label: 'Tokyo', timeZone: 'Asia/Tokyo' },
  ],
  night: { from: 22 * 60, to: 5 * 60 },
  games: false,
  serverVersion: 'demo',
};

/** Photos generated at build time (scripts/demo-assets.mjs): 16:9 landscapes and one portrait. */
const PHOTOS: [string, number, number, number][] = [
  ['dusk', 1920, 1080, 0.55],
  ['lagoon', 1920, 1080, 0.3],
  ['tall-pines', 1080, 1440, 0.5],
  ['ember', 1920, 1080, 0.5],
];

function sourced<T>(data: T, source: string): Sourced<T> {
  return { data, fetchedAt: new Date().toISOString(), stale: false, source };
}

function events(now: Date): CalendarEvent[] {
  const today = dateKey(now, tz);
  return [
    ...sampleEvents(now, tz),
    // A celebration today shows off the greeting and the sparkles.
    { id: 'demo-bday', title: 'Maya’s birthday', person: 'family', allDay: true, start: today, end: addDays(today, 1) },
    { id: 'demo-fest', title: 'Diwali', person: 'family', allDay: true, start: addDays(today, 12), end: addDays(today, 13) },
  ];
}

function weather(now: Date): Weather {
  const today = dateKey(now, tz);
  const hour = Number.isNaN(atHour) ? zonedParts(now, tz).hour : atHour;
  const t = (f: number) => (fahrenheit ? f : Math.round(((f - 32) * 5) / 9));
  const codes = [1, 2, 3, 61, 0, 2, 71];
  const highs = [58, 61, 55, 49, 52, 60, 44];
  return {
    unit: fahrenheit ? 'F' : 'C',
    current: { temp: t(52), code: hour >= 6 && hour < 18 ? 1 : 0, isDay: hour >= 6 && hour < 18 },
    daily: codes.map((code, i) => {
      const date = addDays(today, i);
      return {
        date,
        code,
        high: t(highs[i]!),
        low: t(highs[i]! - 14),
        precipChance: code >= 61 ? 70 : 10,
        sunrise: `${date}T06:58`,
        sunset: `${date}T16:51`,
      };
    }),
    hourly: [],
  };
}

/** A shared Todoist project with two sections, as a household would have it. */
/** Made-up lists: who added each item, whose it is, and what was ticked off this morning. */
function lists(now: Date): TodoList[] {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  return [
    {
      id: 'demo-grocery',
      name: 'Grocery',
      items: [
        { id: 'g0', title: 'Milk', by: 'partner', addedAt: ago(40) },
        { id: 'g1', title: 'Eggs', by: 'you', addedAt: ago(300) },
        { id: 'g2', title: 'Bananas', by: 'partner', addedAt: ago(1500) },
        { id: 'g3', title: 'Paneer', by: 'you', addedAt: ago(2000) },
        { id: 'g4', title: 'Coriander', by: 'partner', addedAt: ago(2100) },
        { id: 'g5', title: 'Coffee beans', by: 'you', addedAt: ago(3000) },
        { id: 'g6', title: 'Dish soap', by: 'partner', addedAt: ago(4000) },
      ],
      done: [{ id: 'gd0', title: 'Bread', by: 'you', at: ago(20) }],
      doneThisWeek: 6,
    },
    {
      id: 'demo-chores',
      name: 'Chores',
      items: [
        { id: 'c0', title: 'Laundry', for: 'partner', by: 'partner', addedAt: ago(200) },
        { id: 'c1', title: 'Pack Maya’s lunchbox', for: 'you', kids: true, by: 'partner', addedAt: ago(600) },
        { id: 'c2', title: 'Water the plants', for: 'you', by: 'you', addedAt: ago(900) },
        { id: 'c3', title: 'Take out recycling', by: 'you', addedAt: ago(1300) },
        { id: 'c4', title: 'Maya’s swim bag', kids: true, by: 'partner', addedAt: ago(1400) },
      ],
      done: [
        { id: 'cd0', title: 'Unload the dishwasher', for: 'you', by: 'you', at: ago(55) },
        { id: 'cd1', title: 'Vacuum upstairs', for: 'partner', by: 'partner', at: ago(95) },
      ],
      doneThisWeek: 9,
    },
  ];
}

let wobble = 0;
function system(): SystemStats {
  wobble++;
  const wave = (base: number, amp: number) => Math.round(base + amp * Math.sin(wobble / 2));
  return {
    cpuPercent: wave(9, 4),
    memoryPercent: wave(41, 2),
    memoryUsedMb: 1600,
    memoryTotalMb: 3800,
    temperatureC: wave(51, 2),
    power: { underVoltage: false, throttled: false, everUnderVoltage: false },
    load1: 0.4,
    uptimeSeconds: 86_400,
    sampledAt: new Date().toISOString(),
  };
}

/** Answers the display's API requests locally. */
export async function demoApi<T>(path: string): Promise<T> {
  const now = new Date();
  const answers: Record<string, () => unknown> = {
    '/api/config': () => config,
    '/api/weather': () => sourced(weather(now), 'weather'),
    '/api/events': () => sourced(events(now), 'calendar'),
    '/api/photos': () =>
      sourced(
        // ?photo=lagoon shows just that one (for screenshots and recordings).
        PHOTOS.filter(([name]) => !query.get('photo') || name === query.get('photo')).map(([name, width, height, focusX]): Photo => ({
          id: name,
          url: `${BASE}demo/${name}.jpg`,
          blurUrl: `${BASE}demo/${name}.blur.jpg`,
          width,
          height,
          takenAt: null,
          caption: null,
          focusX,
          focusY: 0.5,
        })),
        'photos',
      ),
    '/api/system': () => system(),
    '/api/lists': () => sourced(lists(now), 'lists'),
  };
  const answer = answers[path];
  if (!answer) throw new Error(`${path} is not part of the demo`);
  return answer() as T;
}
