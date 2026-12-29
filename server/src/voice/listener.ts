/**
 * The listening loop: waits for a phrase that begins with "Jarvis", then records one request until the person stops
 * talking.
 *
 * Sound is only ever kept in memory: the last moments while waiting, and the request itself ("Jarvis, add milk" said in
 * one breath is kept whole). Until the name is heard, nothing leaves this process and its name spotter.
 */
import { CHUNK_MS, level, type SpeechDetector, toWav, Turn, type TurnLimits } from './detect.js';
import type { NameSpotter } from './name.js';

/** To the server. `heard` is a WAV file. */
export type ListenerEvent =
  { type: 'wake'; score: number } | { type: 'level'; level: number } | { type: 'heard'; wav: Buffer } | { type: 'nothing' };

export interface Detectors {
  speech: Pick<SpeechDetector, 'reset' | 'push'>;
  name: NameSpotter;
}

const chunks = (ms: number) => Math.ceil(ms / CHUNK_MS);
/** Above the background by this much (0–1 loudness scale, about 8 dB) counts as someone near saying something. */
const MARGIN = 0.2;
/** Kept from before a phrase got loud: names start softly. */
const BEFORE = chunks(320);
/** The name is looked for in this much of a phrase, or in all of it when it is over sooner. */
const LOOK_AT = chunks(1_280);
/** This much quiet ends a phrase; the next sound may begin with the name again. */
const GAP = chunks(240);
/** Shorter than this is a knock or a cough. */
const SHORTEST = chunks(240);
/** Still talking after this long: more was said than just the name. */
const NAME_ALONE = chunks(960);

export const REQUEST: TurnLimits = { startMs: 6_000, pauseMs: 1_100, maxMs: 15_000 };
export const REPLY: TurnLimits = { startMs: 10_000, pauseMs: 800, maxMs: 12_000 };

type Phrase = { sound: Int16Array[]; loud: number; long: number; quiet: number; speech: number; looked: boolean };
type Mode = { kind: 'waiting' } | { kind: 'recording'; turn: Turn; sound: Int16Array[] } | { kind: 'paused' };

export class Listener {
  private mode: Mode = { kind: 'waiting' };
  private before: Int16Array[] = [];
  private phrase: Phrase | null = null;
  private background = 0.2;
  private queue: Int16Array[] = [];
  private draining = false;
  private tick = 0;

  constructor(
    private readonly detectors: Detectors,
    private readonly opts: {
      /** The name spotter's score from which it is the name, e.g. -9. */
      limit: number;
      emit: (e: ListenerEvent) => void;
      onError: (err: unknown) => void;
    },
  ) {}

  /** Back to waiting for the name. */
  wait(): void {
    this.mode = { kind: 'waiting' };
    this.phrase = null;
    this.before = [];
  }

  /** Record a reply now, without the name ("yes"). */
  reply(): void {
    this.detectors.speech.reset();
    this.mode = { kind: 'recording', turn: new Turn(REPLY), sound: [] };
  }

  /** Ignore everything until wait() or reply() (while a request is being worked out). */
  pause(): void {
    this.mode = { kind: 'paused' };
  }

  push(chunk: Int16Array): void {
    this.queue.push(chunk);
    // Never fall behind: if this device can't keep up, old sound is dropped rather than answered late.
    if (this.queue.length > 75) this.queue.splice(0, this.queue.length - 50);
    void this.drain();
  }

  /** Resolves when everything pushed so far has been dealt with (tests). */
  async settled(): Promise<void> {
    while (this.draining || this.queue.length) await new Promise((r) => setTimeout(r, 1));
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (let c = this.queue.shift(); c; c = this.queue.shift()) await this.handle(c);
    } catch (err) {
      this.opts.onError(err);
    } finally {
      this.draining = false;
    }
  }

  private async handle(chunk: Int16Array): Promise<void> {
    const mode = this.mode;
    if (mode.kind === 'paused') return;
    if (mode.kind === 'recording') return this.record(chunk, mode);

    const now = level(chunk);
    // The background follows quiet quickly and noise slowly, so a fan stops counting after a while but speech doesn't.
    this.background += (now - this.background) * (now < this.background ? 0.2 : 0.004);
    const loud = now > this.background + MARGIN;

    let phrase = this.phrase;
    if (!phrase) {
      if (!loud) {
        this.before.push(chunk);
        if (this.before.length > BEFORE) this.before.shift();
        return;
      }
      phrase = this.phrase = { sound: this.before, loud: 0, long: 0, quiet: 0, speech: 0, looked: false };
      this.before = [];
      this.detectors.speech.reset();
      for (const c of phrase.sound) await this.detectors.speech.push(c);
    }
    phrase.long++;
    phrase.quiet = loud ? 0 : phrase.quiet + 1;
    if (loud) phrase.loud++;
    if (!phrase.looked) {
      phrase.sound.push(chunk);
      phrase.speech = Math.max(phrase.speech, await this.detectors.speech.push(chunk));
    }
    const over = phrase.quiet >= GAP;
    if (!phrase.looked && (over || phrase.long >= LOOK_AT)) {
      phrase.looked = true;
      if (phrase.loud >= SHORTEST && phrase.speech >= 0.3 && (await this.isName(mode, phrase, over))) return;
    }
    // The end of this phrase is what comes before the next one.
    if (over && this.mode === mode) {
      this.before = phrase.looked && phrase.sound.length >= BEFORE ? phrase.sound.slice(-GAP) : [];
      this.phrase = null;
    }
  }

  private async isName(mode: Mode, phrase: Phrase, over: boolean): Promise<boolean> {
    const score = await this.detectors.name.score(phrase.sound);
    // Muted, or answering something else by now.
    if (this.mode !== mode || score < this.opts.limit) return false;
    this.opts.emit({ type: 'wake', score });
    this.phrase = null;
    this.before = [];
    this.mode = { kind: 'recording', turn: new Turn(REQUEST, !over || phrase.long - phrase.quiet >= NAME_ALONE), sound: phrase.sound };
    return true;
  }

  private async record(chunk: Int16Array, mode: Extract<Mode, { kind: 'recording' }>): Promise<void> {
    mode.sound.push(chunk);
    // The orb moves with the voice, six times a second.
    if (this.tick++ % 2 === 0) this.opts.emit({ type: 'level', level: Math.round(level(chunk) * 100) / 100 });
    const verdict = mode.turn.push(await this.detectors.speech.push(chunk));
    if (this.mode !== mode || verdict === 'more') return;
    this.pause();
    this.opts.emit(verdict === 'end' ? { type: 'heard', wav: toWav(mode.sound) } : { type: 'nothing' });
  }
}
