/** Joining: the welcome after scanning the TV's code (or an invite), and the screen for a phone that isn't paired. */
import type { Me, Role } from '../../shared/phone.js';
import { PEOPLE, type Person } from '../../shared/types.js';
import { ApiError, post } from './api.js';
import { busy, chips, field, fill, h, icon, PERSON_EMOJI, personName, tap } from './ui.js';

export function renderUnpaired(root: HTMLElement): void {
  root.replaceChildren(
    h(
      'main',
      { class: 'center-screen' },
      h('div', { class: 'big-emoji', 'aria-hidden': 'true' }, '📺'),
      h('h1', {}, 'Let’s add this phone'),
      h(
        'p',
        { class: 'lead' },
        'On the TV, select the little stats pill, press OK, then OK on 📱 “Pair a phone”. Scan the code with your camera.',
      ),
      h('p', { class: 'lead dim' }, 'Or ask someone at home to send you an invite from their Ourglass app (Family → Phones).'),
    ),
  );
}

function deviceGuess(): string {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Android phone';
  return 'Phone';
}

export function renderPair(root: HTMLElement, code: string, done: () => void): void {
  const main = h('main', { class: 'center-screen pair' }, h('div', { class: 'spinner', 'aria-label': 'Loading' }));
  root.replaceChildren(main);
  void post<{ people: Record<Person, string>; role: Role; place: string }>('/api/phone/pair/peek', { code }).then(
    ({ people, role, place }) => welcome(main, code, people, role, place, done),
    (err) =>
      main.replaceChildren(
        h('div', { class: 'big-emoji', 'aria-hidden': 'true' }, '⏳'),
        h('h1', {}, 'That code has expired'),
        h(
          'p',
          { class: 'lead' },
          err instanceof ApiError && err.kind === 'offline'
            ? 'Can’t reach home. Check your connection and scan again.'
            : 'Show a new one on the TV and scan it again.',
        ),
      ),
  );
}

function welcome(main: HTMLElement, code: string, people: Record<Person, string>, role: Role, place: string, done: () => void): void {
  let person: Person | null = role === 'kid' ? 'kids' : null;
  const name = h('input', { type: 'text', maxlength: 40, value: deviceGuess(), autocomplete: 'off' }) as HTMLInputElement;
  const error = h('p', { class: 'error', role: 'alert' });
  const go = h('button', { class: 'btn primary wide', type: 'button', disabled: person === null }, 'Join') as HTMLButtonElement;
  const choices = PEOPLE.map((p) => ({ value: p, label: `${PERSON_EMOJI[p]} ${personName(people, p)}`, dot: p }));
  const roleNote: Record<Role, string> = {
    'grown-up': '',
    kid: 'You’re joining as a kid: the remote, lists and photos.',
    guest: 'You’re joining as a guest: the TV remote, for 2 hours.',
    shortcut: '',
  };
  go.addEventListener('click', async () => {
    if (!person) return;
    tap(12);
    busy(go, true, 'Joining…');
    error.textContent = '';
    try {
      const me = await post<Me>('/api/phone/pair', { code, name: name.value.trim() || deviceGuess(), person });
      celebrate(main, me, done);
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : 'Something went wrong.';
      busy(go, false, 'Join');
    }
  });
  main.replaceChildren(
    h('div', { class: 'big-emoji wave', 'aria-hidden': 'true' }, '👋'),
    h('h1', {}, place ? `Welcome to Ourglass in ${place}` : 'Welcome to Ourglass'),
    roleNote[role] ? h('p', { class: 'lead' }, roleNote[role]) : h('p', { class: 'lead' }, 'Two quick things and you’re in.'),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'field-label' }, 'Who are you?'),
      chips(choices, person ?? ('' as Person), (p) => {
        person = p;
        go.disabled = false;
      }),
      field('Name this phone', name),
    ),
    error,
    go,
  );
}

function celebrate(main: HTMLElement, me: Me, done: () => void): void {
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  const installed =
    matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  fill(
    main,
    h('div', { class: 'big-emoji pop', 'aria-hidden': 'true' }, '🎉'),
    h('h1', {}, `You’re in, ${personName(me.people, me.person)}!`),
    h('p', { class: 'lead' }, 'Look at the TV: it just said hello.'),
    installed
      ? null
      : h(
          'div',
          { class: 'card install' },
          h('div', { class: 'install-title' }, 'Keep Ourglass on your Home Screen'),
          ios
            ? h(
                'ol',
                { class: 'steps' },
                h('li', {}, 'Tap ', h('span', { class: 'inline-icon' }, icon('share', 18)), ' Share at the bottom of Safari'),
                h('li', {}, 'Scroll and tap ', h('b', {}, 'Add to Home Screen')),
                h('li', {}, 'Open Ourglass from its new icon'),
              )
            : h('p', { class: 'dim' }, 'Open your browser’s menu (⋮) and tap “Install app” or “Add to Home screen”.'),
        ),
    h('button', { class: 'btn primary wide', type: 'button', onclick: done }, installed ? 'Let’s go' : 'Maybe later'),
  );
}
