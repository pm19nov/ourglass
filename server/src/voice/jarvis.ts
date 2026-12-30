/**
 * One conversation at a time: "Jarvis" → listen → work it out → show it → "yes" → write it (or answer).
 *
 * Rules it keeps:
 * - nothing is written without a yes, by voice or OK on the remote, and it can be undone afterwards;
 * - whatever goes wrong ends on screen in plain words, then back to waiting: it never gets stuck (every phase has a
 *   time limit);
 * - what was said is never logged.
 */
import { isUndo, type JarvisState, stripWake, yesNo } from '../../../shared/voice.js';
import { dateKey } from '../../../shared/time.js';
import type { ViewName } from '../../../shared/types.js';
import {
  type Action,
  ANSWER_SCHEMA,
  buildMessages,
  FINAL_SCHEMA,
  type Exchange,
  type Household,
  type Looked,
  type Need,
  remember,
  stalls,
  toCards,
  toPlan,
} from './brain.js';
import type { Ear } from './ear.js';
import type { Mouth } from './mouth.js';
import { type Groq, VoiceError, type VoiceProblem } from './groq.js';
import { foundCard, type Search, search, upcoming, withOtherNames } from './search.js';
import { type Hands, perform, type Performed } from './perform.js';

const PROBLEMS: Record<VoiceProblem, string> = {
  busy: 'I’ve reached the free limit for now. Try again in a minute.',
  key: 'My Groq key isn’t working. Check GROQ_API_KEY in the settings.',
  offline: 'I can’t reach the internet right now.',
  failed: 'Something went wrong on my side. Try again?',
};

/** Longest each phase stays on screen without anything happening. */
export const SHOW_MS = { confirm: 25_000, done: 9_000, problem: 7_000, recording: 25_000, working: 60_000, undo: 10 * 60_000 };
/** Added to a phase while he speaks, in case the voice hangs. */
const SPEAKING_MS = 45_000;
/** What he says most, made ready beforehand. */
export const OFTEN = ['Shall I add this?', 'Shall I add these?', 'Done.', 'Taken back.'];
const readingTime = (text: string) => Math.min(20_000, 5_000 + text.length * 70);

/** Runs the model's searches, numbering the results across them (E1, E2...) as one list. */
export function look(searches: Search[], h: Household): Looked[] {
  let n = 0;
  const today = dateKey(h.now, h.timezone);
  const all = searches.map((asked) => {
    const s = withOtherNames(upcoming(asked, today));
    const { found, more } = search(h.events, s, h.timezone);
    return { search: s, found: found.map((f) => ({ ...f, id: `E${++n}` })), more };
  });
  return all;
}

export interface JarvisOptions {
  ear: Ear;
  groq: Pick<Groq, 'transcribe' | 'think'>;
  /** What the model may know, as of now. */
  household: () => Promise<Household>;
  hands: Hands;
  /** Counts a request; false when today's limit is reached. */
  take: () => boolean;
  show: (state: JarvisState) => void;
  view: (view: ViewName) => void;
  /** His voice; without one he only writes. */
  mouth?: Mouth | null;
  /** True while Jarvis should stay quiet (a game is on). */
  busy?: () => boolean;
  log: (msg: string) => void;
}

export class Jarvis {
  private current: JarvisState = { phase: 'idle' };
  private history: Exchange[] = [];
  /** What the model has been shown in this conversation. */
  private readonly parts = new Set<Need>();
  private looked: Looked[] = [];
  private pending: { actions: Action[]; household: Household; say: string } | null = null;
  private last: { performed: Performed; at: number } | null = null;
  private timer: NodeJS.Timeout | undefined;
  /** Goes up whenever the conversation moves on, so a late answer to something cancelled is dropped. */
  private turn = 0;
  /** The recording begins with the name, and only the first can turn out to hold nothing else. */
  private named = false;

  constructor(private readonly opts: JarvisOptions) {}

  state(): JarvisState {
    return this.current;
  }

  // ---------- From the ear ----------

  wake(): void {
    if (this.opts.busy?.()) return this.opts.ear.wait();
    // Over a card that is waiting for a yes, the request continues that conversation; otherwise it's a new one.
    if (!this.pending && this.current.phase !== 'answer') this.history = [];
    this.turn++;
    this.named = true;
    this.set({ phase: 'listening', ...(this.pending ? { cards: this.cards(), replying: true } : {}) }, SHOW_MS.recording);
  }

