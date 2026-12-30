/**
 * Finishing the voice for a TV's small speakers: less boom, clearer consonants, an even loudness; then 44.1 kHz stereo, which HDMI takes as it is. Pure, and quick (a few ms per second of speech).
 */
export const VOICE_RATE = 22_050;
export const OUT_RATE = 44_100;
/** Bytes per second of finished sound: stereo, 16 bit. */
export const OUT_BYTES = OUT_RATE * 4;

/** A standard second-order filter (RBJ's audio cookbook), run over the samples in place. */
function filter(x: Float32Array, kind: 'highpass' | 'peak', hz: number, q: number, db = 0): void {
  const w = (2 * Math.PI * hz) / VOICE_RATE;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a = 10 ** (db / 40);
  const [b0, b1, b2, a0, a1, a2] =
    kind === 'highpass'
      ? [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha]
      : [1 + alpha * a, -2 * cos, 1 - alpha * a, 1 + alpha / a, -2 * cos, 1 - alpha / a];
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    const v = x[i]!;
    const y = (b0! * v + b1! * x1 + b2! * x2 - a1! * y1 - a2! * y2) / a0!;
    x2 = x1;
    x1 = v;
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
}

/** Average loudness of the spoken parts (-19 dB), about that of a TV programme's dialogue. */
const LOUDNESS = 0.112;
/** Bends above this instead of clipping. */
const KNEE = 0.7;

export function finish(voice: Float32Array): Buffer {
  const x = Float32Array.from(voice);
  filter(x, 'highpass', 85, 0.7);
  filter(x, 'peak', 160, 0.8, 2);
  filter(x, 'peak', 3_200, 0.9, 2.5);

  // Only where someone is speaking, so pauses don't make it louder.
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  let sum = 0;
  let n = 0;
  for (const v of x) if (Math.abs(v) > peak * 0.05) [sum, n] = [sum + v * v, n + 1];
  const gain = n ? LOUDNESS / Math.sqrt(sum / n) : 0;

  const fade = Math.min(x.length, Math.round(0.004 * VOICE_RATE));
  const sample = (i: number) => {
    const v = (x[Math.min(x.length - 1, Math.max(0, i))] ?? 0) * gain * Math.min(1, i / fade, (x.length - 1 - i) / fade);
    const over = Math.abs(v) - KNEE;
    return over > 0 ? Math.sign(v) * (KNEE + (1 - KNEE) * Math.tanh(over / (1 - KNEE))) : v;
  };
  const out = Buffer.alloc(x.length * 8);
  const put = (at: number, v: number) => {
    const s = Math.round(Math.max(-1, Math.min(1, v)) * 32767);
    out.writeInt16LE(s, at);
    out.writeInt16LE(s, at + 2);
  };
  // Twice the rate: the samples in between follow a curve through their four neighbours.
  let [a, b, c, d] = [0, x.length ? sample(0) : 0, x.length > 1 ? sample(1) : 0, 0];
  for (let i = 0; i < x.length; i++) {
    d = i + 2 < x.length ? sample(i + 2) : 0;
    put(i * 8, b);
    put(i * 8 + 4, (9 * (b + c) - a - d) / 16);
    [a, b, c] = [b, c, d];
  }
  return out;
}

export const silence = (ms: number): Buffer => Buffer.alloc(Math.round((ms / 1000) * OUT_RATE) * 4);

/** Loudness 0–1 of each `ms` of finished sound, for the orb. */
export function levels(pcm: Buffer, ms: number): number[] {
  const step = Math.round((ms / 1000) * OUT_RATE) * 4;
  const out: number[] = [];
  for (let from = 0; from < pcm.length; from += step) {
    let sum = 0;
    let n = 0;
    for (let i = from; i + 1 < Math.min(pcm.length, from + step); i += 16) [sum, n] = [sum + pcm.readInt16LE(i) ** 2, n + 1];
    out.push(Math.round(Math.min(1, (Math.sqrt(sum / Math.max(1, n)) / 32768) * 5) * 100) / 100);
  }
  return out;
}
