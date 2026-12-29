/** Data shapes shared by the server and the display. */

import type { WorldClock } from './worldClock.js';

/** `kids` is the children's colour (daycare, school, their appointments), named by NAME_KIDS. */
export type Person = 'you' | 'partner' | 'kids' | 'family';
export const PEOPLE: readonly Person[] = ['you', 'partner', 'kids', 'family'];

/**
 * A calendar event, normalised from whatever the source was.
 * - Timed events: `start`/`end` are ISO 8601 instants (with offset or Z).
 * - All-day events: `start`/`end` are local dates `YYYY-MM-DD`, end exclusive (iCalendar style).
 */
export interface CalendarEvent {
  id: string;
  title: string;
  person: Person;
  allDay: boolean;
  start: string;
  end: string;
  location?: string;
  /** The event's notes, cleaned for the wall (server/src/calendar/notes.ts). Left out when EVENT_NOTES=off. */
  notes?: string;
  /** "meal" for entries from a meal-plan calendar: shown as dinner etc., never as a normal event. */
  kind?: 'meal';
}

export interface WeatherNow {
  temp: number;
  code: number;
  isDay: boolean;
}

export interface WeatherDay {
  /** Local date, YYYY-MM-DD. */
  date: string;
  code: number;
  high: number;
  low: number;
  precipChance: number | null;
  /** Local wall time, YYYY-MM-DDTHH:mm. */
  sunrise: string;
  sunset: string;
}

export interface WeatherHour {
  /** Local wall time, YYYY-MM-DDTHH:mm. */
  time: string;
  temp: number;
  code: number;
  precipChance: number | null;
}

export type TemperatureUnit = 'F' | 'C';

/** Temperatures are in `unit` throughout (whatever TEMPERATURE_UNIT asked Open-Meteo for). */
export interface Weather {
  unit: TemperatureUnit;
  current: WeatherNow;
  daily: WeatherDay[];
  /** The next 12 hours, starting with the current hour. */
  hourly: WeatherHour[];
}

/** Every data endpoint wraps its payload so the display knows how fresh it is. */
export interface Sourced<T> {
  data: T;
  /** When the data was last fetched successfully (ISO instant). */
  fetchedAt: string;
  /** True when the latest refresh failed and this is cached data. */
  stale: boolean;
  source: string;
}

/** A photo ready to show: already downloaded, resized and stored on the device. */
export interface Photo {
  id: string;
  url: string;
  /** Small pre-blurred copy: the photo's background when shown whole, and what the glass panes show. */
  blurUrl: string;
  width: number;
  height: number;
  /** When the photo was taken (ISO instant), if known. */
  takenAt: string | null;
  caption: string | null;
  /** The most interesting point (faces, detail) as fractions 0–1 of width and height; crops keep it in view. */
  focusX: number;
  focusY: number;
}

/** One unchecked item on a household list (a Todoist task). Ticked off in Todoist or from a paired phone. */
export interface TodoItem {
  id: string;
  title: string;
  /** Who added it: the phone app's note, else Todoist's own record (shared/people.ts). */
  by?: Person;
  /** Whose it is: the Todoist assignee, else a "Name:" title prefix. */
  for?: Person;
  /** About the kids: one of them is named in the title ("Maya laundry"). */
  kids?: boolean;
  /** When it was added (ISO instant). */
  addedAt?: string;
  /** Added from a paired phone (which already told the TV), not in Todoist or by an assistant. */
  fromPhone?: boolean;
}

/** An item ticked off today, kept on screen (faded) until midnight. */
export interface DoneItem {
  id: string;
  title: string;
  /** Who ticked it off: the phone app's tick log, else Todoist's record. */
  by?: Person;
  for?: Person;
  kids?: boolean;
  /** When (ISO instant). */
  at: string;
}

/** A household list: a Todoist section ("Grocery") or a project without sections. Items in Todoist's order. */
export interface TodoList {
  id: string;
  name: string;
  items: TodoItem[];
  /** Where a new item for this list goes in Todoist (the phone app adds items). */
  projectId?: string;
  sectionId?: string | null;
  /** Ticked off today (household time), newest first. */
  done?: DoneItem[];
  /** How many were ticked off since the week began (WEEK_START). */
  doneThisWeek?: number;
}

export type ViewName = 'today' | 'family' | 'week' | 'month' | 'ambient';

/** When each view is shown. Times are minutes after midnight in the household zone. */
export interface ViewSchedule {
  /** The week view is shown from `from` until `to` (e.g. 5:00–10:00 AM); null turns it off. */
  week: { from: number; to: number } | null;
  /** Views shown in turn, each for its minutes, looping in step with the clock. One entry = no rotation. */
  rotation: { view: ViewName; minutes: number }[];
}

export interface DisplayConfig {
  timezone: string;
  /** Place name shown with the weather, e.g. "Brooklyn". Empty hides it. */
  locationName: string;
  /** Each person's name, and their face (a URL under /faces/, versioned) once one is set from a phone. */
  people: Record<Person, { name: string; face?: string }>;
  photoIntervalSeconds: number;
  views: ViewSchedule;
  temperatureUnit: TemperatureUnit;
  clock: ClockFormat;
  /** First column of the month grid: 0 = Sunday, 1 = Monday. */
  weekStart: WeekStart;
  /** Night mode (dimmed, clock only), minutes after midnight: the TV's off hours when Ourglass controls the TV. */
  night: { from: number; to: number };
  /** System stats pill: always, only when something needs attention (heat, low power, memory), or never. */
  systemStats: SystemStatsMode;
  /** Other time zones (WORLD_CLOCKS), shown on the clock's full-screen card. */
  worldClocks: WorldClock[];
  /** Games mode is on (GAMES=on): the controller's Xbox / PS button opens the games shelf. */
  games: boolean;
  /** The phone app is on (PHONE_APP=on): ⚙ on the device card shows "Add a phone" instead of the setup page. */
  phoneApp?: boolean;
  /** Jarvis is on (VOICE=on): the device card shows the microphone and its switch. */
  voice?: boolean;
  /** Changes on every server start; the display reloads itself when it changes (new code or settings). */
  serverVersion: string;
}

export type ClockFormat = '12h' | '24h';
export type WeekStart = 0 | 1;
export type SystemStatsMode = 'on' | 'alerts' | 'off';

/** Health of the device running the server (the Pi): what the stats pill shows. */
export interface SystemStats {
  /** Busy share of all CPU cores since the previous sample, 0–100. */
  cpuPercent: number | null;
  /** Memory in use (total minus available), 0–100. */
  memoryPercent: number | null;
  memoryUsedMb: number | null;
  memoryTotalMb: number | null;
  /** SoC temperature in °C, if the device reports one (Raspberry Pi and most Linux boards do). */
  temperatureC: number | null;
  /** Raspberry Pi firmware flags (`vcgencmd get_throttled`); null elsewhere. */
  power: { underVoltage: boolean; throttled: boolean; everUnderVoltage: boolean } | null;
  load1: number;
  uptimeSeconds: number;
  /** When this sample was taken (ISO instant). */
  sampledAt: string;
}
