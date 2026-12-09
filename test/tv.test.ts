import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../server/src/config.js';
import {
  CecController,
  type CecRunner,
  parsePhysicalAddress,
  parsePowerStatus,
  readHdmiConnected,
  transmitFailed,
  TvNotAnswering,
} from '../server/src/tv/cec.js';
import { TvManager } from '../server/src/tv/tv.js';
import { parseClockTime, type TvSchedule, tvAction, wakeOnStart, withinOnHours } from '../shared/tvSchedule.js';

const NY = 'America/New_York';
const at = (local: string) => new Date(`${local}-05:00`); // November: New York is UTC-5
const day: TvSchedule = { onAt: 6 * 60 + 30, offAt: 22 * 60 + 30 };

describe('TV schedule', () => {
  it('parses clock times', () => {
    expect(parseClockTime('06:30')).toBe(390);
    expect(parseClockTime('')).toBeNull();
    expect(() => parseClockTime('25:00')).toThrow();
    expect(() => parseClockTime('6pm')).toThrow();
  });

  it('knows the "on" hours, including past midnight', () => {
    expect(withinOnHours(7 * 60, day)).toBe(true);
    expect(withinOnHours(23 * 60, day)).toBe(false);
    const late: TvSchedule = { onAt: 18 * 60, offAt: 60 };
    expect(withinOnHours(30, late)).toBe(true);
    expect(withinOnHours(12 * 60, late)).toBe(false);
  });

  it('switches on and off at the times, once each per day', () => {
    let state = { lastOn: null, lastOff: null } as { lastOn: string | null; lastOff: string | null };
    let r = tvAction(at('2026-11-29T06:30:00'), NY, day, state);
    expect(r.action).toBe('on');
    state = r.state;
    expect(tvAction(at('2026-11-29T06:31:00'), NY, day, state).action).toBeNull(); // not again
    r = tvAction(at('2026-11-29T22:30:00'), NY, day, state);
    expect(r.action).toBe('off');
    // Someone turns the TV back on at 22:32 to watch something: it is not switched off again.
    expect(tvAction(at('2026-11-29T22:32:00'), NY, day, r.state).action).toBeNull();
    // Next morning it acts again.
    expect(tvAction(at('2026-11-30T06:30:00'), NY, day, r.state).action).toBe('on');
  });

  it('catches up a few minutes late (the Pi was restarting), not hours later', () => {
    const fresh = { lastOn: null, lastOff: null };
    expect(tvAction(at('2026-11-29T06:33:00'), NY, day, fresh).action).toBe('on');
    expect(tvAction(at('2026-11-29T09:00:00'), NY, day, fresh).action).toBeNull();
  });

  it('wakes the TV on start-up only during the "on" hours', () => {
    expect(wakeOnStart(at('2026-11-29T14:00:00'), NY, day)).toBe(true);
    expect(wakeOnStart(at('2026-11-29T03:30:00'), NY, day)).toBe(false); // the nightly 3:30 restart stays dark
    expect(wakeOnStart(at('2026-11-29T14:00:00'), NY, { onAt: null, offAt: null })).toBe(false);
  });
});

// Real output from cec-ctl on a Raspberry Pi 4 connected to HDMI 3 of a Hisense TV.
const CONFIGURED = `Driver Info:\n\tDriver Name                : vc4_hdmi\n\tAdapter Name               : vc4-hdmi-0\n\tPhysical Address           : 3.0.0.0\n\tLogical Address Mask       : 0x0010\n`;
const UNCONNECTED = CONFIGURED.replace('3.0.0.0', 'f.f.f.f').replace('vc4-hdmi-0', 'vc4-hdmi-1');
// Real output when the TV is in deep standby (orange light on the Hisense): cec-ctl still exits 0.
const NACKED = `Transmit from Playback Device 1 to TV (4 to 0):\nIMAGE_VIEW_ON (0x04)\n\tSequence: 303 Tx Timestamp: 500604.489040s\n\tTx, Not Acknowledged (4), Max Retries\n`;
const ACKED = `Transmit from Playback Device 1 to TV (4 to 0):\nIMAGE_VIEW_ON (0x04)\n\tSequence: 12 Tx Timestamp: 1234.5s\n\tTx, OK\n`;
const POWER_ON = `Transmitted by Playback Device 1 to TV (4 to 0):\nGIVE_DEVICE_POWER_STATUS (0x8f)\n    Received from TV (0):\n\tpwr-state: on (0x00)\n`;

