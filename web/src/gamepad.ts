/**
 * A game controller drives the display like the TV remote (shared/gamepad.ts): its presses are sent as the same key
 * events, so the select mode, the full-screen cards and the settings QR code all work without knowing about it.
 *
 * Browsers have no "button pressed" event for pads, only a snapshot to read, so this reads it on a timer, but only
 * while a pad is connected: quickly (20×/s) for a while after it was used, slowly (4×/s) once it sits idle, and not
 * at all once it disconnects (an Xbox controller switches itself off after 15 idle minutes). Each read is a few
 * microseconds and never draws anything.
 */
import { PAD_IDLE, type PadState, padActive, padStep } from '../../shared/gamepad.js';

const FAST_MS = 50;
const SLOW_MS = 250;
/** Stay quick this long after the last press, so a pause between presses doesn't make the next one feel late. */
const AWAKE_MS = 10_000;

export function watchGamepads(): void {
  if (typeof navigator.getGamepads !== 'function') return;
  let timer: number | undefined;
  let state: PadState = PAD_IDLE;
  let lastUsed = 0;

  const firstPad = (): Gamepad | null => {
    try {
      return [...navigator.getGamepads()].find((p): p is Gamepad => p !== null && p.connected) ?? null;
    } catch {
      return null; // a permissions policy can forbid gamepads
    }
  };

  const press = (key: string) => {
    // From the focused element, so window listeners in both phases see it, exactly as with a real key.
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  };

  const read = () => {
    timer = undefined;
    const pad = firstPad();
    if (!pad) {
      state = PAD_IDLE;
      return; // stop: gamepadconnected starts it again
    }
    const now = performance.now();
    if (!document.hidden) {
      const step = padStep(state, { pressed: pad.buttons.map((b) => b.pressed), axes: pad.axes }, now);
      state = step.state;
      if (step.keys.length || padActive(state)) lastUsed = now;
      for (const key of step.keys) {
        try {
          press(key);
        } catch (err) {
          console.warn('[gamepad]', err); // a handler's error must not stop the pad
        }
      }
    }
    timer = window.setTimeout(read, now - lastUsed < AWAKE_MS ? FAST_MS : SLOW_MS);
  };

  const start = () => {
    if (timer === undefined) read();
  };
  window.addEventListener('gamepadconnected', () => {
    lastUsed = performance.now();
    start();
  });
  // A disconnect needs nothing: the next read finds no pad and stops. Another pad may still be connected.
  window.addEventListener('gamepaddisconnected', start);
  start(); // a pad used before this page loaded (after a reload) is already listed
}
