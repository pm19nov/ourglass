/**
 * The watchdog's network decision, pure like watchdog.ts (the runner is cli/watchdog.ts).
 *
 * A Wi-Fi link can stay up while nothing gets through it: a mesh point that stops passing traffic, or the Pi's own
 * radio. NetworkManager only acts when the link drops, so the Pi would stay offline until someone restarts the router
 * (December 2026: 15 and 11 hours). Joining the Wi-Fi again fixes that. When the internet itself is down it doesn't
 * help, so the tries get further and further apart, and the Pi is never restarted for it: the display works offline.
 */

export interface NetworkState {
  /** Consecutive checks without internet. */
  failures: number;
  /** Rejoins since the internet was last there. */
  rejoins: number;
  lastRejoinAt: number;
}

export const NETWORK_WATCH = {
  checkEverySeconds: 60,
  /** Rejoin after this many failed checks in a row (about 3 minutes). */
  failuresToRejoin: 3,
  /** The wait after the 1st, 2nd, 3rd… rejoin; the last one repeats. */
  rejoinGapsSeconds: [300, 600, 1200, 1800],
} as const;

export const initialNetworkState = (): NetworkState => ({ failures: 0, rejoins: 0, lastRejoinAt: 0 });

/** One check. `now` in ms, from a clock that never jumps (a Pi's wall clock does, when it gets the time after boot). */
export function decideNetwork(
  online: boolean,
  state: NetworkState,
  now: number,
): { action: 'none' | 'rejoin'; state: NetworkState; reason: string | null } {
  if (online) {
    const tries = state.rejoins ? ` after ${state.rejoins} Wi-Fi rejoin${state.rejoins > 1 ? 's' : ''}` : '';
    const back = state.failures >= NETWORK_WATCH.failuresToRejoin || state.rejoins > 0;
    return { action: 'none', state: initialNetworkState(), reason: back ? `internet is back${tries}` : null };
  }
  const next = { ...state, failures: state.failures + 1 };
  const gaps = NETWORK_WATCH.rejoinGapsSeconds;
  const gap = state.rejoins === 0 ? 0 : (gaps[Math.min(state.rejoins, gaps.length) - 1] ?? 0);
  if (next.failures >= NETWORK_WATCH.failuresToRejoin && now - state.lastRejoinAt >= gap * 1000) {
    return {
      action: 'rejoin',
      state: { ...next, rejoins: state.rejoins + 1, lastRejoinAt: now },
      reason: `no internet for ${next.failures} checks in a row`,
    };
  }
  // Logged once per outage, not every minute.
  return { action: 'none', state: next, reason: next.failures === 1 ? 'no internet' : null };
}

/**
 * The nmcli command that joins the Wi-Fi again, from `nmcli -t -f DEVICE,TYPE,STATE,CON-UUID device`; null when there
 * is nothing to do: on a network cable, without Wi-Fi, or while NetworkManager is already connecting.
 * Activating the connection again (rather than turning the radio off and on) can't leave the Wi-Fi off if it's cut short.
 */
export function rejoinCommand(devices: string): string[] | null {
  const rows = devices
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(':'));
  if (rows.some(([, type, state]) => type === 'ethernet' && state === 'connected')) return null;
  for (const [device, type, state, uuid] of rows) {
    if (type !== 'wifi' || !device) continue;
    if (state === 'connected' && uuid) return ['-w', '60', 'connection', 'up', 'uuid', uuid, 'ifname', device];
    if (state === 'disconnected') return ['-w', '60', 'device', 'connect', device];
  }
  return null;
}
