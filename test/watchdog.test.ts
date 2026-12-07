import { describe, expect, it } from 'vitest';
import { decide, DEFAULT_WATCH, initialWatchState, type HealthSnapshot } from '../server/src/watchdog.js';

const S = 1000;
const T0 = 1_000_000_000;
const healthy = (seen: number | null, uptime = 600): HealthSnapshot => ({
  uptimeSeconds: uptime,
  display: seen === null ? null : { lastSeenSecondsAgo: seen },
});

/** Runs several checks 15 s apart and returns the actions taken. */
function run(checks: (HealthSnapshot | null)[], start = initialWatchState(T0 - 600 * S)) {
  let state = start;
  return checks.map((h, i) => {
    const r = decide(h, state, T0 + i * 15 * S);
    state = r.state;
    return r.action;
  });
}

describe('watchdog', () => {
  it('does nothing while everything checks in', () => {
    expect(run([healthy(10), healthy(25), healthy(5)])).toEqual(['none', 'none', 'none']);
  });

  it('restarts a server that stops answering, after 3 missed checks', () => {
    expect(run([null, null, null])).toEqual(['none', 'none', 'restart-server']);
  });

  it('forgets missed checks once the server answers again', () => {
    expect(run([null, null, healthy(5), null, null])).toEqual(['none', 'none', 'none', 'none', 'none']);
  });

  it('does not restart the server again straight away', () => {
    const actions = run(Array(9).fill(null));
    expect(actions.filter((a) => a === 'restart-server')).toHaveLength(1); // 2 minutes apart at most
  });

  it('leaves the browser alone while a game is on the TV, and goes back to the usual rules after', () => {
    const gaming = (seen: number): HealthSnapshot => ({ ...healthy(seen), game: { playing: true } });
    expect(run([gaming(60), gaming(200), gaming(400)])).toEqual(['none', 'none', 'none']);
    expect(run([gaming(400), { ...healthy(415), game: { playing: false } }])).toEqual(['none', 'restart-kiosk']);
  });

  it('still restarts a server that stops answering during a game', () => {
    expect(run([null, null, null])).toEqual(['none', 'none', 'restart-server']);
  });

  it('restarts the browser when the display goes silent', () => {
    expect(run([healthy(60), healthy(95)])).toEqual(['none', 'restart-kiosk']);
  });

  it('restarts the browser when it never checks in after the server started', () => {
    expect(run([healthy(null, 60)])).toEqual(['none']); // still within the start-up grace
    expect(run([healthy(null, 130)])).toEqual(['restart-kiosk']);
  });

  it('gives a restarted browser time to come up before trying again', () => {
    const actions = run(Array(8).fill(healthy(200)));
    expect(actions[0]).toBe('restart-kiosk');
    expect(actions.slice(1)).toEqual(Array(7).fill('none')); // 105 s later: still in the grace period
    expect(DEFAULT_WATCH.displayGraceSeconds).toBe(120);
  });

  it('does nothing while the system is still booting', () => {
    let state = initialWatchState(T0);
    const r = decide(healthy(null, 300), state, T0 + 30 * S);
    expect(r.action).toBe('none');
    state = r.state;
    expect(decide(null, state, T0 + 45 * S).action).toBe('none');
  });
});