  nothing(): void {
    // No reply to the cards: they stay a little longer for OK on the remote, and "Jarvis, yes" works too.
    if (this.pending) return this.confirm(this.pending.say, false, 15_000);
    this.idle();
  }

  /** The microphone or its process went away mid-sentence. */
  lost(): void {
    if (this.current.phase === 'listening' || this.current.replying) this.nothing();
  }

  async heard(wav: Buffer): Promise<void> {
    const turn = this.think();
    try {
      if (!this.opts.take()) return this.problem('That’s all my free requests for today. I’ll be back tomorrow.');
      const h = await this.opts.household();
      const said = await this.opts.groq.transcribe(wav, 'Jarvis, add milk to the list.');
      if (turn !== this.turn) return;
      const { named } = this;
      this.named = false;
      const request = stripWake(said, named);
      // "Jarvis", then a pause to think: the orb stays for the request itself.
      if (named && !request) {
        this.opts.ear.reply();
        return this.set({ phase: 'listening', ...(this.pending ? { cards: this.cards() } : {}), replying: true }, SHOW_MS.recording);
      }
      await this.understand(request, h, turn);
    } catch (err) {
      this.failed(err, turn);
    }
  }

  // ---------- From the remote ----------

  /** The same as saying it (used for testing without a microphone). */
  async say(text: string): Promise<void> {
    const turn = this.think();
    try {
      if (!this.opts.take()) return this.problem('That’s all my free requests for today. I’ll be back tomorrow.');
      await this.understand(stripWake(text), await this.opts.household(), turn);
    } catch (err) {
      this.failed(err, turn);
    }
  }

  /** OK: yes to the cards. */
  async yes(): Promise<void> {
    const { pending } = this;
    if (!pending) return;
    this.pending = null;
    const turn = ++this.turn;
    this.opts.ear.pause();
    const cards = toCards(pending.actions, pending.household);
    this.set({ phase: 'doing', cards }, SHOW_MS.working);
    const performed = await perform(pending.actions, pending.household.names, this.opts.hands, this.opts.log);
    // Even if the conversation has moved on, what was written can still be undone.
    const ok = performed.saved.filter(Boolean).length;
    if (ok) this.last = { performed, at: Date.now() };
    if (turn !== this.turn) return;
    this.history = [];
    if (!ok) return this.problem('I couldn’t save that. Nothing was added.');
    const say = ok < cards.length ? `I saved ${ok} of ${cards.length}. The faded ones didn’t go through.` : 'Done.';
    this.tell(
      { phase: 'done', say, cards: cards.map((c, i) => (performed.saved[i] ? c : { ...c, failed: true })), canUndo: true },
      SHOW_MS.done,
    );
  }

  /** Back: no to the cards, undo what was just done, or simply go away. */
  async back(): Promise<void> {
    if (this.current.phase === 'doing') return; // already being written: it can be undone in a moment
    if (this.current.phase === 'done' && this.current.canUndo) return this.undo();
    this.idle();
  }

  // ---------- Inside ----------

