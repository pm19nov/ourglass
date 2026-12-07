/**
 * A game controller (an Xbox controller over Bluetooth, or any pad Chromium reads) as a TV remote: the D-pad or the
 * left stick are the arrows, A is OK and B is Back. Each reading of the pad becomes the same key names a keyboard or
 * the TV remote sends, so everything that listens for keys works unchanged. The Xbox / PS button sends GAMES_KEY.
 * Chromium gives Xbox, PlayStation 4 and PlayStation 5 pads the same "standard" layout, so this fits all of them.
 *
 * Pure: the page (web/src/gamepad.ts) reads the pad and hands each snapshot to `padStep`.
 */

/** The parts of a Gamepad this needs: which buttons are down and where the sticks are (-1…1). */
export interface PadSnapshot {
  pressed: readonly boolean[];
  axes: readonly number[];
}

export type PadDirection = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

export interface PadState {
  /** The direction being held, and when its next repeat is due. */
  held: PadDirection | null;
  repeatAt: number;
  /** A (OK), B (Back) and the Xbox / PS button as they were last time: they fire once per press, never repeat. */
  ok: boolean;
  back: boolean;
  guide: boolean;
}

export const PAD_IDLE: PadState = { held: null, repeatAt: 0, ok: false, back: false, guide: false };

/** The key the Xbox / PS button sends: it opens and closes the games shelf (Games mode). */
export const GAMES_KEY = 'GamesMenu';

/** Held directions repeat like a keyboard: after a pause, then steadily (scrolling a card, crossing a month). */
export const REPEAT_DELAY_MS = 450;
export const REPEAT_EVERY_MS = 160;
/** The stick counts as pushed past this, and as let go below the lower value, so a wobble near the edge can't chatter. */
export const STICK_ON = 0.6;
export const STICK_OFF = 0.35;

// The W3C "standard" layout, which Chromium gives Xbox controllers: https://w3c.github.io/gamepad/#remapping
const A = 0;
const B = 1;
const GUIDE = 16;
const DPAD: ReadonlyArray<[number, PadDirection]> = [
  [12, 'ArrowUp'],
  [13, 'ArrowDown'],
  [14, 'ArrowLeft'],
  [15, 'ArrowRight'],
];

/** The direction the D-pad or the left stick points, if any. The D-pad wins; the stick's stronger axis decides. */
export function padDirection(pad: PadSnapshot, held: PadDirection | null): PadDirection | null {
  for (const [i, dir] of DPAD) if (pad.pressed[i]) return dir;
  const x = pad.axes[0] ?? 0;
  const y = pad.axes[1] ?? 0;
  // Already holding a stick direction: keep it until the stick comes back nearly to the middle.
  if (held) {
    const along = held === 'ArrowLeft' ? -x : held === 'ArrowRight' ? x : held === 'ArrowUp' ? -y : y;
    if (along >= STICK_OFF) return held;
  }
  if (Math.max(Math.abs(x), Math.abs(y)) < STICK_ON) return null;
  return Math.abs(x) >= Math.abs(y) ? (x < 0 ? 'ArrowLeft' : 'ArrowRight') : y < 0 ? 'ArrowUp' : 'ArrowDown';
}

/** One reading of the pad: the keys to press now (DOM key names) and the state for the next reading. */
export function padStep(state: PadState, pad: PadSnapshot, now: number): { state: PadState; keys: string[] } {
  const keys: string[] = [];
  const ok = pad.pressed[A] === true;
  const back = pad.pressed[B] === true;
  const guide = pad.pressed[GUIDE] === true;
  if (ok && !state.ok) keys.push('Enter');
  if (back && !state.back) keys.push('Escape');
  if (guide && !state.guide) keys.push(GAMES_KEY);

  const dir = padDirection(pad, state.held);
  let repeatAt = state.repeatAt;
  if (dir && dir !== state.held) {
    keys.push(dir);
    repeatAt = now + REPEAT_DELAY_MS;
  } else if (dir && now >= repeatAt) {
    keys.push(dir);
    // Catch up from now, not from when it was due: a slow reading must not fire a burst.
    repeatAt = now + REPEAT_EVERY_MS;
  }
  return { state: { held: dir, repeatAt, ok, back, guide }, keys };
}

/** One connected pad as the page reads it: its layout ("standard" or not) and its buttons and sticks. */
export interface PadReading {
  mapping: string;
  pressed: readonly boolean[];
  axes: readonly number[];
}

/**
 * Every connected pad as one: whichever is in someone's hands drives the display, so a second controller (a
 * brother's, a spare left on) never gets in the way of the first, whichever order they connected in.
 *
 * A pad without the standard layout (an unknown make, an old kernel) still gets the basics: on Linux its first two
 * buttons are the bottom and right face buttons and its first two axes the left stick. Nothing else of it is used,
 * as its other buttons and axes could be anything (a trigger resting at -1 must not hold a direction).
 */
export function mergePads(pads: readonly PadReading[]): PadSnapshot {
  const pressed: boolean[] = [];
  const axes = [0, 0];
  for (const pad of pads) {
    const standard = pad.mapping === 'standard';
    const buttons = standard ? pad.pressed : pad.pressed.slice(0, 2);
    buttons.forEach((down, i) => {
      if (down) pressed[i] = true;
    });
    for (const i of [0, 1]) {
      const v = pad.axes[i] ?? 0;
      if (Number.isFinite(v) && Math.abs(v) > Math.abs(axes[i]!)) axes[i] = v;
    }
  }
  return { pressed, axes };
}

/** Whether anything on the pad is in use: the page reads it quickly while it is, slowly when it isn't. */
export function padActive(state: PadState): boolean {
  return state.held !== null || state.ok || state.back || state.guide;
}
