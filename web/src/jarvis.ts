/**
 * Jarvis on the TV: a glass orb that wakes at the bottom of the screen, what was heard, and the cards to say yes to.
 * The server decides everything (server/src/voice/jarvis.ts) and sends each state over the live stream; this draws it.
 *
 * Pi-friendly: the orb grows with the voice by `transform` only, and its turning while thinking is a fixed number of
 * turns, so nothing animates forever even if the server goes away.
 */
import { eventEmoji } from '../../shared/emoji.js';
import { itemEmoji } from '../../shared/lists.js';
import type { DisplayConfig } from '../../shared/types.js';
import { type JarvisCard, jarvisKey, type JarvisState } from '../../shared/voice.js';
import { h } from './dom.js';
import { face } from './faces.js';

/** If the server goes away mid-sentence, the orb leaves by itself (longer than any phase lasts). */
const GIVE_UP_MS = 65_000;
/** What fits in reading size; the rest is counted ("+3 more"). */
const MAX_CARDS = 8;

export interface JarvisView {
  element: HTMLElement;
  show(state: JarvisState, people: DisplayConfig['people'] | null): void;
  level(level: number): void;
}

export function createJarvis(send: (action: 'yes' | 'back') => void): JarvisView {
  const core = h('div', { class: 'j-orb' }, h('div', { class: 'j-halo' }), h('div', { class: 'j-ball' }, h('div', { class: 'j-swirl' })));
  const text = h('div', { class: 'j-text' });
  const cards = h('div', { class: 'j-cards' });
  const keys = h('div', { class: 'j-keys' });
  const panel = h('div', { class: 'j-panel' }, core, h('div', { class: 'j-body' }, text, cards, keys));
  const element = h('div', { class: 'j-layer', 'aria-live': 'polite' }, panel);
  let state: JarvisState = { phase: 'idle' };
  let timer: number | undefined;
  let drawnCards = '';

  function level(value: number): void {
    if (state.phase !== 'listening' && !state.replying && !state.speaking) return;
    core.style.setProperty('--level', String(Math.min(1, Math.max(0, value))));
  }

  function show(next: JarvisState, people: DisplayConfig['people'] | null): void {
    clearTimeout(timer);
    state = next;
    const open = next.phase !== 'idle';
    element.classList.toggle('open', open);
    // Closing: the words stay as they are while the panel fades.
    if (!open) return;
    timer = window.setTimeout(() => show({ phase: 'idle' }, people), GIVE_UP_MS);
    element.dataset.phase = next.phase;
    element.classList.toggle('replying', !!next.replying);
    core.style.setProperty('--level', '0');

    const { heard, say } = lines(next);
    text.replaceChildren(
      ...[heard ? h('div', { class: 'j-heard' }, `“${heard}”`) : null, say ? h('div', { class: 'j-say' }, say) : null].filter(
        (n) => n !== null,
      ),
    );

    const list = next.cards ?? [];
    // Drawn again only when they change, so they don't pop in twice.
    const key = JSON.stringify(list);
    if (key !== drawnCards) {
      drawnCards = key;
      cards.replaceChildren(
        ...list.slice(0, MAX_CARDS).map((c, i) => card(c, i, people)),
        ...(list.length > MAX_CARDS ? [h('div', { class: 'j-more' }, `+${list.length - MAX_CARDS} more`)] : []),
      );
    }
    keys.replaceChildren(...hints(next));
  }

  // Before the display behind it gets the key (capture phase).
  window.addEventListener(
    'keydown',
    (e) => {
      const action = jarvisKey(e.key, state);
      if (!action) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (action !== 'swallow') send(action);
    },
    true,
  );
  return { element, show, level };
}

function lines({ phase, heard, say, replying }: JarvisState): { heard?: string; say?: string } {
  if (phase === 'listening') return { say: replying ? 'Go on…' : 'I’m listening…' };
  if (phase === 'thinking') return heard ? { heard } : { say: 'One moment…' };
  if (phase === 'doing') return { say: say ?? 'Adding…' };
  return { ...(heard ? { heard } : {}), ...(say ? { say } : {}) };
}

function card(c: JarvisCard, i: number, people: DisplayConfig['people'] | null): HTMLElement {
  const icon = c.kind === 'tick' ? '✓' : c.kind === 'event' ? (eventEmoji(c.title) ?? '📅') : (itemEmoji(c.title) ?? '•');
  return h(
    'div',
    { class: `j-card j-${c.kind}${c.failed ? ' failed' : ''}`, style: `--i:${i}` },
    h('span', { class: 'j-icon' }, icon),
    h(
      'span',
      { class: 'j-what' },
      h('span', { class: 'j-title' }, c.title),
      h('span', { class: 'j-detail' }, c.failed ? 'Not saved' : c.detail),
    ),
    c.person && c.person !== 'family' && people ? face(people, c.person, 'md') : null,
  );
}

function hints({ phase, replying, canUndo }: JarvisState): HTMLElement[] {
  const hint = (key: string, what: string) => h('span', { class: 'j-key' }, h('b', {}, key), what);
  if (phase === 'confirm') return [hint(replying ? 'Say “yes”' : 'OK', replying ? 'or press OK' : 'Yes'), hint('Back', 'No')];
  if (phase === 'done' && canUndo) return [hint('Back', 'Undo')];
  return [];
}
