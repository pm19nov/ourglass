/**
 * Jarvis, the voice assistant: what the server tells the display, and small pure helpers for what was said.
 * The server side is server/src/voice/; the orb and cards are web/src/jarvis.ts.
 */
import { remoteKey } from './select.js';
import type { Person } from './types.js';

/**
 * - idle: nothing on screen, waiting for "Jarvis";
 * - listening: the orb is up and the microphone is being recorded;
 * - thinking: working out what was meant;
 * - confirm: cards on screen, waiting for "yes" / OK or "no" / Back;
 * - doing: writing it to Todoist or the calendar;
 * - done: it's in; Back (or "Jarvis, undo") takes it out again;
 * - answer: a spoken question answered in words;
 * - problem: something went wrong, said plainly.
 */
export type JarvisPhase = 'idle' | 'listening' | 'thinking' | 'confirm' | 'doing' | 'done' | 'answer' | 'problem';

/** One thing Jarvis will do (or did), as the display draws it. */
export interface JarvisCard {
  kind: 'item' | 'event' | 'tick';
  title: string;
  /** "Grocery", or "Tue, Jan 5 · 5:00 PM · every week". */
  detail: string;
  person?: Person;
  /** Couldn't be saved. */
  failed?: boolean;
}

export interface JarvisState {
  phase: JarvisPhase;
  /** What was heard, shown back in quotes. */
  heard?: string;
  /** What Jarvis says: always on screen, and out loud when he has a voice. */
  say?: string;
  cards?: JarvisCard[];
  /** The microphone is open for a reply ("yes", or an answer to Jarvis's question). */
  replying?: boolean;
  /** He is saying it out loud; the microphone opens (if at all) when he is done. */
  speaking?: boolean;
  /** `done` only: whether Back can still take it out again. */
  canUndo?: boolean;
}

/** GET /api/voice: for the device card and for working out what's wrong. */
export interface VoiceStatus {
  phase: JarvisPhase;
  muted: boolean;
  /** `ok`: hearing sound. `starting`: not yet. Anything else is a sentence saying what's wrong. */
  mic: 'ok' | 'starting' | (string & {});
  /** His voice. `ok`; `off` (VOICE_SPEAK); `quiet` hours; `starting`; else a sentence saying what's wrong. */
  speech: 'ok' | 'off' | 'quiet' | 'starting' | (string & {});
  /** Requests sent to the speech service today, and the most it will send in a day. */
  usedToday: number;
  dailyLimit: number;
}

/** Whisper writes the name many ways. Only stripped from the start; "Jarvis" later in a sentence stays. */
const WAKE =
  /^[\s"'“‘.,!-]*(?:(?:hey|hay|hi|hello|ok|okay|a|he|hé)[\s,.!-]+)?(?:jarvis|jervis|jarvus|jarves|javis|jarviss|jarwis|jarvish|jardis|darvis|dervis|garvis|jadavis)(?:['’]s)?\b[\s,.!?:;-]*/i;
/** When the name was certainly said (it woke the device), also what sounds like it: "Davis, add milk." */
const LIKE_IT =
  /^[\s"'“‘.,!-]*(?:(?:hey|hay|hi|he)[\s,.!-]+)?(?:[a-z]{1,2}h?[ae]r?[lr]?[vwb][aei][sz]e?|travis|service|jarv\w*)\b[\s,.!?:;-]*/i;

/** "Jarvis, add milk." → "add milk." `sure`: the recording is known to begin with the name. */
export function stripWake(text: string, sure = false): string {
  let out = text.trim();
  if (sure && !WAKE.test(out)) out = out.replace(LIKE_IT, '');
  // Someone who isn't heard the first time says it twice.
  for (let i = 0; i < 3 && WAKE.test(out); i++) out = out.replace(WAKE, '');
  return out.trim();
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const YES =
  /^(?:(?:yes|yeah|yep|yup|ya|yah|haan|han|ha|ho|ok|okay|sure|correct|right|perfect|confirm|confirmed|great|good|absolutely|definitely|please|thanks|thank you|jarvis|do it|go ahead|add it|add them|add that|add those|add both|thats right|sounds good|looks good)(?:\s+|$))+$/;
const NO =
  /^(?:(?:no|nope|nah|nahi|nahin|nako|cancel|stop|never mind|nevermind|forget it|forget that|dont|do not|dont add it|dont do it|thanks|thank you|jarvis|please|it|that)(?:\s+|$))+$/;

/** A short yes or no to the cards. Null for anything more ("yes but make it six"), which goes back to the model. */
export function yesNo(text: string): 'yes' | 'no' | null {
  const t = plain(stripWake(text));
  if (!t) return null;
  // "Thanks" or "Jarvis" alone is neither.
  if (YES.test(t)) return /^(?:(?:thanks|thank you|jarvis|please)\s*)+$/.test(t) ? null : 'yes';
  if (NO.test(t)) return /^(?:(?:thanks|thank you|jarvis|please|it|that)\s*)+$/.test(t) ? null : 'no';
  return null;
}

/** "Undo", "undo that please", "take that back". */
export const isUndo = (text: string): boolean =>
  /^(?:please )?(?:undo|take (?:that|it) back|take back)(?: (?:that|it|this|the last one|please))*$/.test(plain(stripWake(text)));

/** What a remote key means while Jarvis is on screen; null = not for Jarvis. */
export function jarvisKey(key: string, { phase, replying }: JarvisState): 'yes' | 'back' | 'swallow' | null {
  const k = remoteKey(key);
  if (!k || phase === 'idle') return null;
  if (k === 'back') return 'back';
  if (phase === 'confirm') return k === 'ok' ? 'yes' : 'swallow';
  // Only information on screen: OK puts it away (never an undo, which is Back), and the arrows go on working.
  if ((phase === 'answer' && !replying) || phase === 'problem') return k === 'ok' ? 'back' : null;
  if (phase === 'done') return k === 'ok' ? 'swallow' : null;
  return 'swallow';
}
