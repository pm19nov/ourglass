/**
 * Notifications to paired phones (Web Push). Only what a family wants, each kind on or off per phone:
 * - **events:** "Riya's PTM in 1 hour" (timed events, about an hour before);
 * - **lists:** "Riya added Milk to Groceries" (to everyone else);
 * - **tv:** "The TV didn't switch on this morning".
 *
 * The VAPID key pair is made on first use and kept in the phone folder (owner-only), never in git or .env.
 * A subscription the push service reports gone (404/410) is dropped.
 */
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { z } from 'zod';
import type { CalendarEvent } from '../../../shared/types.js';
import type { Device, DeviceStore, NotifyPrefs } from './devices.js';

export interface PushPayload {
  title: string;
  body: string;
  /** Same tag replaces an earlier notification instead of stacking. */
  tag: string;
  /** Opened when the notification is tapped (inside the app). */
  url?: string;
}

const keysSchema = z.object({ publicKey: z.string(), privateKey: z.string() });

export class PushService {
  private keys: { publicKey: string; privateKey: string } | null = null;

  constructor(
    private readonly opts: {
      file: string;
      /** Who runs this server, for push services: the phone app's address (never a personal email). */
      subject: string;
      devices: DeviceStore;
      log?: (msg: string) => void;
      send?: typeof sendNotification;
    },
  ) {}

  async init(): Promise<void> {
    try {
      this.keys = keysSchema.parse(JSON.parse(await readFile(this.opts.file, 'utf8')));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      this.keys = generateVAPIDKeys();
      await mkdir(path.dirname(this.opts.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.opts.file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(this.keys), { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, this.opts.file);
    }
  }

  publicKey(): string | null {
    return this.keys?.publicKey ?? null;
  }

  /** Sends to every device that wants this kind, except `exceptId` (the phone that caused it). */
  async notify(kind: keyof NotifyPrefs, payload: PushPayload, exceptId?: string): Promise<number> {
    const targets = this.opts.devices.list().filter((d) => d.push && d.notify[kind] && d.id !== exceptId && d.role !== 'shortcut');
    const results = await Promise.all(targets.map((d) => this.sendTo(d, payload)));
    return results.filter(Boolean).length;
  }

  private async sendTo(device: Device, payload: PushPayload): Promise<boolean> {
    if (!this.keys || !device.push) return false;
    try {
      await (this.opts.send ?? sendNotification)(device.push, JSON.stringify(payload), {
        TTL: 60 * 60,
        urgency: 'normal',
        timeout: 15_000,
        vapidDetails: { subject: this.opts.subject, publicKey: this.keys.publicKey, privateKey: this.keys.privateKey },
      });
      return true;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await this.opts.devices.update(device.id, { push: null });
        this.opts.log?.(`phone: notifications for "${device.name}" ended (the phone unsubscribed)`);
      } else {
        this.opts.log?.(`phone: a notification to "${device.name}" failed (${status ?? (err as Error).message})`);
      }
      return false;
    }
  }
}

/** Timed events starting 55–65 minutes from `now`, not reminded already. Pure, for tests. */
export function dueReminders(events: CalendarEvent[], now: number, sent: ReadonlySet<string>): CalendarEvent[] {
  return events.filter((e) => {
    if (e.allDay || e.kind === 'meal') return false;
    const start = Date.parse(e.start);
    const lead = start - now;
    return lead >= 55 * 60_000 && lead <= 65 * 60_000 && !sent.has(`${e.id}@${e.start}`);
  });
}

/** Checks every minute for events about an hour away and sends one reminder each. */
export class EventReminders {
  private sent = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly opts: {
      push: PushService;
      events: () => Promise<CalendarEvent[]>;
      people: () => Record<string, string>;
      formatTime: (iso: string) => string;
      now?: () => number;
      log?: (msg: string) => void;
    },
  ) {}

  start(): this {
    this.timer = setInterval(
      () => void this.tick().catch((err) => this.opts.log?.(`phone: reminders failed (${(err as Error).message})`)),
      60_000,
    );
    this.timer.unref();
    return this;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    const now = (this.opts.now ?? Date.now)();
    for (const [k, at] of this.sent) if (now - at > 3 * 3_600_000) this.sent.delete(k);
    const due = dueReminders(await this.opts.events(), now, new Set(this.sent.keys()));
    for (const e of due) {
      this.sent.set(`${e.id}@${e.start}`, now);
      const who = e.person === 'family' ? '' : `${this.opts.people()[e.person] ?? ''}: `;
      await this.opts.push.notify('events', {
        title: `${who}${e.title}`,
        body: `In an hour, at ${this.opts.formatTime(e.start)}`,
        tag: `event-${e.id}`,
        url: '/app/#home',
      });
    }
  }
}
