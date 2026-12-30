/**
 * From words to the numbers the voice reads (Piper's phoneme ids): espeak-ng, compiled to WebAssembly in the npm
 * package `phonemizer`, writes the words in phonetic letters, and each letter has a fixed number.
 */
import type { Clause } from '../../../shared/speakable.js';

/** The accent the voice was trained with. */
export const ACCENT = 'en-gb-x-rp';
const [PAD, START, STOP] = [0, 1, 2];
/** Every symbol of the voice, in the order of its numbers, from 3 (`phoneme_id_map` in the voice's .onnx.json). */
const SYMBOLS =
  " !'(),-.:;?abcdefhijklmnopqrstuvwxyzæçðøħŋœǀǁǂǃɐɑɒɓɔɕɖɗɘəɚɛɜɞɟɠɡɢɣɤɥɦɧɨɪɫɬɭɮɯɰɱɲɳɴɵɶɸɹɺɻɽɾʀʁʂʃʄʈʉʊʋʌʍʎʏʐʑʒʔʕʘʙʛʜʝʟʡʢʲˈˌːˑ˞βθχᵻⱱ";
const IDS = new Map([...SYMBOLS].map((s, i) => [s, i + 3]));
IDS.set('\u0303', 141).set('\u0329', 144);
/** Two letters, one sound. */
const PAIRS = new Map([
  ['aɪ', 161],
  ['aʊ', 162],
  ['ɔɪ', 163],
  ['eɪ', 164],
  ['oʊ', 165],
]);

/**
 * The glide between "I" and "add", "three" and "of". The voice learnt it from a newer espeak-ng, which writes it; this
 * one leaves it out. (Not after "day" or "boy", inside "quiet", or before "and" and "or".)
 */
export const glide = (ipa: string): string =>
  ipa.replace(/((?<![eɔ])ɪ(?<!aɪ(?! ))|iː)(?! (?:ænd|ɔː)(?![^ .,;:!?]))(?=\s?[ˈˌ]?[aeiouæɐɑɒɔəɛɜɪʊʌ])/g, '$1ʲ');

/** Phonetic letters to ids, with the blank the voice expects after each. Unknown letters are left out. */
export function toIds(ipa: string): number[] {
  const letters = [...ipa.normalize('NFD')];
  const out = [START, PAD];
  for (let i = 0; i < letters.length; i++) {
    const pair = PAIRS.get(`${letters[i]}${letters[i + 1] ?? ''}`);
    const id = pair ?? IDS.get(letters[i]!);
    if (pair) i++;
    if (id !== undefined) out.push(id, PAD);
  }
  return [...out, STOP];
}

export type Phonemize = (text: string, accent: string) => Promise<string[]>;

export async function loadPhonemizer(): Promise<Phonemize> {
  return (await import('phonemizer')).phonemize;
}

export async function pieceToIds(piece: Clause[], phonemize: Phonemize): Promise<number[]> {
  const parts: string[] = [];
  for (const { words, end } of piece) {
    // "(hi)duːd(en-gb)": which language it took a word for, not something to say.
    const ipa = (await phonemize(words, ACCENT)).join(' ').replace(/\([^)]+\)/g, '');
    parts.push(ipa.trim() + end);
  }
  return toIds(glide(parts.join(' ')));
}
