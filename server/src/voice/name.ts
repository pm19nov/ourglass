/**
 * Was that "Jarvis"? Asks a small Whisper on this device (native/name-spotter) how likely it is that a moment of speech
 * begins with the name. Nothing leaves the device, and nothing is kept.
 *
 * Whisper rather than a ready-made wake word: openWakeWord's "hey jarvis" heard 2 of 10 tries in an accented voice
 * across a real living room. This heard all 17, with no false alarm in two hours of audiobooks; its weakest true score
 * was -8.8 and the best false one -9.9. Names that sound alike ("Java is…", "Harvest…") can still pass; then the request
 * itself is judged not to be for Jarvis.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setPriority } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * No hint that the name is coming. With one ("Jarvis, add milk.") Whisper hears it everywhere: 39 false alarms in two
 * hours of audiobooks, against none without, for the same tries heard.
 */
const PROMPT = '';
/** With the space Whisper puts before a word. */
const NAMES = [' Jarvis', ' Hey Jarvis'];
/** Half of this one is "Hey", which is easily certain: "Hey Charlie" scores -5, "Hey Jarvis" -1. */
const HEY_PENALTY = 4;
/** 2.2 s of sound at most (Whisper's full 30 s would take a Pi 4 five seconds). */
const AUDIO_CONTEXT = 112;
const THREADS = 3;
const ANSWER_MS = 10_000;

export interface NameSpotter {
  /** 0 = certainly the name, -10 = certainly not. */
  score(sound: Int16Array[]): Promise<number>;
}

/** The program for this machine, in the release or the project folder; null when there is none. */
export function spotterProgram(from = path.dirname(fileURLToPath(import.meta.url))): string | null {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'native/name-spotter/bin', `${process.platform}-${process.arch}`, 'name-spotter');
    if (existsSync(file)) return file;
    if (dir === path.dirname(dir)) return null;
  }
}

/** One line of its output: "-0.12 -7.90 | Jarvis" → the best of the two. */
export function readScore(line: string): number {
  const [name, hey] = line.split('|')[0]!.trim().split(/\s+/).map(Number);
  const best = Math.max(name ?? NaN, (hey ?? NaN) - HEY_PENALTY);
  if (!Number.isFinite(best)) throw new Error('The name spotter gave no score.');
  return best;
}

export class WhisperSpotter implements NameSpotter {
  private buffer = '';
  private waiting: { resolve: (line: string) => void; reject: (err: Error) => void; timer: NodeJS.Timeout } | null = null;
  private dead: Error | null = null;

  private constructor(private readonly child: ChildProcess) {
    child.stdout!.setEncoding('utf8').on('data', (d: string) => {
      this.buffer += d;
      for (let end = this.buffer.indexOf('\n'); end >= 0; end = this.buffer.indexOf('\n')) {
        const line = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        clearTimeout(this.waiting?.timer);
        this.waiting?.resolve(line);
        this.waiting = null;
      }
    });
    child.stdin!.on('error', () => {}); // its exit is what matters
    child.once('error', (err) => this.fail(err));
    child.once('exit', (code) => this.fail(new Error(`The name spotter stopped (${code ?? 'killed'}).`)));
  }

  static async start(model: string, program = spotterProgram()): Promise<WhisperSpotter> {
    if (!program) throw new Error(`There is no name spotter for ${process.platform}-${process.arch} (native/name-spotter).`);
    const child = spawn(program, [model, String(THREADS), String(AUDIO_CONTEXT), PROMPT, ...NAMES], { stdio: ['pipe', 'pipe', 'inherit'] });
    const spotter = new WhisperSpotter(child);
    // The TV's picture goes first.
    try {
      if (child.pid) setPriority(child.pid, 5);
    } catch {
      // not allowed: then not
    }
    await spotter.line(60_000);
    return spotter;
  }

  async score(sound: Int16Array[]): Promise<number> {
    const samples = sound.reduce((n, c) => n + c.length, 0);
    const out = Buffer.alloc(4 + samples * 2);
    out.writeInt32LE(samples, 0);
    let at = 4;
    for (const c of sound) for (const v of c) at = out.writeInt16LE(v, at);
    const answer = this.line(ANSWER_MS);
    this.child.stdin!.write(out);
    return readScore(await answer);
  }

  stop(): void {
    this.fail(new Error('The name spotter was stopped.'));
    this.child.kill('SIGKILL');
  }

  private line(ms: number): Promise<string> {
    if (this.dead) return Promise.reject(this.dead);
    if (this.waiting) return Promise.reject(new Error('The name spotter is asked one thing at a time.'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new Error('The name spotter doesn’t answer.'));
        this.stop();
      }, ms);
      this.waiting = { resolve, reject, timer };
    });
  }

  private fail(err: Error): void {
    this.dead ??= err;
    clearTimeout(this.waiting?.timer);
    this.waiting?.reject(err);
    this.waiting = null;
  }
}
