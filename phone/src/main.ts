/**
 * The Ourglass phone app: the phone is how the family talks to Ourglass, the TV only shows.
 * Five places: Home, Remote, ＋ (add anything), Photos, Family. See docs/plans/01-family-phone-app.md.
 */
import './styles.css';
import type { Me } from '../../shared/phone.js';
import { ApiError, flush, get, onOutbox, whenSignedOut } from './api.js';
import { openAdd } from './add.js';
import { renderFamily } from './family.js';
import { renderHome } from './home.js';
import { renderPair, renderUnpaired } from './pair.js';
import { renderPhotos } from './photos.js';
import { renderRemote } from './remote.js';
import { h, icon, tap, toast } from './ui.js';

export type Tab = 'home' | 'remote' | 'photos' | 'family';

export interface App {
  me: Me;
  go(tab: Tab | `lists/${string}`): void;
  /** Re-reads who this phone is (after a settings change, say). */
  refreshMe(): Promise<void>;
  /** Called by the current screen to stop its timers when leaving. */
  onLeave(fn: () => void): void;
}

const root = document.getElementById('app')!;

if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {});
}

whenSignedOut((kind) => (kind === 'signin' ? showSignIn() : renderUnpaired(root)));

// An invite link opened while the app is already open only changes the #fragment: start pairing all the same.
addEventListener('hashchange', () => {
  if (location.hash.startsWith('#pair=')) void boot();
});

async function boot(): Promise<void> {
  const pair = /^#pair=([A-Za-z0-9_-]{20,30})$/.exec(location.hash);
  if (pair) {
    // Out of the address bar and history: the code is single use, but no need to leave it lying around.
    history.replaceState(null, '', location.pathname);
    renderPair(root, pair[1]!, () => void boot());
    return;
  }
  let me: Me;
  try {
    me = await get<Me>('/api/phone/me');
  } catch (err) {
    if (err instanceof ApiError && err.kind === 'pair') return renderUnpaired(root);
    if (err instanceof ApiError && err.kind === 'signin') return showSignIn();
    return showOffline();
  }
  start(me);
}

function showSignIn(): void {
  root.replaceChildren(
    h(
      'main',
      { class: 'center-screen' },
      h('div', { class: 'big-emoji', 'aria-hidden': 'true' }, '🔑'),
      h('h1', {}, 'Sign in again'),
      h('p', { class: 'lead' }, 'For safety, home asks who you are every few weeks. It takes a moment.'),
      h(
        'button',
        {
          class: 'btn primary wide',
          type: 'button',
          onclick: () => {
            // A full page load goes through the sign-in page, then straight back here.
            location.href = '/app/';
          },
        },
        'Sign in',
      ),
    ),
  );
}

function showOffline(): void {
  root.replaceChildren(
    h(
      'main',
      { class: 'center-screen' },
      h('div', { class: 'big-emoji', 'aria-hidden': 'true' }, '🌙'),
      h('h1', {}, 'Can’t reach home'),
      h('p', { class: 'lead' }, 'Check your connection. Ourglass at home may also be restarting.'),
      h('button', { class: 'btn primary wide', type: 'button', onclick: () => void boot() }, 'Try again'),
    ),
  );
}

function start(me: Me): void {
  let leave: (() => void)[] = [];
  const view = h('main', { class: 'view' });
  const outboxBadge = h('div', { class: 'outbox', hidden: true });
  const tabs: { id: Tab; label: string; icon: string }[] = [
    { id: 'home', label: 'Home', icon: 'home' },
    { id: 'remote', label: 'Remote', icon: 'remote' },
    { id: 'photos', label: 'Photos', icon: 'photo' },
    { id: 'family', label: 'Family', icon: 'family' },
  ];
  const buttons = new Map<Tab, HTMLButtonElement>();
  const tabBtn = (t: (typeof tabs)[number]) => {
    const b = h(
      'button',
      { class: 'tab', type: 'button', 'aria-label': t.label, onclick: () => (tap(), app.go(t.id)) },
      icon(t.icon, 24),
      h('span', {}, t.label),
    );
    buttons.set(t.id, b);
    return b;
  };
  const plus = h(
    'button',
    { class: 'tab-plus', type: 'button', 'aria-label': 'Add something', onclick: () => (tap(12), openAdd(app)) },
    icon('plus', 30),
  );
  const nav = h('nav', { class: 'tabbar' }, tabBtn(tabs[0]!), tabBtn(tabs[1]!), plus, tabBtn(tabs[2]!), tabBtn(tabs[3]!));
  root.replaceChildren(view, outboxBadge, nav);

  // Guests only get the remote.
  if (me.role === 'guest') {
    nav.replaceChildren(h('div', { class: 'guest-note' }, 'Guest remote'));
  }

  const app: App = {
    me,
    go(target) {
      for (const fn of leave) fn();
      leave = [];
      const tab = target.startsWith('lists/') ? 'home' : (target as Tab);
      for (const [id, b] of buttons) b.classList.toggle('on', id === tab);
      const hash = `#${target}`;
      if (location.hash !== hash) history.replaceState(null, '', hash);
      view.replaceChildren();
      view.scrollTop = 0;
      if (me.role === 'guest' && target !== 'remote') return app.go('remote');
      if (target === 'home') renderHome(view, app);
      else if (target === 'remote') renderRemote(view, app);
      else if (target === 'photos') renderPhotos(view, app);
      else if (target === 'family') renderFamily(view, app);
      else if (target.startsWith('lists/')) void import('./lists.js').then((m) => m.renderList(view, app, target.slice(6)));
    },
    async refreshMe() {
      app.me = await get<Me>('/api/phone/me');
    },
    onLeave(fn) {
      leave.push(fn);
    },
  };

  onOutbox((n) => {
    outboxBadge.hidden = n === 0;
    outboxBadge.textContent = n === 1 ? '1 change waiting to reach home' : `${n} changes waiting to reach home`;
  });
  const tryFlush = () =>
    void flush().then((sent) => {
      if (sent > 0) toast(sent === 1 ? 'Sent the change you made offline' : `Sent ${sent} changes you made offline`);
    });
  window.addEventListener('online', tryFlush);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && tryFlush());
  setInterval(tryFlush, 30_000);
  tryFlush();

  const initial = location.hash.slice(1);
  app.go(initial === 'remote' || initial === 'photos' || initial === 'family' || initial.startsWith('lists/') ? (initial as Tab) : 'home');
}

void boot();
