/**
 * The phone app's API contract: shapes and limits shared by the server (server/src/phone/) and the app (phone/).
 * Plain types and small pure helpers only, so the browser bundle stays tiny.
 */
import type { Person, ViewName } from './types.js';

/**
 * What a paired device may do. Checked on the server for every route, never only hidden in the app.
 * - grown-up: everything;
 * - kid: remote, lists, photos (no settings, no pairing, no calendar writes);
 * - guest: the remote only, and it expires;
 * - shortcut: a key for Siri Shortcuts (add to a list, TV on/off, show a screen).
 */
export type Role = 'grown-up' | 'kid' | 'guest' | 'shortcut';
export const ROLES: readonly Role[] = ['grown-up', 'kid', 'guest', 'shortcut'];

/** Which roles may use each area of the phone API. */
export const CAN = {
  remote: ['grown-up', 'kid', 'guest', 'shortcut'],
  home: ['grown-up', 'kid', 'guest'],
  lists: ['grown-up', 'kid'],
  addItems: ['grown-up', 'kid', 'shortcut'],
  events: ['grown-up'],
  assist: ['grown-up', 'kid'],
  photos: ['grown-up', 'kid'],
  hidePhotos: ['grown-up'],
  settings: ['grown-up'],
  devices: ['grown-up'],
  push: ['grown-up', 'kid'],
} as const satisfies Record<string, readonly Role[]>;
export type Ability = keyof typeof CAN;

export const can = (role: Role, ability: Ability): boolean => (CAN[ability] as readonly Role[]).includes(role);

export type RemoteKey = 'up' | 'down' | 'left' | 'right' | 'ok' | 'back';
export const REMOTE_KEYS: readonly RemoteKey[] = ['up', 'down', 'left', 'right', 'ok', 'back'];
/** The keyboard key the TV display already understands for each (shared/select.ts). */
export const KEY_NAMES: Record<RemoteKey, string> = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  ok: 'Enter',
  back: 'Escape',
};

export type Repeat = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';
export const REPEATS: readonly Repeat[] = ['none', 'daily', 'weekly', 'monthly', 'yearly'];

/** An event as the phone sends it: household-local date and time, never an instant (the server knows the zone). */
export interface NewEvent {
  title: string;
  calendarId: string;
  /** YYYY-MM-DD, household time. */
  date: string;
  /** HH:MM (24-hour), household time; null = all day. */
  time: string | null;
  /** Ignored for all-day events. */
  durationMinutes: number;
  repeat: Repeat;
  location?: string;
}

/** What the assistant understood from one sentence. Always shown to confirm; nothing is written from it directly. */
export type AssistResult =
  | { kind: 'event'; event: Omit<NewEvent, 'calendarId'> & { person: Person | null } }
  | { kind: 'items'; listId: string | null; items: string[] }
  | { kind: 'unclear'; message: string };

export interface Me {
  id: string;
  name: string;
  person: Person;
  role: Role;
  /** Display names for the four people colours (NAME_YOU …). */
  people: Record<Person, string>;
  features: { lists: boolean; events: boolean; assistant: boolean; push: boolean; tv: boolean };
  /** Each person's face on the TV, as a URL on this app (with a version); absent = no face yet. */
  faces?: Partial<Record<Person, string>>;
  timezone: string;
  clock: '12h' | '24h';
}

export interface PhoneEvent {
  title: string;
  person: Person;
  allDay: boolean;
  start: string;
  end: string;
}

export interface PhoneList {
  id: string;
  name: string;
  /** `for`: whose it is (Todoist assignee or "Name:"); `kids`: about the kids. */
  items: { id: string; title: string; for?: Person; kids?: boolean }[];
}

export interface Home {
  /** "morning" | "afternoon" | "evening" | "night", household time. */
  partOfDay: 'morning' | 'afternoon' | 'evening' | 'night';
  /** Today's remaining events and tomorrow's first few. */
  today: PhoneEvent[];
  tomorrow: PhoneEvent[];
  weather: { temp: number; code: number; isDay: boolean; high: number | null; low: number | null; unit: 'F' | 'C' } | null;
  lists: { id: string; name: string; count: number }[];
  /** What the TV is showing, from the display's last heartbeat; null when the display is quiet. */
  showing: { view: string; secondsAgo: number } | null;
  tv: { control: boolean; lastAction: { action: 'on' | 'off'; at: string; ok: boolean } | null } | null;
}

export interface PhonePhoto {
  id: string;
  url: string;
  width: number;
  height: number;
  /** Sent from a phone (can be deleted) rather than from the album or folder. */
  fromPhone: boolean;
  hidden: boolean;
  by: string | null;
}

export interface DeviceInfo {
  id: string;
  name: string;
  person: Person;
  role: Role;
  createdAt: string;
  lastSeenAt: string | null;
  expiresAt: string | null;
  isYou: boolean;
}

export interface Invite {
  code: string;
  url: string;
  role: Role;
  expiresAt: string;
  /** The link as a QR code (data: URL), to scan from another phone. */
  qr: string;
}

export interface Place {
  name: string;
  latitude: number;
  longitude: number;
  timezone?: string;
  admin1?: string;
  country?: string;
}

export interface SettingsResult {
  /** 'live': already on the TV. 'restart': Ourglass restarts to apply it (a few seconds). */
  applied: 'live' | 'restart';
  /** The values before the change, for Undo (secrets are never included). */
  previous: Record<string, string | null>;
}

export const VIEWS: readonly ViewName[] = ['today', 'family', 'week', 'month', 'ambient'];

/** Limits, checked on both sides. */
export const LIMITS = {
  itemChars: 200,
  itemsPerRequest: 20,
  titleChars: 120,
  sentenceChars: 300,
  deviceName: 40,
  photoBytes: 15 * 1024 * 1024,
  /** Long edge the phone resizes to before upload (the Pi stores 1920). */
  photoEdge: 2560,
};

/** Fixed header on every request that changes something: a cross-site form can't send it (CSRF). */
export const CSRF_HEADER = 'x-ourglass';
