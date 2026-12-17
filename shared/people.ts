/**
 * Who something is for, or by: matching the household's people to names written by humans (Todoist users, titles).
 *
 * Pure and shared: the server uses it on Todoist items, the display on calendar events (the Family screen).
 * Matching is on whole first names, case and accents ignored, so "Priya Shah" is Priya and "Maya's checkup" is
 * about Maya, but "Mayank" is nobody.
 */
import type { Person, TodoItem } from './types.js';

/** The people a name can be: everyone but the household as a whole. */
export const NAMED_PEOPLE = ['you', 'partner', 'kids'] as const satisfies readonly Person[];
export type NamedPerson = (typeof NAMED_PEOPLE)[number];

/** Display names by person, as in DisplayConfig (`people[p].name`) or the server's config.names. */
export type Names = Record<Person, string>;

/** Placeholder names that mean "not set up yet": never matched against real names. */
const PLACEHOLDERS = new Set(['you', 'partner', 'thekids', 'kids', 'family', 'everyone']);

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** The words of a name, folded: "Riya & Kabir" → ["riya", "kabir"]. */
const words = (s: string) => fold(s).match(/\p{L}[\p{L}\p{N}]*/gu) ?? [];

/**
 * The first names a person goes by. A kids' name like "Riya & Kabir" or "Riya, Kabir" gives both; a grown-up's
 * "Sam M" gives only "sam". Placeholders ("You", "Partner") give none.
 */
export function firstNames(name: string, person: Person): string[] {
  if (PLACEHOLDERS.has(fold(name).replace(/[^\p{L}]/gu, ''))) return [];
  const all = words(name).filter((w) => w.length >= 2 && w !== 'and');
  if (person === 'kids') return all;
  return all.slice(0, 1);
}

/** The person whose first name is this name's first word ("Priya Shah" → the person named Priya). */
export function personByName(name: string, names: Names): NamedPerson | null {
  const first = words(name)[0];
  if (!first) return null;
  return NAMED_PEOPLE.find((p) => firstNames(names[p], p).includes(first)) ?? null;
}

/**
 * A title that starts with a person's name and a colon: "Priya: renew passport" → Priya, "renew passport".
 * Null when it doesn't (or the name isn't one of ours).
 */
export function prefixPerson(title: string, names: Names): { person: NamedPerson; rest: string } | null {
  const m = /^\s*([\p{L}][\p{L}\p{M}'’ .-]{0,40}?)\s*:\s*(\S.*)$/u.exec(title);
  if (!m) return null;
  const person = personByName(m[1]!, names);
  // "Sam M: …" is fine; "Call the bank about Sam: …" is not a prefix (too many words before the colon).
  if (!person || words(m[1]!).length > 2) return null;
  // "Priya: open the app" reads as "Open the app" once her face says whose it is.
  const rest = m[2]!.trim();
  return { person, rest: rest.charAt(0).toLocaleUpperCase() + rest.slice(1) };
}

/** True when the title names one of the kids as a whole word, possessives included ("Maya's", "Maya’s"). */
export function mentionsKids(title: string, names: Names): boolean {
  const kids = firstNames(names.kids, 'kids');
  if (!kids.length) return false;
  const titleWords = new Set(words(title.replace(/['’]s\b/giu, '')));
  return kids.some((k) => titleWords.has(k));
}

/**
 * Whose a titled thing is, when nothing else says so: a "Name:" prefix first, then a kid named in it.
 * Grown-ups named mid-title don't count ("Dinner with Priya's parents" isn't Priya's).
 */
export function personInTitle(title: string, names: Names): NamedPerson | null {
  return prefixPerson(title, names)?.person ?? (mentionsKids(title, names) ? 'kids' : null);
}

/** The phone app's note on an item it added: "Added by Priya with Ourglass" → "Priya". */
export function ourglassAuthor(description: string | null | undefined): string | null {
  const m = /^Added by (.{1,60}?) with Ourglass\b/m.exec(description ?? '');
  return m ? m[1]!.trim() : null;
}

/** The initial shown when a person has no face yet: "Priya" → "M"; a placeholder name falls back to an emoji. */
export function initialOf(name: string, person: Person): string {
  const w = firstNames(name, person)[0];
  if (!w) return person === 'kids' ? '🧒' : person === 'family' ? '🏡' : '🙂';
  const original = name.trim().match(/\p{L}/u)?.[0];
  return (original ?? w[0]!).toUpperCase();
}

/** Whose face a list row shows: its owner, else the kids when it's about them. */
export const itemFace = (item: Pick<TodoItem, 'for' | 'kids'>): Person | null => item.for ?? (item.kids ? 'kids' : null);
