/**
 * A game controller drives the display like the TV remote (shared/gamepad.ts): its presses are sent as the same key
 * events, so the select mode, the full-screen cards and the settings QR code all work without knowing about it.
 *
 * Browsers have no "button pressed" event for pads, only a snapshot to read, so this reads it on a timer, but only
 * while a pad is connected: quickly (20×/s) for a while after it was used, slowly (4×/s) once it sits idle, and not
 * at all once it disconnects (an Xbox controller switches itself off after 15 idle minutes) or while a game has the
 * controller (Games mode). Each read is a few microseconds and never draws anything. Every connected pad counts
 * (mergePads), so a second controller never gets in the way.
 */
import { mergePads, PAD_IDLE, type PadReading, type PadState, padActive, padStep } from '../../shared/gamepad.js';

const FAST_MS = 50;
const SLOW_MS = 250;
/** Stay quick this long after the last press, so a pause between presses doesn't make the next one feel late. */
const AWAKE_MS = 10_000;

export interface GamepadWatch {
  /** While a game runs the pad is the game's: stop reading it. */
  suspend(suspended: boolean): void;
}

export function watchGamepads(): GamepadWatch {
  let timer: number | undefined;
  let state: PadState = PAD_IDLE;
  let lastUsed = 0;
  let suspended = false;
  /** The next read only notes what is held (buttons still down from the game must not press anything here). */
  let seed = false;
  const supported = typeof navigator.getGamepads === 'function';

  const readPads = (): PadReading[] => {
    try {
      return [...navigator.getGamepads()]
        .filter((p): p is Gamepad => p !== null && p.connected)
        .map((p) => ({ mapping: p.mapping, pressed: p.buttons.map((b) => b.pressed), axes: p.axes }));
    } catch {
      return []; // a permissions policy can forbid gamepads
    }
  };

  const press = (key: string) => {
    // From the focused element, so window listeners in both phases see it, exactly as with a real key.
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  };

  const read = () => {
    timer = undefined;
    const pads = suspended ? [] : readPads();
    if (pads.length === 0) {
      state = PAD_IDLE;
      return; // stop: gamepadconnected (or the end of the game) starts it again
    }
    const now = performance.now();
    if (!document.hidden) {
      const step = padStep(state, mergePads(pads), now);
      // Seeding: remember what is held, with a direction's repeat far off, and press nothing.
      state = seed ? { ...step.state, repeatAt: step.state.held ? Number.POSITIVE_INFINITY : 0 } : step.state;
      if (step.keys.length || padActive(state)) lastUsed = now;
      if (!seed) {
        for (const key of step.keys) {
          try {
            press(key);
          } catch (err) {
            console.warn('[gamepad]', err); // a handler's error must not stop the pad
          }
        }
      }
      seed = false;
    }
    timer = window.setTimeout(read, now - lastUsed < AWAKE_MS ? FAST_MS : SLOW_MS);
  };

  const start = () => {
    if (supported && !suspended && timer === undefined) read();
  };
  window.addEventListener('gamepadconnected', () => {
    lastUsed = performance.now();
    start();
  });
  // A disconnect needs nothing: the next read finds no pad and stops. Another pad may still be connected.
  window.addEventListener('gamepaddisconnected', start);
  start(); // a pad used before this page loaded (after a reload) is already listed

  return {
    suspend(on) {
      if (on === suspended) return;
      suspended = on;
      clearTimeout(timer);
      timer = undefined;
      state = PAD_IDLE;
      if (!on) {
        seed = true;
        lastUsed = performance.now();
        start();
      }
    },
  };
}
