/**
 * Releases on the Pi: each version lives in its own folder (`~/ourglass/releases/<id>`), `current` points at the one
 * running, and `.env` and `data/` stay in `~/ourglass`. deploy/activate.sh switches `current`, restarts, and uses
 * {@link assessRollout} to decide whether the new version works or must be rolled back.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** A release id: what `RELEASE` holds and the folder name under releases/ (e.g. `v0.2.0`, `20261129-104500-3d72598`). */
export const RELEASE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The id of the code that is running: the `RELEASE` file next to its package.json (written when a release is packed),
 * or null when running from a plain checkout.
 */
export function currentRelease(from = path.dirname(fileURLToPath(import.meta.url))): string | null {
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'package.json'))) {
      try {
        const id = readFileSync(path.join(dir, 'RELEASE'), 'utf8').trim();
        return RELEASE_ID.test(id) ? id : null;
      } catch {
        return null;
      }
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/** The parts of /api/health a rollout looks at. */
export interface RolloutHealth {
  release?: string | null;
  uptimeSeconds: number;
  display: { lastSeenSecondsAgo: number; uptimeSeconds: number } | null;
}

/** A display that checked in this recently counts as running (heartbeats come every 30 s). */
const DISPLAY_ALIVE_SECONDS = 90;

/** Before switching: is a screen attached and drawing? If so, the new version must bring it back too. */
export function displayIsAlive(h: RolloutHealth | null): boolean {
  return !!h?.display && h.display.lastSeenSecondsAgo <= DISPLAY_ALIVE_SECONDS;
}

export interface RolloutOptions {
  /** The release that should now be answering. */
  release: string;
  /** Whether the screen must reload onto the new version (see {@link displayIsAlive}). */
  needDisplay: boolean;
  /** The new server must answer within this long (it takes a few seconds; one that crashes at start never does). */
  startSeconds: number;
  /** The server must keep answering this long without restarting (a crash loop also answers now and then). */
  stableSeconds: number;
  /** Give up after this long. The display reloads when it next polls /api/config (every minute), so allow ~3 min. */
  timeoutSeconds: number;
}

export const DEFAULT_ROLLOUT: Omit<RolloutOptions, 'release' | 'needDisplay'> = {
  startSeconds: 60,
  stableSeconds: 20,
  timeoutSeconds: 180,
};

export interface RolloutState {
  startedAt: number;
  /** Since when the new server has answered without restarting. */
  upSince: number | null;
  /** Its uptime at the last answer, and when that was: a smaller uptime than the time since predicts means a restart. */
  lastUptime: number | null;
  lastSeenAt: number;
  restarts: number;
}

export const initialRollout = (now: number): RolloutState => ({
  startedAt: now,
  upSince: null,
  lastUptime: null,
  lastSeenAt: now,
  restarts: 0,
});

export type RolloutVerdict = { status: 'waiting'; detail: string } | { status: 'healthy' } | { status: 'failed'; reason: string };

/** One check (every couple of seconds): `health` is the parsed /api/health, or null when the server didn't answer. */
export function assessRollout(
  health: RolloutHealth | null,
  state: RolloutState,
  now: number,
  opts: RolloutOptions,
): { state: RolloutState; verdict: RolloutVerdict } {
  const elapsed = (now - state.startedAt) / 1000;
  let next = state;
  let detail: string;

  if (!health) {
    next = { ...state, upSince: null };
    detail = 'the server is not answering';
  } else if (health.release !== opts.release) {
    // Still the old process (the restart hasn't happened yet), or the switch didn't take.
    next = { ...state, upSince: null };
    detail = `the server still runs ${health.release ?? 'an unknown version'}`;
  } else {
    const expected = state.lastUptime === null ? null : state.lastUptime + (now - state.lastSeenAt) / 1000;
    const restarted = expected !== null && health.uptimeSeconds < expected - 5;
    next = {
      ...state,
      upSince: state.upSince === null || restarted ? now : state.upSince,
      lastUptime: health.uptimeSeconds,
      lastSeenAt: now,
      restarts: state.restarts + (restarted ? 1 : 0),
    };
    if (next.restarts >= 2) return { state: next, verdict: { status: 'failed', reason: 'the new server keeps restarting' } };
    const stable = (now - (next.upSince ?? now)) / 1000 >= opts.stableSeconds;
    // The page's uptime restarts when it reloads; a reload that happened after the switch runs the new code.
    const d = health.display;
    const displayBack = !opts.needDisplay || (!!d && d.lastSeenSecondsAgo <= 45 && d.uptimeSeconds <= elapsed);
    if (stable && displayBack) return { state: next, verdict: { status: 'healthy' } };
    detail = !stable ? 'the new server is starting' : 'waiting for the screen to reload';
  }

  if (next.lastUptime === null && elapsed >= opts.startSeconds) {
    return { state: next, verdict: { status: 'failed', reason: `${detail} after ${Math.round(elapsed)} s` } };
  }
  if (elapsed >= opts.timeoutSeconds) {
    const reason = detail === 'waiting for the screen to reload' ? 'the screen did not come back on the new version' : detail;
    return { state: next, verdict: { status: 'failed', reason: `${reason} after ${Math.round(elapsed)} s` } };
  }
  return { state: next, verdict: { status: 'waiting', detail } };
}

/** The version in package.json ("0.6.0"), next to the code that is running. */
export function appVersion(from = path.dirname(fileURLToPath(import.meta.url))): string | null {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'package.json');
    if (existsSync(file)) {
      try {
        return (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version ?? null;
      } catch {
        return null;
      }
    }
    if (dir === path.dirname(dir)) return null;
  }
}
