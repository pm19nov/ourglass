/**
 * The watchdog's network decision, pure like watchdog.ts (the runner is cli/watchdog.ts).
 *
 * A Wi-Fi link can stay up while nothing gets through it: a mesh point that stops passing traffic, or the Pi's own
 * radio. NetworkManager only acts when the link drops, so the Pi would stay offline until someone steps in (December
 * 2026: 15 and 11 hours, and once until the power was pulled). What is tried depends on the router:
 *
 * - it answers: the internet itself is down. Only joining the Wi-Fi again, further and further apart.
 * - it doesn't, though it did before: the trouble is between the Pi and the router. First join again, then restart the
 *   Wi-Fi driver (which loads the radio chip's firmware afresh; 7 s on a Pi 4), and if 20 minutes of that didn't help,
 *   restart the Pi: once a day at most, since a router that is switched off looks the same.
 */

export interface NetworkState {
  /** Consecutive checks without internet. */
  failures: number;
  /** Rejoins since the internet was last there. */
  rejoins: number;
  lastRejoinAt: number;
  /** The router has answered a ping since the watchdog started. Some never do; then its silence means nothing. */
  routerAnswers: boolean;
}

export type NetworkAction = 'none' | 'rejoin' | 'reload' | 'reboot';

export const NETWORK_WATCH = {
  checkEverySeconds: 60,
  /** Rejoin after this many failed checks in a row (about 3 minutes). */
  failuresToRejoin: 3,
  /** The wait after the 1st, 2nd, 3rd… rejoin; the last one repeats. */
  rejoinGapsSeconds: [300, 600, 1200, 1800],
  /** With the router out of reach: how long to give a rejoin or a driver restart before the next step. */
  stepGapSeconds: 120,
  /** Driver restarts before turning to the slower pace above. */
  quickReloads: 3,
  /** Failed checks in a row (minutes) before the Pi is restarted, and how long until it may happen again. */
  failuresToReboot: 20,
  rebootEverySeconds: 24 * 3600,
} as const;

export const initialNetworkState = (): NetworkState => ({ failures: 0, rejoins: 0, lastRejoinAt: 0, routerAnswers: false });

export interface NetworkCheck {
  online: boolean;
  /** Whether the router answers a ping. */
  router: boolean;
  /** Not now: a game is on the TV, or the Pi was restarted for this within the last day. */
  mayReboot: boolean;
}

/** One check. `now` in ms, from a clock that never jumps (a Pi's wall clock does, when it gets the time after boot). */
export function decideNetwork(
  { online, router, mayReboot }: NetworkCheck,
  before: NetworkState,
  now: number,
): { action: NetworkAction; state: NetworkState; reason: string | null } {
  const state = { ...before, routerAnswers: before.routerAnswers || router };
  if (online) {
    const tries = state.rejoins ? ` after ${state.rejoins} ${state.rejoins > 1 ? 'tries' : 'try'}` : '';
    const back = state.failures >= NETWORK_WATCH.failuresToRejoin || state.rejoins > 0;
    return {
      action: 'none',
      state: { ...initialNetworkState(), routerAnswers: state.routerAnswers },
      reason: back ? `internet is back${tries}` : null,
    };
  }
  const next = { ...state, failures: state.failures + 1 };
  const gaps = NETWORK_WATCH.rejoinGapsSeconds;
  const ours = state.routerAnswers && !router;
  if (ours && mayReboot && state.rejoins > 1 && next.failures >= NETWORK_WATCH.failuresToReboot) {
    return { action: 'reboot', state: next, reason: `the router has been out of reach for ${next.failures} checks in a row` };
  }
  const slow = gaps[Math.min(state.rejoins, gaps.length) - 1] ?? 0;
  const gap = state.rejoins === 0 ? 0 : ours && state.rejoins <= NETWORK_WATCH.quickReloads ? NETWORK_WATCH.stepGapSeconds : slow;
  if (next.failures >= NETWORK_WATCH.failuresToRejoin && now - state.lastRejoinAt >= gap * 1000) {
    return {
      action: ours && state.rejoins > 0 ? 'reload' : 'rejoin',
      state: { ...next, rejoins: state.rejoins + 1, lastRejoinAt: now },
      reason: `no internet for ${next.failures} checks in a row${ours ? ', and the router is out of reach' : ''}`,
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

/** The Wi-Fi interface in the same nmcli output; null without one, or while a network cable is in use. */
export function wifiDevice(devices: string): string | null {
  const rows = devices.split('\n').map((line) => line.split(':'));
  if (rows.some(([, type, state]) => type === 'ethernet' && state === 'connected')) return null;
  return rows.find(([device, type]) => type === 'wifi' && device)?.[0] ?? null;
}

/** The router's address, from `ip -4 route show default`. */
export const routerAddress = (routes: string): string | null => /^default via (\d+\.\d+\.\d+\.\d+)\b/m.exec(routes)?.[1] ?? null;

/** What goes in the outage log: no network names or addresses. */
export const withoutNames = (text: string): string =>
  text
    .replace(/^.*\bssid\b.*$/gim, '')
    .replace(/\b([0-9a-f]{2}:){5}[0-9a-f]{2}\b/gi, '(address)')
    .replace(/\b\d+\.\d+\.\d+\.\d+\b/g, '(ip)')
    .replace(/\n{2,}/g, '\n')
    .trim();
