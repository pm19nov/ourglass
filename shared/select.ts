/**
 * Selecting and opening things with the TV remote: the arrows, OK and Back only.
 *
 *   browsing  ──any key──►  selecting  ──OK──►  open (full screen)
 *   (the schedule)          arrows move; past       ◀ ▶ previous/next, ▲ ▼ scroll
 *                           a side edge, the next screen; ▼ past the bottom, the page dots
 *             ◄────Back─────            ◄──Back──
 *
 * Pure, so the key map and the spatial moves are tested without a browser. The display (web/src/glass.ts) marks
 * selectable elements with a focus key and hands their on-screen boxes to `nearest`.
 */

export type Mode = { kind: 'browse' } | { kind: 'select'; focus: string | null } | { kind: 'open'; target: string };

export type RemoteKey = 'ok' | 'back' | 'left' | 'right' | 'up' | 'down';
export type Direction = 'left' | 'right' | 'up' | 'down';

/** Selecting with nothing pressed for this long goes back to browsing (and the screen schedule). */
export const SELECT_IDLE_MS = 30_000;
/** A full-screen card left open this long closes by itself, so nobody leaves the display stuck on it. */
export const OPEN_IDLE_MS = 2 * 60_000;

/** On a Pi the TV remote's OK and Back arrive as Enter and Escape (deploy/ourglass-remote.hwdb). */
export function remoteKey(key: string): RemoteKey | null {
  switch (key) {
    case 'Enter':
    case 'Select':
      return 'ok';
    case 'Escape':
    case 'BrowserBack':
    case 'GoBack':
      return 'back';
    case 'ArrowLeft':
      return 'left';
    case 'ArrowRight':
      return 'right';
    case 'ArrowUp':
      return 'up';
    case 'ArrowDown':
      return 'down';
    default:
      return null;
  }
}

/** What a selectable thing is: `kind|id|day`, e.g. "event|abc123|2026-12-05", "list|grocery|", "weather||". */
export interface FocusKey {
  /** `pages`: the carousel's page dots (◀ ▶ switch screens); `month`: the month title (◀ ▶ switch months). */
  kind: 'weather' | 'event' | 'day' | 'list' | 'system' | 'pages' | 'month';
  id: string;
  day: string;
}

export function focusKey(kind: FocusKey['kind'], id = '', day = ''): string {
  return `${kind}|${id}|${day}`;
}

/** Splits a focus key; the id may itself contain "|" (calendar ids are free text). */
export function parseFocusKey(key: string): FocusKey {
  const first = key.indexOf('|');
  const last = key.lastIndexOf('|');
  return { kind: key.slice(0, first) as FocusKey['kind'], id: key.slice(first + 1, last), day: key.slice(last + 1) };
}

export interface Box {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The selectable thing in `direction` from `from`: among those whose centre lies that way, the closest, where
 * sideways distance counts double (pressing ▶ prefers the item level with you over a nearer one further down).
 * Null when nothing lies that way: the highlight stays put.
 */
export function nearest(boxes: readonly Box[], from: string, direction: Direction): string | null {
  const a = boxes.find((b) => b.key === from);
  if (!a) return boxes[0]?.key ?? null;
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  let best: { key: string; score: number } | null = null;
  for (const b of boxes) {
    if (b.key === from) continue;
    const bx = b.x + b.w / 2;
    const by = b.y + b.h / 2;
    const ahead = direction === 'left' ? ax - bx : direction === 'right' ? bx - ax : direction === 'up' ? ay - by : by - ay;
    // Must actually lie that way: past the middle, and not merely overlapping on the axis we move along.
    const overlapping =
      direction === 'left' || direction === 'right'
        ? Math.abs(bx - ax) < Math.min(a.w, b.w) / 4
        : Math.abs(by - ay) < Math.min(a.h, b.h) / 4;
    if (ahead <= 0 || overlapping) continue;
    const sideways = direction === 'left' || direction === 'right' ? Math.abs(by - ay) : Math.abs(bx - ax);
    // Within a cone that way, unless the two line up (a tall pane beside a short row): ▶ at the end of the week
    // strip must not drop to a row far below it.
    const lineUp = direction === 'left' || direction === 'right' ? b.y < a.y + a.h && a.y < b.y + b.h : b.x < a.x + a.w && a.x < b.x + b.w;
    if (!lineUp && sideways > ahead) continue;
    const score = ahead + 2 * sideways;
    if (!best || score < best.score) best = { key: b.key, score };
  }
  return best?.key ?? null;
}

/**
 * ◀ ▶ while a card is open: the previous or next thing of the same kind on the screen (the next event, the other
 * list, the next day), in the screen's reading order. Stays put at either end.
 */
export function sibling(keys: readonly string[], current: string, step: 1 | -1): string {
  const kind = parseFocusKey(current).kind;
  const same = keys.filter((k) => parseFocusKey(k).kind === kind);
  const i = same.indexOf(current);
  if (i === -1) return current;
  return same[Math.min(same.length - 1, Math.max(0, i + step))]!;
}

/** Selectable things that are controls (◀ ▶ act on them) rather than things that open as a card. */
export function isControl(key: string): boolean {
  const kind = parseFocusKey(key).kind;
  return kind === 'pages' || kind === 'month';
}

/** Where the highlight lands on pressing OK: the screen's suggested item (the next event), else the first. */
export function initialFocus(keys: readonly string[], preferred: string | null): string | null {
  if (preferred && keys.includes(preferred)) return preferred;
  return keys[0] ?? null;
}
