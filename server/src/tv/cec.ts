/**
 * Switching the TV on and off over HDMI-CEC with `cec-ctl` (v4l-utils, preinstalled on Raspberry Pi OS).
 *
 * The Pi has one CEC device per HDMI port (/dev/cec0, /dev/cec1); the one whose physical address isn't f.f.f.f is the
 * port the TV is on (HDMI 3 on the TV = 3.0.0.0). Each action first (re)claims a "playback device" address named
 * Ourglass, because the kernel drops it whenever the TV disconnects. On machines without CEC nothing happens.
 */
import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';

export type TvPower = 'on' | 'standby' | 'unknown';

export interface CecRunner {
  /** Runs cec-ctl with these arguments and returns its output. */
  run(args: string[]): Promise<string>;
  /** CEC device files present (e.g. ["/dev/cec0", "/dev/cec1"]). */
  devices(): Promise<string[]>;
}

export const realCecRunner: CecRunner = {
  run: (args) =>
    new Promise((resolve, reject) =>
      execFile('cec-ctl', args, { timeout: 10_000, encoding: 'utf8' }, (err, out) => (err ? reject(err) : resolve(out))),
    ),
  devices: async () => {
    try {
      return (await readdir('/dev'))
        .filter((f) => /^cec\d+$/.test(f))
        .sort()
        .map((f) => `/dev/${f}`);
    } catch {
      return [];
    }
  },
};

/** "Physical Address : 3.0.0.0" → "3.0.0.0"; null when the port isn't connected to a CEC TV (f.f.f.f). */
export function parsePhysicalAddress(output: string): string | null {
  const m = /Physical Address\s*:\s*([0-9a-f]\.[0-9a-f]\.[0-9a-f]\.[0-9a-f])/i.exec(output);
  return m && m[1]!.toLowerCase() !== 'f.f.f.f' ? m[1]!.toLowerCase() : null;
}

/**
 * cec-ctl exits 0 even when nobody acknowledged the message ("Tx, Not Acknowledged (4), Max Retries"): a TV in deep
 * standby ignores CEC entirely. True when the output reports such a failed transmit.
 */
export function transmitFailed(output: string): boolean {
  return /\bTx,\s*(Not Acknowledged|Error|Arbitration Lost|Low Drive|Timeout)/i.test(output);
}

/** Thrown when the TV was found but didn't acknowledge a command (it isn't listening to CEC right now). */
export class TvNotAnswering extends Error {
  constructor() {
    super('the TV did not answer');
  }
}

/**
 * Whether a display is plugged in and awake enough to hold the HDMI line up, from the kernel's connector status
 * (/sys/class/drm/<card>-HDMI-A-<n>/status). Null where there is no such file (not a Pi).
 */
export async function readHdmiConnected(dir = '/sys/class/drm'): Promise<boolean | null> {
  try {
    const ports = (await readdir(dir)).filter((f) => /-HDMI-A-\d+$/.test(f));
    if (ports.length === 0) return null;
    const states = await Promise.all(ports.map((p) => readFile(`${dir}/${p}/status`, 'utf8').catch(() => '')));
    return states.some((st) => st.trim() === 'connected');
  } catch {
    return null;
  }
}

/** "pwr-state: on (0x00)" → 'on'; standby and the in-between states map to what the TV is heading for. */
export function parsePowerStatus(output: string): TvPower {
  const m = /pwr-state:\s*([a-z-]+)/i.exec(output);
  if (!m) return 'unknown';
  const s = m[1]!.toLowerCase();
  if (s === 'on' || s === 'to-on') return 'on';
  if (s === 'standby' || s === 'to-standby') return 'standby';
  return 'unknown';
}

export interface TvStatus {
  available: boolean;
  device: string | null;
  physicalAddress: string | null;
}

export class CecController {
  private found: { device: string; address: string } | null = null;

  constructor(private readonly runner: CecRunner = realCecRunner) {}

  status(): TvStatus {
    return { available: this.found !== null, device: this.found?.device ?? null, physicalAddress: this.found?.address ?? null };
  }

  /** Claims a playback address on each CEC device and keeps the one connected to the TV. Null without CEC or TV. */
  async connect(): Promise<{ device: string; address: string } | null> {
    for (const device of await this.runner.devices()) {
      try {
        const out = await this.runner.run(['-d', device, '--playback', '--osd-name', 'Ourglass']);
        const address = parsePhysicalAddress(out);
        if (address) return (this.found = { device, address });
      } catch {
        // cec-ctl missing, or the device is busy: try the next one.
      }
    }
    this.found = null;
    return null;
  }

  async power(): Promise<TvPower> {
    const tv = await this.connect();
    if (!tv) return 'unknown';
    try {
      return parsePowerStatus(await this.runner.run(['-d', tv.device, '--to', '0', '--give-device-power-status']));
    } catch {
      return 'unknown';
    }
  }

  /**
   * Wakes the TV and asks it to show this input. Returns false when there is no CEC TV to talk to; throws
   * TvNotAnswering when the TV is there but ignored the wake.
   */
  async wake(): Promise<boolean> {
    const tv = await this.connect();
    if (!tv) return false;
    await this.send(['-d', tv.device, '--to', '0', '--image-view-on']);
    await this.runner.run(['-d', tv.device, '--active-source', `phys-addr=${tv.address}`]); // a broadcast: no ack
    return true;
  }

  /** Puts the TV in standby. Returns false when there is no CEC TV to talk to; throws TvNotAnswering if ignored. */
  async standby(): Promise<boolean> {
    const tv = await this.connect();
    if (!tv) return false;
    await this.send(['-d', tv.device, '--to', '0', '--standby']);
    return true;
  }

  /** Sends a message addressed to the TV and checks that the TV acknowledged it. */
  private async send(args: string[]): Promise<void> {
    if (transmitFailed(await this.runner.run(args))) throw new TvNotAnswering();
  }
}
