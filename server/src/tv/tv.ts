/**
 * Runs the TV schedule: wakes the TV when Ourglass starts during the "on" hours (retrying while the TV re-announces
 * itself after a reboot), and switches it on and off at the scheduled times. See shared/tvSchedule.ts for the rules.
 */
import { type TvSchedule, type TvScheduleState, tvAction, wakeOnStart } from '../../../shared/tvSchedule.js';
import type { CecController, TvPower, TvStatus } from './cec.js';

export interface TvManagerOptions {
  cec: Pick<CecController, 'wake' | 'standby' | 'power' | 'status'>;
  schedule: TvSchedule;
  timezone: string;
  log?: (msg: string) => void;
  now?: () => number;
  /** For tests: how long to wait between start-up wake attempts. */
  retryMs?: number;
  /**
   * Something is using the TV right now (a game in Games mode): a scheduled "off" waits until it ends, then happens,
   * so a late game neither gets cut off nor leaves the TV on all night.
   */
  busy?: () => boolean;
}

/** After a reboot the TV may take a while to accept commands: keep trying for this long. */
const WAKE_TRIES = 12;

export class TvManager {
  private state: TvScheduleState = { lastOn: null, lastOff: null };
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastAction: { action: 'on' | 'off'; at: string; ok: boolean } | null = null;
  private stopped = false;
  /** A scheduled "off" that came due while the TV was busy. */
  private offPending = false;

  constructor(private readonly opts: TvManagerOptions) {}

  status(): TvStatus & { lastAction: TvManager['lastAction']; onAt: number | null; offAt: number | null } {
    return { ...this.opts.cec.status(), lastAction: this.lastAction, onAt: this.opts.schedule.onAt, offAt: this.opts.schedule.offAt };
  }

  /** Starts the schedule (checked every minute) and, during the "on" hours, wakes the TV. */
  start(): this {
    const now = () => new Date(this.opts.now?.() ?? Date.now());
    if (wakeOnStart(now(), this.opts.timezone, this.opts.schedule)) void this.wakeWithRetry();
    // Don't re-run today's actions that start-up already covers (e.g. starting at 06:31 just woke the TV).
    this.state = tvAction(now(), this.opts.timezone, this.opts.schedule, this.state).state;
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref();
    return this;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  /** One scheduled check (every minute). */
  async tick(): Promise<void> {
    const r = tvAction(new Date(this.opts.now?.() ?? Date.now()), this.opts.timezone, this.opts.schedule, this.state);
    this.state = r.state;
    if (r.action === 'on') this.offPending = false;
    if (r.action === 'off') this.offPending = true;
    else if (r.action) await this.act(r.action);
    if (this.offPending && !this.opts.busy?.()) {
      this.offPending = false;
      await this.act('off');
    } else if (r.action === 'off') this.opts.log?.('tv: off is due, waiting for the game to end');
  }

  /** Wakes the TV, retrying while it re-announces itself (after a reboot); stops once it reports "on". */
  async wakeWithRetry(): Promise<boolean> {
    for (let i = 0; i < WAKE_TRIES && !this.stopped; i++) {
      if (await this.act('on', i === 0)) {
        const power: TvPower = await this.opts.cec.power();
        if (power === 'on') return true;
      }
      await new Promise((r) => setTimeout(r, this.opts.retryMs ?? 15_000));
    }
    this.opts.log?.('tv: could not wake the TV (is HDMI-CEC on in the TV settings?)');
    return false;
  }

  private async act(action: 'on' | 'off', logIt = true): Promise<boolean> {
    let ok = false;
    try {
      ok = action === 'on' ? await this.opts.cec.wake() : await this.opts.cec.standby();
    } catch {
      ok = false;
    }
    this.lastAction = { action, at: new Date(this.opts.now?.() ?? Date.now()).toISOString(), ok };
    if (logIt)
      this.opts.log?.(`tv: ${action === 'on' ? 'switching the TV on' : 'putting the TV in standby'}${ok ? '' : ' (no CEC TV found)'}`);
    return ok;
  }
}
