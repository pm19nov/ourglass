/**
 * Runs the TV schedule: wakes the TV when Ourglass starts during the "on" hours and at the morning switch-on time
 * (each wake is checked: retried until the TV reports "on"), and puts it in standby at the evening time. It also logs
 * when the HDMI line comes and goes, so a TV that dropped into deep standby shows up in the journal with a time.
 * See shared/tvSchedule.ts for the rules.
 */
import { type TvSchedule, type TvScheduleState, tvAction, wakeOnStart } from '../../../shared/tvSchedule.js';
import { type CecController, type TvPower, type TvStatus, TvNotAnswering } from './cec.js';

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
  /** Whether the TV holds the HDMI line up (readHdmiConnected); null where that can't be read. */
  hdmi?: () => Promise<boolean | null>;
  /** Every wake attempt failed (the phone app sends a notification). */
  onWakeFailed?: () => void;
}

/** After a reboot, or from standby, the TV may take a while to accept commands: keep trying for this long. */
const WAKE_TRIES = 12;

export class TvManager {
  private state: TvScheduleState = { lastOn: null, lastOff: null };
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastAction: { action: 'on' | 'off'; at: string; ok: boolean } | null = null;
  private stopped = false;
  /** A scheduled "off" that came due while the TV was busy. */
  private offPending = false;
  /** A wake (with its retries) is running: don't start a second one. */
  private waking: Promise<boolean> | null = null;
  /** Last HDMI line state seen, to log changes. */
  private hdmi: boolean | null = null;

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
    void this.checkHdmi();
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
    await this.checkHdmi();
    if (r.action === 'on') {
      this.offPending = false;
      void this.wakeWithRetry(); // runs on its own: the minute check carries on meanwhile
    }
    if (r.action === 'off') this.offPending = true;
    if (this.offPending && !this.opts.busy?.()) {
      this.offPending = false;
      await this.act('off');
    } else if (r.action === 'off') this.opts.log?.('tv: off is due, waiting for the game to end');
  }

  /** Wakes the TV, retrying while it re-announces itself (after a reboot); stops once it reports "on". */
  wakeWithRetry(): Promise<boolean> {
    this.waking ??= this.wakeUntilOn().finally(() => (this.waking = null));
    return this.waking;
  }

  /** Standby now (from a phone). True when the TV acknowledged it. */
  async switchOff(): Promise<boolean> {
    this.offPending = false;
    return (await this.act('off')) === 'ok';
  }

  private async wakeUntilOn(): Promise<boolean> {
    let why = '';
    for (let i = 0; i < WAKE_TRIES && !this.stopped; i++) {
      const r = await this.act('on', i === 0);
      if (r === 'ok') {
        const power: TvPower = await this.opts.cec.power();
        if (power === 'on') {
          this.opts.log?.(i === 0 ? 'tv: the TV is on' : `tv: the TV is on (after ${i + 1} tries)`);
          return true;
        }
        why = `it says it is ${power === 'unknown' ? 'in an unknown state' : 'in standby'}`;
      } else why = r === 'no-tv' ? 'no CEC TV found on HDMI' : 'the TV did not answer';
      await new Promise((r) => setTimeout(r, this.opts.retryMs ?? 15_000));
    }
    this.lastAction = { action: 'on', at: new Date(this.opts.now?.() ?? Date.now()).toISOString(), ok: false };
    this.opts.log?.(`tv: could not wake the TV (${why}): it may be in deep standby, so switch it on with its remote`);
    if (!this.stopped) this.opts.onWakeFailed?.();
    return false;
  }

  /** Logs when the HDMI line comes or goes (the TV unplugged, switched off at the wall, or in deep standby). */
  private async checkHdmi(): Promise<void> {
    const now = (await this.opts.hdmi?.()) ?? null;
    if (now === null || now === this.hdmi) return;
    if (this.hdmi !== null || !now)
      this.opts.log?.(`tv: HDMI ${now ? 'connected' : 'disconnected (the TV is off at the wall or in deep standby)'}`);
    this.hdmi = now;
  }

  private async act(action: 'on' | 'off', logIt = true): Promise<'ok' | 'no-tv' | 'no-answer'> {
    let r: 'ok' | 'no-tv' | 'no-answer';
    try {
      r = (action === 'on' ? await this.opts.cec.wake() : await this.opts.cec.standby()) ? 'ok' : 'no-tv';
    } catch (err) {
      r = err instanceof TvNotAnswering ? 'no-answer' : 'no-tv';
    }
    this.lastAction = { action, at: new Date(this.opts.now?.() ?? Date.now()).toISOString(), ok: r === 'ok' };
    const note = { ok: '', 'no-tv': ' (no CEC TV found)', 'no-answer': ' (the TV did not answer)' }[r];
    if (logIt) this.opts.log?.(`tv: ${action === 'on' ? 'switching the TV on' : 'putting the TV in standby'}${note}`);
    return r;
  }
}