describe('cec-ctl output', () => {
  it('reads the physical address, ignoring an unconnected port', () => {
    expect(parsePhysicalAddress(CONFIGURED)).toBe('3.0.0.0');
    expect(parsePhysicalAddress(UNCONNECTED)).toBeNull();
  });

  it('reads the power state', () => {
    expect(parsePowerStatus(POWER_ON)).toBe('on');
    expect(parsePowerStatus('pwr-state: to-standby (0x03)')).toBe('standby');
    expect(parsePowerStatus('Timeout')).toBe('unknown');
  });

  it('notices a message the TV did not acknowledge', () => {
    expect(transmitFailed(NACKED)).toBe(true);
    expect(transmitFailed(ACKED)).toBe(false);
    expect(transmitFailed('')).toBe(false);
  });
});

function fakeCec(opts: { devices?: string[]; tvPort?: string | null; powerSeq?: string[]; deaf?: () => boolean } = {}) {
  const calls: string[][] = [];
  const powers = [...(opts.powerSeq ?? ['on'])];
  const runner: CecRunner = {
    devices: async () => opts.devices ?? ['/dev/cec0', '/dev/cec1'],
    run: async (args) => {
      calls.push(args);
      if (args.includes('--playback'))
        return args[1] === (opts.tvPort === undefined ? '/dev/cec1' : opts.tvPort) ? CONFIGURED : UNCONNECTED;
      if (opts.deaf?.() && args.includes('--to')) return NACKED;
      if (args.includes('--give-device-power-status')) return `pwr-state: ${powers.length > 1 ? powers.shift() : powers[0]} (0x00)`;
      return '';
    },
  };
  return { runner, calls };
}

describe('CecController', () => {
  it('finds the port the TV is on and wakes it onto this input', async () => {
    const { runner, calls } = fakeCec();
    const cec = new CecController(runner);
    expect(await cec.wake()).toBe(true);
    expect(cec.status()).toEqual({ available: true, device: '/dev/cec1', physicalAddress: '3.0.0.0' });
    expect(calls.slice(-2)).toEqual([
      ['-d', '/dev/cec1', '--to', '0', '--image-view-on'],
      ['-d', '/dev/cec1', '--active-source', 'phys-addr=3.0.0.0'],
    ]);
  });

  it('puts the TV in standby', async () => {
    const { runner, calls } = fakeCec();
    expect(await new CecController(runner).standby()).toBe(true);
    expect(calls.at(-1)).toEqual(['-d', '/dev/cec1', '--to', '0', '--standby']);
  });

  it('reports a TV that ignores the wake instead of claiming success', async () => {
    await expect(new CecController(fakeCec({ deaf: () => true }).runner).wake()).rejects.toBeInstanceOf(TvNotAnswering);
  });

  it('does nothing without CEC (a Mac) or without a CEC TV', async () => {
    expect(await new CecController(fakeCec({ devices: [] }).runner).wake()).toBe(false);
    expect(await new CecController(fakeCec({ tvPort: null }).runner).standby()).toBe(false);
  });
});

