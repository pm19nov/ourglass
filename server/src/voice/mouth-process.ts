/**
 * The mouth's own process, started by mouth.ts: turns a sentence into speech on this device and plays it on the TV.
 * Separate from the server for the same reasons as the ear. It is given no secrets, and what it says goes nowhere else.
 */
import { setPriority } from 'node:os';
import { pieces, speakable } from '../../../shared/speakable.js';
import { loadPiper } from './piper.js';
import { finish, levels, silence } from './sound.js';
import { play, type Playing } from './speaker.js';

export interface MouthOptions {
  modelsDir: string;
  /** VOICE_OUTPUT; null = find the TV. */
  device: string | null;
  /** Said often: made ready while nothing else is going on, so they come at once. */
  often: string[];
}
export type MouthCommand = { type: 'say'; id: number; text: string } | { type: 'stop' };
export type MouthMessage =
  | { type: 'ready' }
  | { type: 'level'; level: number }
  | { type: 'done'; id: number; problem?: string; firstMs?: number }
  | { type: 'broken'; why: string };

/** A TV swallows the first moment of sound after a silence. */
const LEAD_MS = 300;
const PAUSE_MS = 160;
const LEVEL_MS = 160;

const send = (m: MouthMessage) => void (process.connected && process.send?.(m));
const options = JSON.parse(process.argv[2] ?? '{}') as MouthOptions;
// Never outlive the server.
process.on('disconnect', () => process.exit(0));
try {
  setPriority(5); // the TV's picture goes first
} catch {
  // not allowed: then not
}

try {
  const voice = await loadPiper(options.modelsDir);

  const ready = new Map<string, Buffer>();
  let work: Promise<unknown> = Promise.resolve();
  /** One piece of speech. The voice does one at a time, in the order asked. */
  const make = (piece: ReturnType<typeof pieces>[number], wanted: () => boolean): Promise<Buffer | null> => {
    const next = work.then(async () => {
      const have = ready.get(JSON.stringify(piece));
      if (have) return have;
      if (!wanted()) return null;
      return finish(await voice.make(piece));
    });
    work = next.catch(() => {});
    return next;
  };

  let current = 0;
  let playing: Playing | null = null;
  let orb: NodeJS.Timeout | undefined;
  const stop = () => {
    current++;
    clearInterval(orb);
    playing?.stop();
    playing = null;
  };

  /** From being asked to the first sound. */
  let firstMs: number | undefined;
  const say = async (text: string): Promise<void> => {
    stop();
    const asked = Date.now();
    firstMs = undefined;
    const me = current;
    const wanted = () => me === current;
    const loud: number[] = [];
    let out: Playing | null = null;
    try {
      for (const piece of pieces(speakable(text))) {
        const pcm = await make(piece, wanted);
        if (!pcm || !wanted()) return;
        if (!out) {
          out = await play(options.device);
          if (!wanted()) return out.stop();
          playing = out;
          firstMs = Date.now() - asked;
          const lead = silence(LEAD_MS);
          out.write(lead);
          loud.push(...levels(lead, LEVEL_MS));
          orb = setInterval(() => {
            const level = loud.shift();
            if (level !== undefined) send({ type: 'level', level });
          }, LEVEL_MS);
        }
        const sound = Buffer.concat([pcm, silence(PAUSE_MS)]);
        out.write(sound);
        loud.push(...levels(sound, LEVEL_MS));
      }
      await out?.end();
    } catch (err) {
      out?.stop();
      throw err;
    } finally {
      if (wanted()) {
        clearInterval(orb);
        playing = null;
      }
    }
  };

  process.on('exit', () => playing?.stop());
  process.on('message', (raw) => {
    const m = raw as MouthCommand;
    if (m.type === 'stop') return stop();
    say(m.text).then(
      () => send({ type: 'done', id: m.id, ...(firstMs === undefined ? {} : { firstMs }) }),
      (err: Error) => send({ type: 'done', id: m.id, problem: err.message }),
    );
  });
  send({ type: 'ready' });
  for (const text of options.often)
    for (const piece of pieces(speakable(text))) {
      const pcm = await make(piece, () => true);
      // Only these: what he answered is not kept.
      if (pcm) ready.set(JSON.stringify(piece), pcm);
    }
} catch (err) {
  send({ type: 'broken', why: err instanceof Error ? err.message : String(err) });
  // Give the message time to leave.
  setTimeout(() => process.exit(1), 200);
}
