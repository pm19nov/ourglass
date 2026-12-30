/**
 * Playing sound on the TV: `aplay` straight to HDMI, so the lean session's sound server stays off. On a Mac
 * (development) ffplay plays it.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { OUT_BYTES, OUT_RATE } from './sound.js';

/** Longer than the sound itself by this much: the player hangs (a TV that went away mid-sentence). */
const HANG_MS = 5_000;

/** Playback devices in `aplay -l`, HDMI ones first. By card name: numbers change between boots. */
export function playbackCards(listing: string): { card: string; hdmi: boolean }[] {
  const found = [...listing.matchAll(/^card \d+: (\S+) \[([^\]]*)\], device \d+: (.*)$/gm)].map((m) => ({
    card: m[1]!,
    hdmi: /hdmi/i.test(`${m[1]} ${m[2]} ${m[3]}`),
  }));
  const cards = found.filter((f, i) => found.findIndex((o) => o.card === f.card) === i);
  return [...cards.filter((c) => c.hdmi), ...cards.filter((c) => !c.hdmi)];
}

const run = (bin: string, args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(bin, args, { env: { ...process.env, LC_ALL: 'C' }, timeout: 5_000 }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
  );

/** The HDMI port with a TV on it (a Pi 4 has two), else the first output there is. */
async function findOutput(): Promise<string> {
  const cards = playbackCards(await run('aplay', ['-l']));
  if (!cards.length) throw new Error('There is no sound output.');
  for (const { card, hdmi } of cards) {
    if (!hdmi) continue;
    const jack = await run('amixer', ['-c', card, 'cget', "iface=CARD,name='HDMI Jack'"]).catch(() => '');
    if (/: values=on/.test(jack)) return `default:CARD=${card}`;
  }
  return `default:CARD=${cards[0]!.card}`;
}

async function command(device: string | null): Promise<[string, string[]]> {
  if (process.platform === 'darwin') {
    const raw = ['-f', 's16le', '-ar', String(OUT_RATE), '-ch_layout', 'stereo', '-i', '-'];
    return ['ffplay', ['-hide_banner', '-loglevel', 'error', '-nodisp', '-autoexit', ...raw]];
  }
  const to = device ?? (await findOutput());
  return ['aplay', ['-q', '-D', to, '-t', 'raw', '-f', 'S16_LE', '-r', String(OUT_RATE), '-c', '2']];
}

export interface Playing {
  write(pcm: Buffer): void;
  /** No more to come. Resolves when all of it has been heard; rejects when it couldn't be played. */
  end(): Promise<void>;
  stop(): void;
}

/** VOICE_OUTPUT, or null to find the TV. */
export async function play(device: string | null, start: typeof spawn = spawn): Promise<Playing> {
  const [bin, args] = await command(device);
  const child: ChildProcess = start(bin, args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let said = '';
  let stopped = false;
  let bytes = 0;
  const began = Date.now();
  let hang: NodeJS.Timeout | undefined;
  child.stderr!.on('data', (d: Buffer) => (said = (said + d.toString()).slice(-300)));
  child.stdin!.on('error', () => {}); // its exit is what matters
  const closed = new Promise<void>((resolve, reject) => {
    child.once('error', (err: NodeJS.ErrnoException) =>
      reject(err.code === 'ENOENT' ? new Error(`The player is missing (${bin}: install alsa-utils).`) : err),
    );
    child.once('close', (code) => {
      clearTimeout(hang);
      if (stopped || code === 0) resolve();
      else reject(new Error(said.trim().split('\n').at(-1) || `The player stopped (${code ?? 'killed'}).`));
    });
  });
  closed.catch(() => {}); // whoever calls end() hears about it
  return {
    write: (pcm) => {
      bytes += pcm.length;
      if (child.stdin!.writable) child.stdin!.write(pcm);
    },
    end: () => {
      const left = (bytes / OUT_BYTES) * 1000 - (Date.now() - began);
      hang = setTimeout(() => child.kill('SIGKILL'), Math.max(0, left) + HANG_MS);
      child.stdin!.end();
      return closed;
    },
    stop: () => {
      stopped = true;
      child.kill('SIGKILL');
    },
  };
}
