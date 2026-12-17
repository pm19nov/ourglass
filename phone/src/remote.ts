/**
 * The remote: a big swipe pad (swipe to move, tap for OK) or buttons, Back, TV power, and straight-to-screen chips.
 * Each key goes to the TV in a moment (server → display stream).
 */
import type { RemoteKey } from '../../shared/phone.js';
import { post } from './api.js';
import type { App } from './main.js';
import { h, icon, tap, toast } from './ui.js';

const MODE_KEY = 'ourglass.remoteMode';

export function renderRemote(view: HTMLElement, app: App): void {
  let mode: 'pad' | 'buttons' = localStorage.getItem(MODE_KEY) === 'buttons' ? 'buttons' : 'pad';
  let warned = false;

  const press = async (key: RemoteKey, el?: HTMLElement) => {
    tap(key === 'ok' ? 14 : 8);
    if (el) {
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    }
    try {
      const r = await post<{ listening: boolean }>('/api/phone/remote/key', { key });
      if (!r.listening && !warned) {
        warned = true;
        toast('The TV screen isn’t listening right now. Is Ourglass showing?', { kind: 'info' });
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Couldn’t reach the TV', { kind: 'bad' });
    }
  };

  const surface = h('div', { class: 'remote-surface' });
  const modeBtn = h('button', { class: 'chip', type: 'button' });

  const drawPad = () => {
    const pad = h(
      'div',
      { class: 'touchpad', role: 'application', 'aria-label': 'Touch pad: swipe to move, tap for OK' },
      h('div', { class: 'touchpad-hint' }, 'Swipe to move · Tap for OK'),
      h('div', { class: 'touchpad-ripple' }),
    );
    let start: { x: number; y: number; t: number } | null = null;
    let repeat: number | undefined;
    pad.addEventListener('pointerdown', (e) => {
      start = { x: e.clientX, y: e.clientY, t: Date.now() };
      pad.setPointerCapture(e.pointerId);
    });
    pad.addEventListener('pointerup', (e) => {
      clearInterval(repeat);
      if (!start) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      const dist = Math.hypot(dx, dy);
      const rect = pad.getBoundingClientRect();
      const ripple = pad.querySelector<HTMLElement>('.touchpad-ripple')!;
      ripple.style.left = `${e.clientX - rect.left}px`;
      ripple.style.top = `${e.clientY - rect.top}px`;
      if (dist < 18 && Date.now() - start.t < 500) void press('ok', ripple);
      else if (dist >= 30) {
        const key: RemoteKey = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
        void press(key, ripple);
      }
      start = null;
    });
    pad.addEventListener('pointercancel', () => {
      clearInterval(repeat);
      start = null;
    });
    return pad;
  };

  const drawButtons = () => {
    const b = (key: RemoteKey, label: string, cls: string) =>
      h(
        'button',
        { class: `dbtn ${cls}`, type: 'button', 'aria-label': label, onclick: (e: Event) => press(key, e.currentTarget as HTMLElement) },
        key === 'ok' ? 'OK' : icon(key, 30),
      );
    return h(
      'div',
      { class: 'dpad' },
      b('up', 'Up', 'd-up'),
      b('left', 'Left', 'd-left'),
      b('ok', 'OK', 'd-ok'),
      b('right', 'Right', 'd-right'),
      b('down', 'Down', 'd-down'),
    );
  };

  const draw = () => {
    surface.replaceChildren(mode === 'pad' ? drawPad() : drawButtons());
    modeBtn.replaceChildren(icon(mode === 'pad' ? 'dpad' : 'pad', 18), mode === 'pad' ? 'Buttons' : 'Touch pad');
  };
  modeBtn.addEventListener('click', () => {
    tap();
    mode = mode === 'pad' ? 'buttons' : 'pad';
    localStorage.setItem(MODE_KEY, mode);
    draw();
  });

  const screen = (v: string, label: string, emoji: string) =>
    h(
      'button',
      {
        class: 'chip',
        type: 'button',
        onclick: async () => {
          tap();
          try {
            await post('/api/phone/remote/view', { view: v });
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Couldn’t reach the TV', { kind: 'bad' });
          }
        },
      },
      `${emoji} ${label}`,
    );

  const power = (on: boolean) =>
    h(
      'button',
      {
        class: `btn ${on ? 'primary' : 'ghost'}`,
        type: 'button',
        onclick: async (e: Event) => {
          tap(12);
          const b = e.currentTarget as HTMLButtonElement;
          b.disabled = true;
          toast(on ? 'Switching the TV on…' : 'Putting the TV to sleep…', { kind: 'info' });
          try {
            await post('/api/phone/tv', { on }, { timeoutMs: 120_000 });
            toast(on ? 'The TV is on 📺' : 'Good night, TV 🌙');
          } catch (err) {
            toast(err instanceof Error ? err.message : 'The TV didn’t answer', { kind: 'bad' });
          } finally {
            b.disabled = false;
          }
        },
      },
      icon('power', 18),
      on ? 'TV on' : 'TV off',
    );

  view.append(
    h('header', { class: 'page-head' }, h('h1', {}, 'Remote'), modeBtn),
    surface,
    h(
      'div',
      { class: 'remote-row' },
      h(
        'button',
        { class: 'btn ghost back-btn', type: 'button', onclick: (e: Event) => press('back', e.currentTarget as HTMLElement) },
        icon('back', 20),
        'Back',
      ),
      app.me.features.tv ? power(true) : null,
      app.me.features.tv ? power(false) : null,
    ),
    h('div', { class: 'subhead' }, 'Show on the TV'),
    h(
      'div',
      { class: 'chips' },
      screen('today', 'Today', '🗓️'),
      screen('family', 'Family', '👨‍👩‍👧'),
      screen('week', 'Week', '📅'),
      screen('month', 'Month', '🗓'),
      screen('ambient', 'Photos', '🖼️'),
    ),
  );
  draw();
}