describe('TvManager', () => {
  it('after a reboot during the day, keeps waking the TV until it reports "on"', async () => {
    const { runner, calls } = fakeCec({ powerSeq: ['standby', 'standby', 'on'] });
    const tv = new TvManager({
      cec: new CecController(runner),
      schedule: day,
      timezone: NY,
      now: () => at('2026-11-29T14:00:00').getTime(),
      retryMs: 1,
    });
    expect(await tv.wakeWithRetry()).toBe(true);
    expect(calls.filter((c) => c.includes('--image-view-on'))).toHaveLength(3);
    expect(tv.status().lastAction).toMatchObject({ action: 'on', ok: true });
  });

  it('checks the morning switch-on and retries until the TV answers', async () => {
    let deaf = true;
    let tries = 0;
    const { runner, calls } = fakeCec({ deaf: () => (++tries > 2 ? (deaf = false) : deaf) });
    const log: string[] = [];
    const tv = new TvManager({
      cec: new CecController(runner),
      schedule: day,
      timezone: NY,
      now: () => at('2026-11-29T06:30:00').getTime(),
      retryMs: 1,
      log: (m) => log.push(m),
    });
    await tv.tick();
    expect(await tv.wakeWithRetry()).toBe(true); // the same wake the tick started
    expect(calls.filter((c) => c.includes('--image-view-on')).length).toBeGreaterThan(1);
    expect(log).toEqual(['tv: switching the TV on (the TV did not answer)', 'tv: the TV is on (after 3 tries)']);
  });

  it('says so when the TV never wakes (deep standby)', async () => {
    const log: string[] = [];
    const tv = new TvManager({
      cec: new CecController(fakeCec({ deaf: () => true }).runner),
      schedule: day,
      timezone: NY,
      now: () => at('2026-11-29T06:30:00').getTime(),
      retryMs: 1,
      log: (m) => log.push(m),
    });
    expect(await tv.wakeWithRetry()).toBe(false);
    expect(log.at(-1)).toMatch(/could not wake the TV \(the TV did not answer\).*remote/);
    expect(tv.status().lastAction).toMatchObject({ action: 'on', ok: false });
  });

  it('logs when the HDMI line comes and goes', async () => {
    let connected: boolean | null = true;
    const log: string[] = [];
    const tv = new TvManager({
      cec: new CecController(fakeCec().runner),
      schedule: day,
      timezone: NY,
      now: () => at('2026-11-29T12:00:00').getTime(),
      log: (m) => log.push(m),
      hdmi: async () => connected,
    });
    await tv.tick(); // first reading, connected: nothing to say
    connected = false;
    await tv.tick();
    await tv.tick();
    connected = true;
    await tv.tick();
    expect(log).toEqual(['tv: HDMI disconnected (the TV is off at the wall or in deep standby)', 'tv: HDMI connected']);
  });

  it('runs the evening switch-off from the minute check', async () => {
    let now = at('2026-11-29T22:29:00').getTime();
    const { runner, calls } = fakeCec();
    const tv = new TvManager({ cec: new CecController(runner), schedule: day, timezone: NY, now: () => now });
    await tv.tick();
    expect(calls.some((c) => c.includes('--standby'))).toBe(false);
    now = at('2026-11-29T22:30:00').getTime();
    await tv.tick();
    await tv.tick();
    expect(calls.filter((c) => c.includes('--standby'))).toHaveLength(1);
  });

  it('waits for a game to end before the evening switch-off, then switches off (Games mode)', async () => {
    let now = at('2026-11-29T22:30:00').getTime();
    let playing = true;
    const { runner, calls } = fakeCec();
    const tv = new TvManager({ cec: new CecController(runner), schedule: day, timezone: NY, now: () => now, busy: () => playing });
    await tv.tick();
    now = at('2026-11-29T23:40:00').getTime(); // long past the catch-up window
    await tv.tick();
    expect(calls.some((c) => c.includes('--standby'))).toBe(false);
    playing = false;
    await tv.tick();
    await tv.tick();
    expect(calls.filter((c) => c.includes('--standby'))).toHaveLength(1);
  });

  it('forgets a waiting switch-off once the morning switch-on comes', async () => {
    let now = at('2026-11-29T22:30:00').getTime();
    let playing = true;
    const { runner, calls } = fakeCec();
    const tv = new TvManager({ cec: new CecController(runner), schedule: day, timezone: NY, now: () => now, busy: () => playing });
    await tv.tick();
    now = at('2026-11-30T06:30:00').getTime();
    playing = false;
    await tv.tick();
    expect(calls.some((c) => c.includes('--standby'))).toBe(false);
  });
});

describe('TV settings', () => {
  it('defaults to on at 06:30 and off at 22:30, and validates times', () => {
    const base = { LATITUDE: '1', LONGITUDE: '1' };
    expect(loadConfig(base).tv).toEqual({ control: true, schedule: { onAt: 390, offAt: 1350 } });
    expect(loadConfig({ ...base, TV_CONTROL: 'off', TV_OFF_AT: '' }).tv).toEqual({ control: false, schedule: { onAt: 390, offAt: null } });
    expect(() => loadConfig({ ...base, TV_ON_AT: '7am' })).toThrow(/TV_ON_AT/);
  });

  it('makes night mode the TV-off hours, or 22:00–05:00 without TV control', () => {
    const base = { LATITUDE: '1', LONGITUDE: '1' };
    expect(loadConfig(base).night).toEqual({ from: 1350, to: 390 });
    expect(loadConfig({ ...base, TV_CONTROL: 'off' }).night).toEqual({ from: 1320, to: 300 });
  });
});

describe('HDMI connector status', () => {
  it('reads the kernel connector files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'drm-'));
    expect(await readHdmiConnected(dir)).toBeNull(); // no HDMI connectors: not a Pi
    for (const [port, st] of [
      ['card1-HDMI-A-1', 'disconnected\n'],
      ['card1-HDMI-A-2', 'disconnected\n'],
    ]) {
      await mkdir(join(dir, port!));
      await writeFile(join(dir, port!, 'status'), st!);
    }
    expect(await readHdmiConnected(dir)).toBe(false);
    await writeFile(join(dir, 'card1-HDMI-A-2', 'status'), 'connected\n');
    expect(await readHdmiConnected(dir)).toBe(true);
    expect(await readHdmiConnected(join(dir, 'missing'))).toBeNull();
  });
});
