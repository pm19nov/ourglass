import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decideNetwork, initialNetworkState, rejoinCommand } from '../server/src/network-watch.js';

const MIN = 60_000;

/** One check a minute; returns the minutes at which the Wi-Fi was joined again, and what was logged. */
function run(checks: boolean[]) {
  let state = initialNetworkState();
  const rejoins: number[] = [];
  const log: string[] = [];
  checks.forEach((online, minute) => {
    const r = decideNetwork(online, state, minute * MIN);
    state = r.state;
    if (r.action === 'rejoin') rejoins.push(minute);
    if (r.reason) log.push(r.reason);
  });
  return { rejoins, log };
}
const offline = (minutes: number): boolean[] => Array(minutes).fill(false);

describe('network watch', () => {
  it('does and logs nothing while the internet is there', () => {
    expect(run([true, true, true])).toEqual({ rejoins: [], log: [] });
  });

  it('ignores a short blip', () => {
    expect(run([true, false, false, true, false, false, true]).rejoins).toEqual([]);
  });

  it('joins the Wi-Fi again after 3 failed checks in a row', () => {
    expect(run([true, ...offline(3)]).rejoins).toEqual([3]);
  });

  it('also right after start-up, when the clock is still near zero', () => {
    expect(run(offline(3)).rejoins).toEqual([2]);
  });

  it('spaces the tries out in a long outage: 5, 10, 20, then every 30 minutes', () => {
    expect(run(offline(130)).rejoins).toEqual([2, 7, 17, 37, 67, 97, 127]);
  });

  it('starts afresh once the internet is back, and says so', () => {
    const { rejoins, log } = run([...offline(8), true, ...offline(3)]);
    expect(rejoins).toEqual([2, 7, 11]);
    expect(log).toContain('internet is back after 2 Wi-Fi rejoins');
  });
});

describe('rejoinCommand', () => {
  const uuid = '11111111-2222-3333-4444-555555555555';
  const p2p = 'p2p-dev-wlan0:wifi-p2p:disconnected:';

  it('activates the current connection again', () => {
    const cmd = rejoinCommand(`wlan0:wifi:connected:${uuid}\nlo:loopback:connected (externally):x\n${p2p}\neth0:ethernet:unavailable:\n`);
    expect(cmd).toEqual(['-w', '60', 'connection', 'up', 'uuid', uuid, 'ifname', 'wlan0']);
  });

  it('connects a Wi-Fi that NetworkManager gave up on', () => {
    expect(rejoinCommand(`${p2p}\nwlan0:wifi:disconnected:\n`)).toEqual(['-w', '60', 'device', 'connect', 'wlan0']);
  });

  it('leaves it alone on a network cable, while connecting, and without Wi-Fi', () => {
    expect(rejoinCommand(`eth0:ethernet:connected:x\nwlan0:wifi:connected:${uuid}\n`)).toBeNull();
    expect(rejoinCommand('wlan0:wifi:connecting (getting IP configuration):\n')).toBeNull();
    expect(rejoinCommand('lo:loopback:unmanaged:\n')).toBeNull();
  });
});

describe('deploy/ourglass-wifi.conf', () => {
  it('turns Wi-Fi power saving off for every connection', () => {
    expect(readFileSync('deploy/ourglass-wifi.conf', 'utf8')).toMatch(/^\[connection\]\nwifi\.powersave=2$/m);
  });
});
