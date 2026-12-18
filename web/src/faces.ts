/**
 * A person's face on the TV: their photo in a circle ringed with their colour, or their initial when no face is set.
 * Faces come from /api/config (set from a phone); the URL is versioned, so the browser caches each one for good.
 */
import { initialOf } from '../../shared/people.js';
import type { DisplayConfig, Person } from '../../shared/types.js';
import { h } from './dom.js';

export type FaceSize = 'xs' | 'sm' | 'md' | 'lg';

/** `faded`: the person added it but nobody has taken it yet. */
export function face(people: DisplayConfig['people'], person: Person, size: FaceSize, faded = false): HTMLElement {
  const p = people[person];
  const el = h('span', { class: `g-face face-${size} tone-${person}${faded ? ' faded' : ''}`, 'aria-hidden': 'true' });
  if (p.face) el.append(h('img', { src: p.face, alt: '', decoding: 'async' }));
  else el.append(initialOf(p.name, person));
  return el;
}