  private async understand(said: string, h: Household, turn: number): Promise<void> {
    if (!said) return this.nothing();
    const reply = this.pending ? yesNo(said) : null;
    if (reply === 'yes') return this.yes();
    if (reply === 'no') return this.idle();
    if (isUndo(said)) return this.undo();

    this.set({ ...this.current, phase: 'thinking', heard: said }, SHOW_MS.working);
    if (!this.history.length) {
      this.parts.clear();
      this.looked = [];
    }
    let fresh = false;
    const ask = async (final = false) => {
      const messages = buildMessages(h, said, this.history, this.parts, this.looked, final);
      return toPlan(await this.opts.groq.think(messages, final ? FINAL_SCHEMA : ANSWER_SCHEMA), h, this.looked, fresh);
    };
    let plan = await ask();
    // What it forgets to ask for is nearly always something about Ourglass itself.
    if (stalls(plan)) plan = { ...plan, needs: ['ourglass'] };
    // The first time it sees no calendar, weather or list items; only what this request needs is added.
    if ((plan.needs.length || plan.searches.length) && turn === this.turn) {
      plan.needs.forEach((n) => this.parts.add(n));
      fresh = plan.searches.length > 0;
      if (fresh) this.looked = look(plan.searches, h);
      plan = await ask(true);
    }
    if (turn !== this.turn) return;
    if (plan.needs.length || plan.searches.length) return this.problem(PROBLEMS.failed);
    // Someone talking to someone else: cards that were waiting keep waiting, otherwise it slips away quietly.
    if (!plan.forMe) return this.nothing();

    if (plan.view) this.opts.view(plan.view);
    if (plan.actions.length) {
      this.pending = { actions: plan.actions, household: h, say: plan.say };
      this.history.push({ heard: said, reply: remember(plan) });
      return this.confirm(plan.say, true, SHOW_MS.confirm, said);
    }
    this.pending = null;
    if (!plan.say) return this.idle();
    this.history.push({ heard: said, reply: remember(plan) });
    const cards = plan.found.map((f) => foundCard(f, h.now, h.timezone, h.clock));
    this.tell(
      { phase: 'answer', heard: said, say: plan.say, ...(cards.length ? { cards } : {}) },
      plan.asks ? SHOW_MS.recording : readingTime(plan.say) + Math.min(cards.length, 8) * 1_500,
      plan.asks,
    );
  }

  private async undo(): Promise<void> {
    const last = this.last;
    this.pending = null;
    if (!last || Date.now() - last.at > SHOW_MS.undo) return this.problem('There’s nothing to undo.');
    this.last = null;
    const turn = ++this.turn;
    this.opts.ear.wait();
    this.set({ phase: 'doing', say: 'Taking it back…' }, SHOW_MS.working);
    const clean = await last.performed.undo();
    if (turn !== this.turn) return;
    if (!clean) return this.problem('I couldn’t take all of it back. Check the list or calendar.');
    this.tell({ phase: 'done', say: 'Taken back.', canUndo: false }, 4_000);
  }

  private confirm(say: string, listen: boolean, ms: number, heard = this.current.heard): void {
    const state: JarvisState = { phase: 'confirm', say, cards: this.cards(), ...(heard ? { heard } : {}) };
    // Asked once: when nobody answers, the cards simply stay a little longer.
    if (listen) return this.tell(state, ms, true);
    this.opts.ear.wait();
    this.set(state, ms);
  }

  private cards() {
    return this.pending ? toCards(this.pending.actions, this.pending.household) : [];
  }

  private think(): number {
    this.opts.ear.pause();
    this.set({ ...this.current, phase: 'thinking', replying: false }, SHOW_MS.working);
    return ++this.turn;
  }

  private failed(err: unknown, turn: number): void {
    this.opts.log(`voice: ${err instanceof VoiceError ? err.message : `failed (${(err as Error).name})`}`);
    if (turn === this.turn) this.problem(PROBLEMS[err instanceof VoiceError ? err.kind : 'failed']);
  }

  private problem(say: string): void {
    this.pending = null;
    this.turn++;
    this.tell({ phase: 'problem', say }, SHOW_MS.problem);
  }

  private idle(): void {
    this.pending = null;
    this.history = [];
    this.turn++;
    this.opts.ear.wait();
    this.set({ phase: 'idle' });
  }

  /**
   * Shows a state and says it out loud. The ear stays shut meanwhile, so he never hears himself; then it waits for the
   * name again, or for a reply.
   */
  private tell(state: JarvisState, ms: number, reply = false): void {
    const { ear, mouth } = this.opts;
    const next = () => {
      if (reply) ear.reply();
      else ear.wait();
      this.set(reply ? { ...state, replying: true } : state, ms);
    };
    if (!mouth?.able() || !state.say) return next();
    ear.pause();
    const speaking = { ...state, speaking: true };
    this.set(speaking, SPEAKING_MS);
    void mouth.say(state.say).then(() => {
      // Anything else that happened meanwhile (OK, Back) has moved on from here.
      if (this.current === speaking) next();
    });
  }

  /** Shows a state; after `ms` without anything new, back to waiting. */
  private set(state: JarvisState, ms?: number): void {
    clearTimeout(this.timer);
    this.opts.mouth?.stop();
    this.current = state;
    this.opts.show(state);
    if (ms === undefined) return;
    this.timer = setTimeout(() => this.idle(), ms);
    this.timer.unref();
  }
}
