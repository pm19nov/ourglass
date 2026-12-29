/**
 * The microphone as a stream of 80 ms chunks (16 kHz mono): `arecord` on the Pi, straight from ALSA, so the lean
 * session's sound server stays off. On a Mac (development) ffmpeg records the default microphone.
 *
 * Runs until stopped: a webcam that is unplugged, or a recorder that goes silent, is retried every few seconds.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { CHUNK, RATE } from './detect.js';

const RETRY_MS = 5_000;
/** A working recorder delivers 12 chunks a second; this long without one means it hangs. */
const STALL_MS = 6_000;
/** Even a quiet room has some noise: nothing but zeros for this long means the microphone is switched off somewhere. */
const DEAD_MS = 3_000;
export const DEAD = 'The microphone sends only silence. Is it switched off?';

/**
 * The first recording device in `arecord -l`, USB ones first (a webcam or conference mic, not a TV capture stick's
 * HDMI). By card name, not number: numbers change between boots.
 */
export function pickCaptureDevice(listing: string): string | null {
  const found = [...listing.matchAll(/^card \d+: (\S+) \[([^\]]*)\], device (\d+): (.*)$/gm)].map((m) => ({
    device: `plughw:CARD=${m[1]},DEV=${m[3]}`,
    usb: /usb|webcam|camera|mic/i.test(`${m[1]} ${m[2]} ${m[4]}`),
  }));
  return (found.find((f) => f.usb) ?? found[0])?.device ?? null;
}

const listing = () =>
  new Promise<string>((resolve, reject) =>
    execFile('arecord', ['-l'], { env: { ...process.env, LC_ALL: 'C' }, timeout: 5_000 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    ),
  );

/**
 * The switches and volumes of a card's microphone, from `amixer -c <card> scontents`: which are off or turned down, as
 * `amixer sset` arguments. Many USB webcams start with theirs off, and nothing in the lean session turns it on.
 */
export function captureFixes(contents: string): string[][] {
  return contents
    .split(/^(?=Simple mixer control )/m)
    .filter((c) => /^\s+Capabilities:.*\bc(volume|switch)\b/m.test(c))
    .flatMap((c) => {
      const name = /^Simple mixer control ('.*',\d+)/.exec(c)?.[1];
      return name ? [['sset', name, ...(/\bcvolume\b/.test(c) ? ['100%'] : []), ...(/\bcswitch\b/.test(c) ? ['cap'] : [])]] : [];
    });
}

async function switchOn(device: string): Promise<void> {
  const card = /CARD=([^,]+)/.exec(device)?.[1] ?? /^(?:plug)?hw:([^,]+)/.exec(device)?.[1];
  if (!card) return;
  const amixer = (args: string[]) =>
    new Promise<string>((resolve) =>
      execFile('amixer', ['-c', card, ...args], { env: { ...process.env, LC_ALL: 'C' }, timeout: 5_000 }, (err, stdout) =>
        resolve(err ? '' : stdout),
      ),
    );
  for (const fix of captureFixes(await amixer(['scontents']))) await amixer(fix);
}

async function command(device: string | null): Promise<[string, string[]]> {
  if (process.platform === 'darwin') {
    return [
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'avfoundation',
        '-i',
        `:${device ?? 'default'}`,
        '-ac',
        '1',
        '-ar',
        String(RATE),
        '-f',
        's16le',
        '-',
      ],
    ];
  }
  const from = device ?? pickCaptureDevice(await listing());
  if (!from) throw new Error('No microphone found. Is the webcam plugged in?');
  await switchOn(from);
  return ['arecord', ['-q', '-D', from, '-f', 'S16_LE', '-r', String(RATE), '-c', '1', '-t', 'raw']];
}

export interface MicOptions {
  /** VOICE_MIC; null = find one. */
  device: string | null;
  onChunk: (chunk: Int16Array) => void;
  /** 'ok' once sound arrives; otherwise a sentence saying what's wrong. */
  onStatus: (status: string) => void;
}

export class Mic {
  private child: ChildProcess | null = null;
  private stopped = false;
  private retry: NodeJS.Timeout | undefined;
  private status = '';

  constructor(private readonly opts: MicOptions) {}

  start(): this {
    this.stopped = false;
    this.status = ''; // say 'ok' again after being muted
    void this.run();
    return this;
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    this.child?.kill('SIGKILL');
    this.child = null;
  }

  private report(status: string): void {
    if (status === this.status) return;
    this.status = status;
    this.opts.onStatus(status);
  }

  private async run(): Promise<void> {
    let problem = 'The microphone stopped.';
    try {
      const [bin, args] = await command(this.opts.device);
      if (this.stopped) return;
      problem = await this.record(bin, args);
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      problem = e.code === 'ENOENT' ? `The recorder is missing (${e.path ?? 'arecord'}: install alsa-utils).` : e.message;
    }
    if (this.stopped) return;
    this.report(problem);
    this.retry = setTimeout(() => void this.run(), RETRY_MS);
  }

  /** Records until the recorder ends or stalls. Resolves with what went wrong. */
  private record(bin: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      this.child = child;
      let rest: Buffer = Buffer.alloc(0);
      let said = '';
      let stalled = false;
      let silent = 0;
      const kill = () => {
        stalled = true;
        child.kill('SIGKILL');
      };
      let stall = setTimeout(kill, STALL_MS);
      child.stderr.on('data', (d: Buffer) => (said = (said + d.toString()).slice(-300)));
      child.stdout.on('data', (d: Buffer) => {
        clearTimeout(stall);
        stall = setTimeout(kill, STALL_MS);
        silent = d.every((b) => b === 0) ? silent + d.length : 0;
        if (silent === 0) this.report('ok');
        else if (silent >= (DEAD_MS / 1000) * RATE * 2) this.report(DEAD);
        rest = rest.length ? Buffer.concat([rest, d]) : d;
        while (rest.length >= CHUNK * 2) {
          const chunk = new Int16Array(CHUNK);
          for (let i = 0; i < CHUNK; i++) chunk[i] = rest.readInt16LE(i * 2);
          rest = rest.subarray(CHUNK * 2);
          this.opts.onChunk(chunk);
        }
      });
      child.once('error', (err) => {
        clearTimeout(stall);
        reject(err);
      });
      child.once('close', () => {
        clearTimeout(stall);
        resolve(stalled ? 'The microphone went silent.' : `The microphone stopped. ${said.trim().split('\n').at(-1) ?? ''}`.trim());
      });
    });
  }
}
