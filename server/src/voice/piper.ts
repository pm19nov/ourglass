/**
 * The voice itself: Piper on this device, free and offline. Another voice only has to provide the same `Voice`
 * (mouth-process.ts plays it, and everything around it stays as it is).
 */
import type { Clause } from '../../../shared/speakable.js';
import { ensureModels, VOICE_MODEL } from './models.js';
import { ACCENT, loadPhonemizer, pieceToIds } from './phonemes.js';

export interface Voice {
  /** One piece of speech, as samples (-1 to 1) at VOICE_RATE. Asked one at a time. */
  make(piece: Clause[]): Promise<Float32Array>;
}

/** One of the 109 people in the model: a calm Englishman (VCTK p274). */
const SPEAKER = 10;
/** Slower than he spoke, for a room; and the model's own settings for how much it varies tone and rhythm. */
const PACE = 1.15;
const TONE = 0.333;
const RHYTHM = 0.5;
/** With three of the Pi's four cores it speaks in about 0.4 of real time; one is left for the TV's picture. */
const THREADS = 3;

export async function loadPiper(modelsDir: string): Promise<Voice> {
  const { voice } = await ensureModels(modelsDir, fetch, VOICE_MODEL);
  const ort = await import('onnxruntime-node');
  const session = await ort.InferenceSession.create(voice, { intraOpNumThreads: THREADS, interOpNumThreads: 1, logSeverityLevel: 3 });
  const phonemize = await loadPhonemizer();
  // Half a second slower the first time it meets numbers, dates and the like: better now than in the first answer.
  await phonemize("Good evening. You have 12 things on Tuesday, January the 5th, 2027; it's 72 degrees at 6 30 P M, isn't it?", ACCENT);
  return {
    make: async (piece) => {
      const ids = await pieceToIds(piece, phonemize);
      const out = await session.run({
        input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
        input_lengths: new ort.Tensor('int64', [BigInt(ids.length)], [1]),
        scales: new ort.Tensor('float32', [TONE, PACE, RHYTHM], [3]),
        sid: new ort.Tensor('int64', [BigInt(SPEAKER)], [1]),
      });
      return out[session.outputNames[0]!]!.data as Float32Array;
    },
  };
}
