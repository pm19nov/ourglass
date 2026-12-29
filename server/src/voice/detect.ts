/**
 * Knowing when someone is talking, and when they have stopped. Runs on the device; nothing leaves it here.
 * Silero VAD, a much better judge than loudness in a kitchen with a fan on. (The name is name.ts.)
 */
import type { InferenceSession } from 'onnxruntime-node';

export const RATE = 16_000;
/** 80 ms: the step the speech detector works in, and the size of every chunk in this folder. */
export const CHUNK = 1280;
export const CHUNK_MS = 80;

type Ort = typeof import('onnxruntime-node');

export async function loadSpeech(file: string): Promise<SpeechDetector> {
  const ort = await import('onnxruntime-node');
  // One thread: the network is tiny, and the TV's browser needs the other cores.
  const session = await ort.InferenceSession.create(file, {
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
    executionMode: 'sequential',
    logSeverityLevel: 3,
  });
  return new SpeechDetector(ort, session);
}

export class SpeechDetector {
  private h = new Float32Array(2 * 64);
  private c = new Float32Array(2 * 64);

  constructor(
    private readonly ort: Ort,
    private readonly session: InferenceSession,
  ) {}

  reset(): void {
    this.h.fill(0);
    this.c.fill(0);
  }

  /** The next 80 ms. Returns how likely it is that someone is talking, 0–1 (the higher of its two halves). */
  async push(chunk: Int16Array): Promise<number> {
    let best = 0;
    for (const at of [0, CHUNK / 2]) {
      const input = Float32Array.from(chunk.subarray(at, at + CHUNK / 2), (v) => v / 32768);
      const out = await this.session.run({
        input: new this.ort.Tensor('float32', input, [1, input.length]),
        sr: new this.ort.Tensor('int64', BigInt64Array.of(BigInt(RATE)), []),
        h: new this.ort.Tensor('float32', this.h, [2, 1, 64]),
        c: new this.ort.Tensor('float32', this.c, [2, 1, 64]),
      });
      this.h = new Float32Array(out.hn!.data as Float32Array);
      this.c = new Float32Array(out.cn!.data as Float32Array);
      best = Math.max(best, (out.output!.data as Float32Array)[0] ?? 0);
    }
    return best;
  }
}

/** How long to wait for speech, how long a pause ends it, and the most to record. */
export interface TurnLimits {
  startMs: number;
  pauseMs: number;
  maxMs: number;
}

/**
 * Decides when one spoken request is over, from the speech score of each chunk. Pure.
 * `nothing`: nobody said anything in time. `end`: they said something and stopped (or it hit the limit).
 */
export class Turn {
  private elapsed = 0;
  private spoken = 0;
  private quiet = 0;

  constructor(
    private readonly limits: TurnLimits,
    /** They are already talking: the request came right after the name ("Jarvis, add milk"). */
    begun = false,
  ) {
    if (begun) this.spoken = 2 * CHUNK_MS;
  }

  push(speech: number): 'more' | 'end' | 'nothing' {
    this.elapsed += CHUNK_MS;
    if (speech >= 0.5) {
      this.spoken += CHUNK_MS;
      this.quiet = 0;
    } else {
      this.quiet += CHUNK_MS;
    }
    // Two chunks at least: a cough or a cupboard door isn't a request.
    const started = this.spoken >= 2 * CHUNK_MS;
    if (started && this.quiet >= this.limits.pauseMs) return 'end';
    if (!started && this.elapsed >= this.limits.startMs) return 'nothing';
    if (this.elapsed >= this.limits.maxMs) return started ? 'end' : 'nothing';
    return 'more';
  }
}

/** Loudness of a chunk as 0–1 on a scale that suits speech across a room (-55 dB to -15 dB). */
export function level(chunk: Int16Array): number {
  let sum = 0;
  for (const v of chunk) sum += v * v;
  const db = 20 * Math.log10(Math.sqrt(sum / Math.max(1, chunk.length)) / 32768 + 1e-9);
  return Math.min(1, Math.max(0, (db + 55) / 40));
}

/** 16 kHz mono 16-bit sound as a WAV file. */
export function toWav(chunks: Int16Array[]): Buffer {
  const samples = chunks.reduce((n, c) => n + c.length, 0);
  const out = Buffer.alloc(44 + samples * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(RATE, 24);
  out.writeUInt32LE(RATE * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples * 2, 40);
  let at = 44;
  for (const c of chunks) for (const v of c) at = out.writeInt16LE(v, at);
  return out;
}
