/**
 * What Jarvis says out loud, from what he writes on the screen: times, dates and symbols as a person would read them,
 * in pieces the voice can start on before the rest is ready. Pure; the voice itself is server/src/voice/mouth*.ts.
 */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH = MONTHS.map((m) => `${m}|${m.slice(0, 3)}${m === 'September' ? '|Sept' : ''}`).join('|');
const whole = (names: string[], short: string) => names.find((n) => n.startsWith(short.slice(0, 3))) ?? short;

function ordinal(n: number): string {
  const teen = n % 100 > 10 && n % 100 < 14;
  return `${n}${(!teen && ['', 'st', 'nd', 'rd'][n % 10]) || 'th'}`;
}

function clock(hour: string, minute: string, half?: string): string {
  const h = Number(hour);
  const m = Number(minute);
  const spoken = m === 0 ? '' : m < 10 ? ` oh ${m}` : ` ${m}`;
  if (half) return `${h}${spoken} ${half[0]!.toUpperCase()} M`;
  if (spoken) return `${h}${spoken}`;
  return h > 12 ? `${h} hundred` : h === 0 ? 'midnight' : `${h} o'clock`;
}

/** The text as words. Empty when nothing in it can be said (only emoji, or another script). */
export function speakable(text: string): string {
  const out = text
    .normalize('NFC')
    .replace(/[‘’]/g, "'")
    .replace(/["“”()[\]*@#]/g, ' ')
    // Setting names (GROQ_API_KEY) as words.
    .replace(/\b[A-Z]+(?:_[A-Z]+)+\b/g, (s) => s.replaceAll('_', ' ').toLowerCase())
    .replace(/\bapi\b/gi, 'A P I')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\b(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\b\.?)?/gi, (_, h: string, m: string, half?: string) => clock(h, m, half))
    .replace(/\b(\d{1,2})\s*([ap])\.?m\b/gi, (_, h: string, half: string) => `${h} ${half.toUpperCase()} M`)
    // "January 1–3"
    .replace(
      new RegExp(`\\b(${MONTH})\\.? (\\d{1,2})\\s*[–-]\\s*(\\d{1,2})\\b(?!:)`, 'g'),
      (_, m: string, a: string, b: string) => `${m} ${a} to the ${ordinal(Number(b))}`,
    )
    .replace(new RegExp(`\\b(${MONTH})\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b(?!:)`, 'g'), (_, m: string, d: string) =>
      Number(d) >= 1 && Number(d) <= 31 ? `${whole(MONTHS, m)} the ${ordinal(Number(d))}` : `${whole(MONTHS, m)} ${d}`,
    )
    .replace(/\b(Sun|Mon|Tues?|Wed|Thu(?:rs)?|Fri|Sat)\b\.?(?=,| [A-Z\d]|$)/g, (s) => whole(DAYS, s))
    .replace(/\b(Mr|Mrs|Dr)\. /g, (_, s: string) => ({ Mr: 'Mister ', Mrs: 'Missis ', Dr: 'Doctor ' })[s]!)
    .replace(/(^|[\s(])[-−](?=\d+\s*°)/g, '$1minus ')
    .replace(/°(?:\s*[CF]\b)?/g, ' degrees ')
    .replace(/%/g, ' percent')
    .replace(/\s*&\s*/g, ' and ')
    .replace(/(\d|M)\s*[–-]\s*(?=\d)/g, '$1 to ')
    .replace(/\s+[–—-]\s+|[—·|]/g, ', ')
    .replace(/…/g, '.')
    // Anything left that the voice has no sounds for: emoji, other scripts, stray symbols.
    .replace(/[^\p{Script=Latin}\p{M}\d\s.,;:!?'+-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/ (?=[.,;:!?])/g, '')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/[,;:]+(?=[.!?])/g, '')
    .replace(/^[\s.,;:!?-]+/, '')
    .trim();
  return /[\p{L}\d]/u.test(out) ? out : '';
}

export interface Clause {
  words: string;
  /** How it ends, which is how the voice bends: , ; : . ! or ? */
  end: string;
}

/** A sentence longer than this is cut at its commas: waiting for all of it would take seconds. */
const LONG = 30;
/** The first words come soonest; after that there is time for longer pieces, which sound better. */
const FIRST = 12;
const SHORTEST = 28;

/** Pieces to say one after the other: sentences, and long ones cut at a comma. */
export function pieces(spoken: string): Clause[][] {
  const out: Clause[][] = [];
  let piece: Clause[] = [];
  let length = 0;
  const cut = () => {
    if (piece.length) out.push(piece);
    piece = [];
    length = 0;
  };
  // A stop inside a number (3.5) or a word (o.k) doesn't end anything.
  for (const sentence of spoken.split(/(?<=[.!?])\s+/)) {
    for (const part of sentence.split(/(?<=[,;:])\s+/)) {
      const m = /^(.*?)([.,;:!?]*)$/s.exec(part)!;
      const words = m[1]!.trim();
      if (!words) continue;
      if (sentence.length > LONG && length >= (out.length ? SHORTEST : FIRST)) cut();
      piece.push({ words, end: /[?]/.test(m[2]!) ? '?' : (m[2]![0] ?? '.') });
      length += words.length;
    }
    cut();
  }
  return out;
}
