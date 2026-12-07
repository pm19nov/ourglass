/**
 * Whether anyone is using a controller while a game plays, so a game left running ends by itself (GAME_IDLE_MS). An
 * Xbox controller switches itself off when idle (the launcher's "no controller" rule ends the game then), but a
 * PlayStation controller connected to a computer stays on until its battery runs out, so presence alone can't tell.
 *
 * Reads the kernel's joystick devices (/dev/input/js*, readable by the `input` group): each holds the pad's button
 * and stick changes as 8-byte events. They are opened non-blocking and drained on each check (every 2 s while a game
 * plays), so nothing waits on a device and no thread is held; the game reads the same pads through its own handles.
 */
import { closeSync, constants, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import path from 'node:path';

// struct js_event (linux/joystick.h): u32 time, s16 value, u8 type, u8 number.
const EVENT_BYTES = 8;
const JS_EVENT_BUTTON = 0x01;
const JS_EVENT_AXIS = 0x02;
/** Set on the events the kernel sends when a device is opened, describing where everything rests: not a use. */
const JS_EVENT_INIT = 0x80;
/** A stick or D-pad pushed at least halfway; smaller readings are a resting stick's drift. */
const AXIS_USED = 16_384;

/** Whether these joystick events (whole events only) include a real press or push. */
export function jsEventsShowUse(buf: Uint8Array, length: number): boolean {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let at = 0; at + EVENT_BYTES <= length; at += EVENT_BYTES) {
    const type = view.getUint8(at + 6);
    if (type & JS_EVENT_INIT) continue;
    if (type === JS_EVENT_BUTTON && view.getInt16(at + 4, true) === 1) return true;
    if (type === JS_EVENT_AXIS && Math.abs(view.getInt16(at + 4, true)) >= AXIS_USED) return true;
  }
  return false;
}

export interface InputActivity {
  /**
   * Since the last call: true if a controller was used, false if one could be read and wasn't, null if there is
   * nothing to read (no pad, or no permission), which never counts as idle.
   */
  poll(): boolean | null;
  /** Lets go of every device (no game is playing). */
  close(): void;
}

export class JoystickActivity implements InputActivity {
  private readonly open = new Map<string, number>();
  private readonly buf = new Uint8Array(EVENT_BYTES * 64);

  constructor(
    private readonly devDir = '/dev/input',
    private readonly sysDir = '/sys/class/input',
  ) {}

  poll(): boolean | null {
    let names: string[];
    try {
      names = readdirSync(this.devDir).filter((n) => /^js\d+$/.test(n));
    } catch {
      names = [];
    }
    for (const [name, fd] of this.open) if (!names.includes(name)) this.drop(name, fd);
    for (const name of names) {
      if (this.open.has(name) || this.isMotionSensor(name)) continue;
      try {
        this.open.set(name, openSync(path.join(this.devDir, name), constants.O_RDONLY | constants.O_NONBLOCK));
      } catch {
        // Not readable (permissions) or gone already: it simply doesn't count.
      }
    }
    if (this.open.size === 0) return null;
    let used = false;
    for (const [name, fd] of this.open) {
      try {
        // Drain everything queued since last time. A full buffer means there may be more.
        for (;;) {
          const n = readSync(fd, this.buf, 0, this.buf.length, null);
          if (n > 0 && jsEventsShowUse(this.buf, n)) used = true;
          if (n < this.buf.length) break;
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EAGAIN') this.drop(name, fd); // unplugged: ENODEV
      }
    }
    return this.open.size === 0 ? null : used;
  }

  close(): void {
    for (const [name, fd] of this.open) this.drop(name, fd);
  }

  /** A PlayStation controller's motion sensors are a device of their own, always "moving": never a sign of play. */
  private isMotionSensor(name: string): boolean {
    try {
      return /motion sensors/i.test(readFileSync(path.join(this.sysDir, name, 'device', 'name'), 'utf8'));
    } catch {
      return false;
    }
  }

  private drop(name: string, fd: number): void {
    this.open.delete(name);
    try {
      closeSync(fd);
    } catch {
      // already closed
    }
  }
}
