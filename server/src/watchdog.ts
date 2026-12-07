/**
 * The watchdog's decision, kept pure so it is tested in isolation (the runner is cli/watchdog.ts).
 *
 * systemd already restarts the server and the browser within seconds when they *exit*. This covers the cases
 * where they keep running but stop working:
 * - the server stops answering /api/health (hung event loop, deadlock) → restart the server;
 * - the display stops checking in (frozen page, crashed tab, blank error page) → restart the browser, unless a game
 *   is on the TV in front of it (Games mode).
 * Restarts are spaced out, so a slow boot or a real outage can't cause a restart loop.
 */

export interface HealthSnapshot {
  uptimeSeconds: number;
  display: { lastSeenSecondsAgo: number } | null;
  /** Games mode: a game is on the TV, in front of the browser. Absent on older servers. */
  game?: { playing: boolean } | null;
}

export interface WatchState {
  /** Consecutive checks in which the server did not answer. */
  serverFailures: number;
  lastServerRestartAt: number;
  lastKioskRestartAt: number;
}

export interface WatchOptions {
  /** Restart the server after this many missed checks in a row. */
  serverFailuresToRestart: number;
  /** The display counts as stuck once it hasn't checked in for this long. */
  displayStaleSeconds: number;
  /** After the server (re)starts, give the display this long to check in for the first time. */
  displayGraceSeconds: number;
  /** Never restart the same thing more often than this. */
  minRestartGapSeconds: number;
}

export const DEFAULT_WATCH: WatchOptions = {
  serverFailuresToRestart: 3, // a check every 15 s, each failing after a 5 s timeout → a hung server is restarted after ~1 minute
  displayStaleSeconds: 90, // the display checks in every 30 s
  displayGraceSeconds: 120, // Chromium on a Pi can take a while to start
  minRestartGapSeconds: 120,
};

export type WatchAction = 'none' | 'restart-server' | 'restart-kiosk';

export function initialWatchState(now: number): WatchState {
  // Treat start-up as a restart, so nothing is restarted while the system is still booting.
  return { serverFailures: 0, lastServerRestartAt: now, lastKioskRestartAt: now };
}

/** One check: `health` is null when the server didn't answer in time. Returns the action and the next state. */
export function decide(
  health: HealthSnapshot | null,
  state: WatchState,
  now: number,
  opts: WatchOptions = DEFAULT_WATCH,
): { action: WatchAction; state: WatchState; reason: string } {
  const gapOk = (last: number) => now - last >= opts.minRestartGapSeconds * 1000;

  if (!health) {
    const failures = state.serverFailures + 1;
    if (failures >= opts.serverFailuresToRestart && gapOk(state.lastServerRestartAt)) {
      return {
        action: 'restart-server',
        state: { ...state, serverFailures: 0, lastServerRestartAt: now },
        reason: `server did not answer ${failures} checks in a row`,
      };
    }
    return { action: 'none', state: { ...state, serverFailures: failures }, reason: `server did not answer (${failures})` };
  }

  const ok = { ...state, serverFailures: 0 };
  // A game is on the TV: restarting the browser would put it in front of the game. The page behind keeps its
  // heartbeat anyway; this is for when it doesn't (and once the game ends, the usual rules apply again).
  if (health.game?.playing) return { action: 'none', state: ok, reason: 'healthy' };
  const seen = health.display?.lastSeenSecondsAgo ?? null;
  const stuck =
    seen === null
      ? health.uptimeSeconds >= opts.displayGraceSeconds // never checked in since the server started
      : seen >= opts.displayStaleSeconds;
  if (stuck && gapOk(state.lastKioskRestartAt) && now - state.lastKioskRestartAt >= opts.displayGraceSeconds * 1000) {
    return {
      action: 'restart-kiosk',
      state: { ...ok, lastKioskRestartAt: now },
      reason: seen === null ? 'display has not checked in since the server started' : `display silent for ${seen} s`,
    };
  }
  return { action: 'none', state: ok, reason: 'healthy' };
}
