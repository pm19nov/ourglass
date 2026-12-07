import { describe, expect, it } from 'vitest';
import {
  GAMES_KEY,
  mergePads,
  PAD_IDLE,
  type PadSnapshot,
  type PadState,
  REPEAT_DELAY_MS,
  REPEAT_EVERY_MS,
  padActive,
  padDirection,
  padStep,
} from '../shared/gamepad.js';

/** A pad with the given standard-layout buttons down and the left stick at (x, y). */
function pad(buttons: number[] = [], x = 0, y = 0): PadSnapshot {
  const pressed = Array.from({ length: 18 }, (_, i) => buttons.includes(i));
  return { pressed, axes: [x, y, 0, 0] };
}

/** Feeds readings in order; returns every key pressed, with the time it came. */
function run(readings: Array<[number, PadSnapshot]>): Array<[number, string]> {
  let state: PadState = PAD_IDLE;
  const out: Array<[number, string]> = [];
  for (const [t, p] of readings) {
    const step = padStep(state, p, t);
    state = step.state;
    for (const k of step.keys) out.push([t, k]);
  }
  return out;
}

describe('padStep', () => {
  it('A is OK and B is Back, once per press however long it is held', () => {
    expect(
      run([
        [0, pad([0])],
        [50, pad([0])],
        [2000, pad([0])],
        [2050, pad()],
        [2100, pad([1])],
        [3000, pad([1])],
      ]),
    ).toEqual([
      [0, 'Enter'],
      [2100, 'Escape'],
    ]);
  });

  it('the D-pad sends arrows', () => {
    const keys = run([
      [0, pad([12])],
      [50, pad()],
      [100, pad([13])],
      [150, pad()],
      [200, pad([14])],
      [250, pad()],
      [300, pad([15])],
    ]);
    expect(keys.map(([, k]) => k)).toEqual(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
  });

  it('a held direction repeats like a keyboard: after a pause, then steadily', () => {
    const readings: Array<[number, PadSnapshot]> = [];
    for (let t = 0; t <= 1000; t += 50) readings.push([t, pad([15])]);
    const times = run(readings).map(([t]) => t);
    expect(times[0]).toBe(0);
    expect(times[1]).toBeGreaterThanOrEqual(REPEAT_DELAY_MS);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(REPEAT_EVERY_MS);
    expect(times).toEqual([0, 450, 650, 850]); // due at 450, then 610 and 810 (read at 650, 850); 1010 is after the last
  });

  it('a late reading fires one repeat, not a burst to catch up', () => {
    expect(
      run([
        [0, pad([15])],
        [5000, pad([15])],
        [5050, pad([15])],
      ]),
    ).toEqual([
      [0, 'ArrowRight'],
      [5000, 'ArrowRight'],
    ]);
  });

  it('switching direction fires the new one at once', () => {
    expect(
      run([
        [0, pad([14])],
        [100, pad([15])],
      ]),
    ).toEqual([
      [0, 'ArrowLeft'],
      [100, 'ArrowRight'],
    ]);
  });

  it('A and a direction together send both', () => {
    expect(run([[0, pad([0, 13])]]).map(([, k]) => k)).toEqual(['Enter', 'ArrowDown']);
  });

  it('nothing pressed sends nothing and is idle', () => {
    const step = padStep(PAD_IDLE, pad(), 0);
    expect(step.keys).toEqual([]);
    expect(padActive(step.state)).toBe(false);
    expect(padActive(padStep(PAD_IDLE, pad([0]), 0).state)).toBe(true);
  });
});

describe('padDirection: the left stick', () => {
  it('needs a firm push, and the stronger axis wins', () => {
    expect(padDirection(pad([], 0.5, 0), null)).toBeNull();
    expect(padDirection(pad([], 0.9, 0.2), null)).toBe('ArrowRight');
    expect(padDirection(pad([], -0.3, -0.8), null)).toBe('ArrowUp');
    expect(padDirection(pad([], 0.1, 0.7), null)).toBe('ArrowDown');
  });

  it('stays held until it comes back nearly to the middle, so a wobble at the edge does not chatter', () => {
    expect(padDirection(pad([], 0.5, 0), 'ArrowRight')).toBe('ArrowRight');
    expect(padDirection(pad([], 0.2, 0), 'ArrowRight')).toBeNull();
    const wobble = run([
      [0, pad([], 0.7)],
      [50, pad([], 0.55)],
      [100, pad([], 0.65)],
      [150, pad([], 0.5)],
    ]);
    expect(wobble).toEqual([[0, 'ArrowRight']]);
  });

  it('the D-pad wins over the stick', () => {
    expect(padDirection(pad([14], 0.9, 0), null)).toBe('ArrowLeft');
  });
});

describe('mergePads: every connected controller at once', () => {
  const idle = (mapping = 'standard') => ({ mapping, ...pad() });

  it('lets the controller in use drive, whichever slot it is in', () => {
    const used = { mapping: 'standard', ...pad([0], 0.9, 0) };
    for (const pads of [
      [idle(), used],
      [used, idle()],
    ]) {
      expect(padStep(PAD_IDLE, mergePads(pads), 0).keys.sort()).toEqual(['ArrowRight', 'Enter']);
    }
  });

  it('takes the stick pushed furthest, so a resting stick never cancels a pushed one', () => {
    const merged = mergePads([
      { mapping: 'standard', ...pad([], 0.1, -0.05) },
      { mapping: 'standard', ...pad([], -0.8, 0.2) },
    ]);
    expect(merged.axes).toEqual([-0.8, 0.2]);
  });

  it('gives an unknown pad only OK, Back and the stick, never its other buttons', () => {
    const raw = { mapping: '', pressed: Array.from({ length: 17 }, (_, i) => i === 1 || i >= 12), axes: [0, 0.9, -1, 0, 0, -1] };
    const merged = mergePads([raw]);
    expect(merged.pressed.filter(Boolean)).toHaveLength(1);
    expect(padStep(PAD_IDLE, merged, 0).keys.sort()).toEqual(['ArrowDown', 'Escape']);
  });

  it('is nothing at all with no pads, and ignores broken readings', () => {
    expect(padStep(PAD_IDLE, mergePads([]), 0).keys).toEqual([]);
    expect(mergePads([{ mapping: 'standard', pressed: [], axes: [Number.NaN, 0] }]).axes).toEqual([0, 0]);
  });
});
