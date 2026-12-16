/**
 * Tiny UI toolkit: an element builder, icons, the toast (with Undo), bottom sheets and choice chips.
 * Text is only ever set as text (never HTML); the icons are fixed strings in this file.
 */
import type { Person } from '../../shared/types.js';

type Attrs = Record<string, string | number | boolean | null | undefined | ((e: Event) => void)>;
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/** Replaces an element's children, skipping empty ones (null, undefined, false). */
export function fill(el: Element, ...children: Child[]): void {
  el.replaceChildren(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
}

/** Appends children to an element, skipping empty ones. */
export function add(el: Element, ...children: Child[]): void {
  el.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
}

const PATHS: Record<string, string> = {
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/>',
  remote: '<rect x="7" y="2.5" width="10" height="19" rx="5"/><circle cx="12" cy="9" r="2.2"/><path d="M10 15h4M10 18h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  photo: '<rect x="3" y="4.5" width="18" height="15" rx="3.5"/><circle cx="9" cy="10" r="1.8"/><path d="m21 15-4.5-4.5L7 20"/>',
  family:
    '<circle cx="8.5" cy="8" r="3"/><circle cx="16.5" cy="9" r="2.4"/><path d="M3 19.5c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5M14 15c2.9-.5 5.6.9 6.5 4.5"/>',
  power: '<path d="M12 3v8"/><path d="M6.4 6.6a8 8 0 1 0 11.2 0"/>',
  back: '<path d="M10 6 4 12l6 6"/><path d="M4 12h11a5 5 0 0 1 0 10h-2"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="3.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  sparkle: '<path d="M12 3c.6 4.2 2.8 6.4 7 7-4.2.6-6.4 2.8-7 7-.6-4.2-2.8-6.4-7-7 4.2-.6 6.4-2.8 7-7z"/>',
  tv: '<rect x="2.5" y="5" width="19" height="12.5" rx="2.5"/><path d="M8 21h8"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 21h4"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  share: '<path d="M12 3v12M7.5 7.5 12 3l4.5 4.5"/><path d="M5 12v7.5h14V12"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff:
    '<path d="M3 3l18 18"/><path d="M10.6 5.6A10 10 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6.6 6.7C4 8.4 2.5 12 2.5 12s3.5 6.5 9.5 6.5a9.6 9.6 0 0 0 4.4-1"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  wand: '<path d="m4 20 11-11M14 4v3M12.5 5.5h3M19 9v2.5M17.8 10.2h2.4"/>',
  pad: '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="2"/>',
  dpad: '<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>',
};

export function icon(name: keyof typeof PATHS | string, size = 22): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = PATHS[name] ?? '';
  return svg;
}

export const PERSON_EMOJI: Record<Person, string> = { you: '🙂', partner: '😊', kids: '🧒', family: '🏡' };

/** A small coloured dot in the person's TV colour. */
export const dot = (p: Person) => h('span', { class: `dot p-${p}`, 'aria-hidden': 'true' });

/** A light tap feel where the phone supports it (Android); silent elsewhere. */
export function tap(ms = 8): void {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* not allowed */
  }
}

// ---------- Toast with Undo ----------

let toastEl: HTMLElement | null = null;
let toastTimer: number | undefined;

export function toast(text: string, opts: { undo?: () => void; kind?: 'ok' | 'bad' | 'info'; ms?: number } = {}): void {
  toastEl?.remove();
  clearTimeout(toastTimer);
  const el = h(
    'div',
    { class: `toast ${opts.kind ?? 'ok'}`, role: 'status', 'aria-live': 'polite' },
    h('span', { class: 'toast-text' }, text),
    opts.undo
      ? h(
          'button',
          {
            class: 'toast-undo',
            type: 'button',
            onclick: () => {
              tap();
              el.remove();
              opts.undo!();
            },
          },
          'Undo',
        )
      : null,
  );
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('shown'));
  toastEl = el;
  toastTimer = window.setTimeout(
    () => {
      el.classList.remove('shown');
      setTimeout(() => el.remove(), 300);
    },
    opts.ms ?? (opts.undo ? 6000 : 3200),
  );
}

