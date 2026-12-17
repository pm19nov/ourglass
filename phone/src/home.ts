/** Home: a greeting, what's on the TV, today at a glance, the lists, and one-tap shortcuts. */
import type { Home } from '../../shared/phone.js';
import { ApiError, get, post } from './api.js';
import { eventWhen, weatherEmoji } from './format.js';
import type { App } from './main.js';
import { dot, h, icon, personName, tap, toast } from './ui.js';

const SCREEN_NAMES: Record<string, string> = {
  today: 'Today',
  week: 'This week',
  month: 'The month',
  ambient: 'Photos',
  none: 'Starting up',
};

export function renderHome(view: HTMLElement, app: App): void {
  const { me } = app;
  const greet = h('header', { class: 'hello' });
  const body = h('div', { class: 'home-body' }, h('div', { class: 'card skeleton' }), h('div', { class: 'card skeleton short' }));
  view.append(greet, body);

  const hello = (part: Home['partOfDay']) => {
    const word = { morning: 'Good morning', afternoon: 'Good afternoon', evening: 'Good evening', night: 'Hello, night owl' }[part];
    const emoji = { morning: '☀️', afternoon: '👋', evening: '🌆', night: '🌙' }[part];
    greet.replaceChildren(h('h1', {}, `${word}, ${personName(me.people, me.person)} `, h('span', { class: 'wave' }, emoji)));
  };
  hello(new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening');

  const load = async () => {
    try {
      const home = await get<Home>('/api/phone/home');
      hello(home.partOfDay);
      draw(home);
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'offline' && !body.querySelector('.tv-card')) {
        body.replaceChildren(
          h('div', { class: 'card soft' }, h('p', {}, '🌙 Can’t reach home right now. Things you add will be sent when it’s back.')),
        );
      }
    }
  };

  const draw = (home: Home) => {
    const showing = home.showing ? (SCREEN_NAMES[home.showing.view] ?? home.showing.view) : null;
    const quick = (label: string, emoji: string, run: () => Promise<unknown>) =>
      h(
        'button',
        {
          class: 'quick',
          type: 'button',
          onclick: async (e: Event) => {
            tap();
            const b = e.currentTarget as HTMLButtonElement;
            b.classList.add('pressed');
            try {
              await run();
            } catch (err) {
              toast(err instanceof Error ? err.message : 'That didn’t work', { kind: 'bad' });
            } finally {
              setTimeout(() => b.classList.remove('pressed'), 200);
            }
          },
        },
        h('span', { class: 'quick-emoji', 'aria-hidden': 'true' }, emoji),
        h('span', {}, label),
      );
    const view = (v: string, label: string) => async () => {
      await post('/api/phone/remote/view', { view: v });
      toast(`Showing ${label.toLowerCase()} on the TV`);
      setTimeout(load, 1200);
    };

    const tvCard = h(
      'section',
      { class: 'card tv-card' },
      h(
        'div',
        { class: 'tv-line' },
        h('span', { class: `live-dot${showing ? '' : ' off'}`, 'aria-hidden': 'true' }),
        h('span', {}, showing ? `On the TV: ${showing}` : 'The TV is resting'),
        home.weather
          ? h(
              'span',
              { class: 'weather-pill' },
              `${weatherEmoji(home.weather.code, home.weather.isDay)} ${Math.round(home.weather.temp)}°`,
              home.weather.high !== null
                ? h('small', {}, ` ${Math.round(home.weather.high)}° / ${Math.round(home.weather.low ?? 0)}°`)
                : null,
            )
          : null,
      ),
      h(
        'div',
        { class: 'quick-row' },
        me.features.tv
          ? quick('TV on', '📺', async () => {
              toast('Switching the TV on…', { kind: 'info' });
              await post('/api/phone/tv', { on: true }, { timeoutMs: 120_000 });
              toast('The TV is on');
            })
          : null,
        quick('Today', '🗓️', view('today', 'Today')),
        quick('Family', '👨‍👩‍👧', view('family', 'Family')),
        quick('Week', '📅', view('week', 'This week')),
        quick('Photos', '🖼️', view('ambient', 'Photos')),
      ),
    );

    const eventRow = (e: Home['today'][number]) =>
      h(
        'li',
        { class: `event p-${e.person}` },
        h('span', { class: 'event-when' }, eventWhen(e, me)),
        dot(e.person),
        h('span', { class: 'event-title' }, e.title),
        e.person !== 'family' ? h('span', { class: 'event-who' }, personName(me.people, e.person)) : null,
      );
    const today = h(
      'section',
      { class: 'card' },
      h('h2', { class: 'card-title' }, icon('calendar', 18), 'Today'),
      home.today.length
        ? h('ul', { class: 'events' }, ...home.today.map(eventRow))
        : h('p', { class: 'empty' }, 'Nothing else today. Enjoy it ✨'),
      home.tomorrow.length ? h('div', { class: 'subhead' }, 'Tomorrow') : null,
      home.tomorrow.length ? h('ul', { class: 'events dim' }, ...home.tomorrow.map(eventRow)) : null,
    );

    const lists =
      me.features.lists && home.lists.length
        ? h(
            'section',
            { class: 'card' },
            h('h2', { class: 'card-title' }, icon('list', 18), 'Lists'),
            h(
              'div',
              { class: 'list-tiles' },
              ...home.lists.map((l) =>
                h(
                  'button',
                  { class: 'list-tile', type: 'button', onclick: () => (tap(), app.go(`lists/${l.id}`)) },
                  h('span', { class: 'list-name' }, l.name),
                  h('span', { class: 'list-count' }, l.count === 0 ? 'All done 🎉' : l.count === 1 ? '1 thing' : `${l.count} things`),
                ),
              ),
            ),
          )
        : null;

    body.replaceChildren(tvCard, today, lists ?? '');
  };

  void load();
  const timer = setInterval(() => document.visibilityState === 'visible' && void load(), 15_000);
  app.onLeave(() => clearInterval(timer));
}
