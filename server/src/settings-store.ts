/**
 * Settings changed from a phone, applied live where possible.
 *
 * Every change goes through the setup page's rules (server/src/setup/setup.ts): only known settings, values that
 * can't break out of their line, and the whole result validated exactly as startup would, before .env is written.
 *
 * Then:
 * - **display settings** (names, place name, clock, week start, screens, photo interval, notes, world clocks) are
 *   copied into the running configuration and the display is told to fetch it again: on the TV within a second;
 * - **anything else** (accounts, links, the TV schedule, the temperature unit, whose caches are keyed by it) needs a
 *   restart, which takes a few seconds; the caller schedules it.
 */
import type { Config } from './config.js';
import { loadConfig } from './config.js';
import { parseEnv, readEnvFile, writeEnvFile } from './setup/envfile.js';
import { applyChanges, isSecret, publicSettings } from './setup/setup.js';

/** Settings the running server can take without a restart. */
export const LIVE_KEYS = new Set([
  'NAME_YOU',
  'NAME_PARTNER',
  'NAME_KIDS',
  'NAME_FAMILY',
  'LOCATION_NAME',
  'CLOCK_FORMAT',
  'WEEK_START',
  'SYSTEM_STATS',
  'VIEW_ROTATION',
  'VIEW_WEEK_HOURS',
  'PHOTO_INTERVAL_SECONDS',
  'EVENT_NOTES',
  'WORLD_CLOCKS',
]);

/** Copies the live parts of `next` into the running configuration (in place: routes hold this object). */
export function applyLive(target: Config, next: Config): void {
  target.names = { ...next.names };
  target.locationName = next.locationName;
  target.display = { ...next.display, temperatureUnit: target.display.temperatureUnit };
  target.views = next.views;
  target.photos.intervalSeconds = next.photos.intervalSeconds;
  target.calendar.notes = next.calendar.notes;
}

export type SaveResult =
  { ok: true; applied: 'live' | 'restart'; previous: Record<string, string | null> } | { ok: false; problems: string[] };

export class SettingsStore {
  /** One save at a time: a double tap waits its turn instead of racing it. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly opts: {
      envFile: string;
      config: Config;
      /** Display settings changed: tell the display. */
      onLive: () => void;
      /** Something needs a restart: the caller exits with the restart code shortly after answering. */
      onRestart: () => void;
      /** The environment the server started with (values not in .env, e.g. from systemd). */
      baseEnv?: NodeJS.ProcessEnv;
    },
  ) {}

  /** What a grown-up's phone may see: non-secret values, and which secrets are set. */
  async read(): Promise<ReturnType<typeof publicSettings>> {
    return publicSettings(parseEnv(await readEnvFile(this.opts.envFile)));
  }

  save(changes: Record<string, string | null>): Promise<SaveResult> {
    const run = this.queue.then(() => this.saveNow(changes));
    this.queue = run.catch(() => {});
    return run;
  }

  private async saveNow(changes: Record<string, string | null>): Promise<SaveResult> {
    const current = await readEnvFile(this.opts.envFile);
    const before = parseEnv(current);
    const result = applyChanges(current, changes);
    if ('problems' in result) return { ok: false, problems: result.problems };
    await writeEnvFile(this.opts.envFile, result.text);

    // For Undo: what each changed (non-secret) setting was. A secret is never sent back.
    const previous: Record<string, string | null> = {};
    for (const key of Object.keys(changes)) if (!isSecret(key)) previous[key] = before[key] ?? null;

    const live = Object.keys(changes).every((k) => LIVE_KEYS.has(k));
    if (!live) {
      this.opts.onRestart();
      return { ok: true, applied: 'restart', previous };
    }
    const fileEnv = parseEnv(result.text);
    const base = this.opts.baseEnv ?? process.env;
    applyLive(this.opts.config, loadConfig({ ...base, ...fileEnv }));
    // Keep the process environment in step, so a later merge starts from the new values.
    for (const key of Object.keys(changes)) {
      if (fileEnv[key] === undefined || fileEnv[key] === '') delete base[key];
      else base[key] = fileEnv[key];
    }
    this.opts.onLive();
    return { ok: true, applied: 'live', previous };
  }
}