// ---------- Bottom sheet ----------

export interface Sheet {
  el: HTMLElement;
  body: HTMLElement;
  close: () => void;
}

export function sheet(title: string, build: (body: HTMLElement, close: () => void) => void, opts: { onClose?: () => void } = {}): Sheet {
  const body = h('div', { class: 'sheet-body' });
  const panel = h(
    'div',
    { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'sheet-grip', 'aria-hidden': 'true' }),
    h(
      'div',
      { class: 'sheet-head' },
      h('h2', {}, title),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('close')),
    ),
    body,
  );
  const scrim: HTMLDivElement = h('div', { class: 'scrim', onclick: (e: Event) => e.target === scrim && close() }, panel);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    scrim.classList.remove('shown');
    setTimeout(() => scrim.remove(), 280);
    opts.onClose?.();
  };
  // Swipe the sheet down to close it.
  let startY: number | null = null;
  panel.addEventListener('touchstart', (e) => (startY = body.scrollTop <= 0 ? (e.touches[0]?.clientY ?? null) : null), { passive: true });
  panel.addEventListener(
    'touchmove',
    (e) => {
      if (startY === null) return;
      const dy = (e.touches[0]?.clientY ?? startY) - startY;
      panel.style.transform = dy > 0 ? `translateY(${dy}px)` : '';
    },
    { passive: true },
  );
  panel.addEventListener('touchend', (e) => {
    if (startY === null) return;
    const dy = (e.changedTouches[0]?.clientY ?? startY) - startY;
    panel.style.transform = '';
    startY = null;
    if (dy > 90) close();
  });
  build(body, close);
  document.body.append(scrim);
  requestAnimationFrame(() => scrim.classList.add('shown'));
  return { el: scrim, body, close };
}

/** A row of choices; one is on. */
export function chips<T extends string>(
  options: { value: T; label: string; dot?: Person }[],
  value: T,
  onPick: (v: T) => void,
): HTMLElement {
  const row = h('div', { class: 'chips', role: 'radiogroup' });
  const draw = (current: T) => {
    row.replaceChildren(
      ...options.map((o) =>
        h(
          'button',
          {
            type: 'button',
            class: `chip${o.value === current ? ' on' : ''}`,
            role: 'radio',
            'aria-checked': o.value === current ? 'true' : 'false',
            onclick: () => {
              tap();
              draw(o.value);
              onPick(o.value);
            },
          },
          o.dot ? dot(o.dot) : null,
          o.label,
        ),
      ),
    );
  };
  draw(value);
  return row;
}

/** A labelled field. */
export const field = (label: string, input: HTMLElement, hint?: string) =>
  h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, hint ? h('span', { class: 'field-hint' }, hint) : null);

/** A switch row. */
export function toggle(label: string, value: boolean, onChange: (v: boolean) => void, hint?: string): HTMLElement {
  const input = h('input', { type: 'checkbox', role: 'switch', class: 'switch' }) as HTMLInputElement;
  input.checked = value;
  input.addEventListener('change', () => {
    tap();
    onChange(input.checked);
  });
  return h(
    'label',
    { class: 'row toggle-row' },
    h('span', { class: 'row-text' }, h('span', {}, label), hint ? h('small', {}, hint) : null),
    input,
  );
}

/** "Riya" for a person colour, with sensible fallbacks. */
export const personName = (people: Record<Person, string>, p: Person) =>
  people[p] || { you: 'You', partner: 'Partner', kids: 'Kids', family: 'Everyone' }[p];

export function busy(button: HTMLButtonElement, on: boolean, label?: string): void {
  button.disabled = on;
  button.classList.toggle('busy', on);
  if (label !== undefined) button.textContent = label;
}
