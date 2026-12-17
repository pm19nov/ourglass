/**
 * Family: the people, the home, the screens, the TV, accounts, paired phones, notifications and Siri shortcuts.
 * No Save buttons: each change applies at once (on the TV within a second) with Undo. Changes to accounts or the
 * TV schedule restart Ourglass for a few seconds; the app waits with it.
 */
import { can, type DeviceInfo, type Invite, type Place, type SettingsResult } from '../../shared/phone.js';
import { PEOPLE, type Person } from '../../shared/types.js';
import { DEFAULT_ROTATION } from '../../shared/views.js';
import type { Me } from '../../shared/phone.js';
import { api, ApiError, get, post } from './api.js';
import type { App } from './main.js';
import { shrink } from './photos.js';
import { busy, chips, dot, field, fill, h, icon, PERSON_EMOJI, personName, sheet, tap, toast, toggle } from './ui.js';

interface Settings {
  values: Record<string, string>;
  secretsSet: string[];
  feeds: string[];
}

const NAME_KEYS: Record<Person, string> = { you: 'NAME_YOU', partner: 'NAME_PARTNER', kids: 'NAME_KIDS', family: 'NAME_FAMILY' };
const VIEW_LABELS: Record<string, string> = { today: 'Today', family: 'Family', week: 'Week', month: 'Month', ambient: 'Photos' };

export function renderFamily(view: HTMLElement, app: App): void {
  const { me } = app;
  const body = h('div', { class: 'family' });
  view.append(h('header', { class: 'page-head' }, h('h1', {}, 'Family')), body);

  if (!can(me.role, 'settings')) {
    body.append(youCard(app), notificationsCard(app), leaveCard(app));
    return;
  }

  body.append(h('div', { class: 'card skeleton' }));
  const load = async () => {
    try {
      const s = await get<Settings>('/api/phone/settings');
      draw(s);
    } catch (err) {
      body.replaceChildren(h('p', { class: 'empty' }, err instanceof Error ? err.message : 'Couldn’t load the settings'));
    }
  };

  /** Saves, then Undo for live changes, or waits through the restart. */
  const save = async (changes: Record<string, string | null>, what: string): Promise<boolean> => {
    try {
      const r = await api<SettingsResult>('PATCH', '/api/phone/settings', { changes });
      if (r.applied === 'live') {
        tap();
        toast(`${what} ✓`, {
          undo: Object.keys(r.previous).length
            ? async () => {
                await api('PATCH', '/api/phone/settings', { changes: r.previous }).catch(() => {});
                await app.refreshMe().catch(() => {});
                void load();
              }
            : undefined,
        });
        await app.refreshMe().catch(() => {});
      } else {
        await waitForRestart(what);
        void load();
      }
      return true;
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'That didn’t save', { kind: 'bad', ms: 6000 });
      return false;
    }
  };

  const draw = (s: Settings) => {
    const v = (k: string, fallback = '') => s.values[k] ?? fallback;
    body.replaceChildren(
      peopleCard(app, s, save),
      homeCard(v, save),
      screensCard(v, save),
      tvCard(v, save),
      accountsCard(s, save),
      phonesCard(app),
      notificationsCard(app),
      shortcutsCard(app),
      advancedCard(v, save),
      youCard(app),
      leaveCard(app),
    );
  };
  void load();
}

type Save = (changes: Record<string, string | null>, what: string) => Promise<boolean>;

/** Ourglass restarts to apply some settings: show a calm wait, then carry on. */
async function waitForRestart(what: string): Promise<void> {
  const note = h(
    'div',
    { class: 'restart-veil' },
    h('div', { class: 'spinner' }),
    h('p', {}, 'Ourglass is getting things ready…'),
    h('small', {}, what),
  );
  document.body.append(note);
  const started = Date.now();
  await new Promise((r) => setTimeout(r, 2500));
  while (Date.now() - started < 90_000) {
    try {
      await get('/api/phone/me');
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  note.remove();
  toast(`${what} ✓`);
}

function section(title: string, emoji: string, ...children: (Node | null | false)[]): HTMLElement {
  return h('section', { class: 'card' }, h('h2', { class: 'card-title' }, h('span', { 'aria-hidden': 'true' }, emoji), title), ...children);
}

/** A text field that saves when you leave it (or press Done). */
function liveText(label: string, value: string, onSave: (v: string) => void, attrs: Record<string, string | number> = {}): HTMLElement {
  const input = h('input', { type: 'text', value, maxlength: 40, autocomplete: 'off', enterkeyhint: 'done', ...attrs }) as HTMLInputElement;
  let last = value;
  const commit = () => {
    const next = input.value.trim();
    if (next === last) return;
    last = next;
    onSave(next);
  };
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
  return field(label, input);
}

function peopleCard(app: App, s: Settings, save: Save): HTMLElement {
  return section(
    'The people',
    '👨‍👩‍👧',
    h('p', { class: 'dim small' }, 'Each person has a colour on the TV. Tap a circle to give them a face: it shows beside what’s theirs.'),
    ...PEOPLE.map((p) =>
      h(
        'div',
        { class: 'person-row' },
        p === 'family' ? h('span', { class: `person-badge p-${p}`, 'aria-hidden': 'true' }, PERSON_EMOJI[p]) : faceButton(app, p),
        liveText(
          { you: 'You', partner: 'Partner', kids: 'The kids', family: 'Everyone' }[p],
          s.values[NAME_KEYS[p]] ?? personName(app.me.people, p),
          (v) => void save({ [NAME_KEYS[p]]: v || null }, 'Name saved'),
          { maxlength: 30 },
        ),
      ),
    ),
  );
}

/** A person's face: tap to choose a photo (cropped around the face on the Pi), or to change or remove it. */
function faceButton(app: App, p: Person): HTMLElement {
  const button = h('button', { type: 'button', class: `person-badge face-btn p-${p}` }) as HTMLButtonElement;
  const draw = () => {
    const url = app.me.faces?.[p];
    const name = personName(app.me.people, p);
    button.setAttribute('aria-label', url ? `Change ${name}’s face` : `Add a face for ${name}`);
    fill(button, url ? h('img', { src: url, alt: '' }) : PERSON_EMOJI[p]);
  };
  const done = (me: Me, text: string) => {
    app.me = me;
    draw();
    toast(text);
  };
  const choose = () => {
    const input = h('input', { type: 'file', accept: 'image/*', hidden: true }) as HTMLInputElement;
    document.body.append(input);
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return;
      busy(button, true);
      try {
        const blob = await shrink(file).catch(() => file);
        done(await api<Me>('POST', `/api/phone/faces/${p}`, blob, { timeoutMs: 60_000 }), 'Face saved: it’s on the TV');
      } catch (err) {
        toast(err instanceof ApiError ? err.message : 'That photo couldn’t be sent', { kind: 'bad' });
      } finally {
        busy(button, false);
        draw();
      }
    });
    input.click();
  };
  button.addEventListener('click', () => {
    tap();
    if (!app.me.faces?.[p]) return choose();
    sheet(`${personName(app.me.people, p)}’s face`, (body, close) => {
      body.append(
        h('button', { type: 'button', class: 'btn primary wide', onclick: () => (close(), choose()) }, 'Choose another photo'),
        h(
          'button',
          {
            type: 'button',
            class: 'btn danger-ghost wide',
            onclick: async () => {
              close();
              done(await api<Me>('DELETE', `/api/phone/faces/${p}`), 'Face removed');
            },
          },
          'Remove the face',
        ),
      );
    });
  });
  draw();
  return button;
}

function homeCard(v: (k: string, f?: string) => string, save: Save): HTMLElement {
  const q = h('input', {
    type: 'search',
    placeholder: 'Search your city or town',
    autocomplete: 'off',
    enterkeyhint: 'search',
  }) as HTMLInputElement;
  const results = h('div', { class: 'places' });
  const place = h(
    'div',
    { class: 'place-now' },
    v('LATITUDE') ? `📍 ${[v('LOCATION_NAME') || 'Location set', v('TIMEZONE')].filter(Boolean).join(' · ')}` : '📍 Not set yet',
  );
  let timer: number | undefined;
  q.addEventListener('input', () => {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      if (q.value.trim().length < 2) return results.replaceChildren();
      try {
        const found = await get<Place[]>(`/api/phone/places?q=${encodeURIComponent(q.value.trim())}`);
        results.replaceChildren(
          ...(found.length
            ? found.map((p) =>
                h(
                  'button',
                  {
                    class: 'place',
                    type: 'button',
                    onclick: async () => {
                      tap();
                      results.replaceChildren();
                      q.value = '';
                      const ok = await save(
                        {
                          LATITUDE: String(p.latitude),
                          LONGITUDE: String(p.longitude),
                          LOCATION_NAME: p.name,
                          ...(p.timezone ? { TIMEZONE: p.timezone } : {}),
                        },
                        `Home is ${p.name}`,
                      );
                      if (ok) place.textContent = `📍 ${p.name} · ${p.timezone ?? ''}`;
                    },
                  },
                  [p.name, p.admin1, p.country].filter(Boolean).join(', '),
                ),
              )
            : [h('p', { class: 'dim small' }, 'No places found. Try another spelling.')]),
        );
      } catch {
        results.replaceChildren(h('p', { class: 'dim small' }, 'Couldn’t search right now.'));
      }
    }, 350);
  });
  const unit = (v('TEMPERATURE_UNIT', 'F').toLowerCase().startsWith('c') ? 'celsius' : 'fahrenheit') as 'celsius' | 'fahrenheit';
  const clock = (v('CLOCK_FORMAT', '12h').startsWith('24') ? '24h' : '12h') as '12h' | '24h';
  const week = (v('WEEK_START', 'sunday').toLowerCase().startsWith('mon') ? 'monday' : 'sunday') as 'sunday' | 'monday';
  return section(
    'Home',
    '🏡',
    place,
    field('Move home', q),
    results,
    liveText('Place name on the TV', v('LOCATION_NAME'), (x) => void save({ LOCATION_NAME: x || null }, 'Place name saved')),
    field(
      'Temperature',
      chips(
        [
          { value: 'fahrenheit', label: '°F' },
          { value: 'celsius', label: '°C' },
        ],
        unit,
        (x) => void save({ TEMPERATURE_UNIT: x }, 'Temperature unit changed'),
      ),
    ),
    field(
      'Clock',
      chips(
        [
          { value: '12h', label: '12-hour' },
          { value: '24h', label: '24-hour' },
        ],
        clock,
        (x) => void save({ CLOCK_FORMAT: x }, 'Clock changed'),
      ),
    ),
    field(
      'Weeks start on',
      chips(
        [
          { value: 'sunday', label: 'Sunday' },
          { value: 'monday', label: 'Monday' },
        ],
        week,
        (x) => void save({ WEEK_START: x }, 'Week start changed'),
      ),
    ),
  );
}

/** "today:3, family:1, week:1, month:1, ambient:1" ⇄ minutes per screen (0 = not shown). */
export function parseRotation(text: string): Record<string, number> {
  const out: Record<string, number> = { today: 0, family: 0, week: 0, month: 0, ambient: 0 };
  for (const part of text.split(',')) {
    const [name, minutes] = part.split(':').map((x) => x.trim());
    if (name && name in out) out[name] = Math.max(0, Math.min(60, Number(minutes) || 0));
  }
  return out;
}
export const formatRotation = (r: Record<string, number>) =>
  Object.entries(r)
    .filter(([, m]) => m > 0)
    .map(([v, m]) => `${v}:${m}`)
    .join(', ');

function screensCard(v: (k: string, f?: string) => string, save: Save): HTMLElement {
  const rotation = parseRotation(v('VIEW_ROTATION', DEFAULT_ROTATION));
  const rows = Object.keys(rotation).map((name) => {
    const value = h('span', { class: 'stepper-value' });
    const show = () => (value.textContent = rotation[name] ? `${rotation[name]} min` : 'Off');
    show();
    const step = (d: number) => async () => {
      const next = Math.max(0, Math.min(30, (rotation[name] ?? 0) + d));
      const trial = { ...rotation, [name]: next };
      if (Object.values(trial).every((m) => m === 0)) return toast('Keep at least one screen on', { kind: 'info' });
      tap();
      rotation[name] = next;
      show();
      await save({ VIEW_ROTATION: formatRotation(rotation) }, 'Screens updated');
    };
    return h(
      'div',
      { class: 'stepper-row' },
      h('span', {}, VIEW_LABELS[name] ?? name),
      h(
        'div',
        { class: 'stepper' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Less ${VIEW_LABELS[name]}`, onclick: step(-1) }, '−'),
        value,
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `More ${VIEW_LABELS[name]}`, onclick: step(1) }, '+'),
      ),
    );
  });
  const interval = v('PHOTO_INTERVAL_SECONDS', '30');
  return section(
    'Screens',
    '🖥️',
    h('p', { class: 'dim small' }, 'The TV moves through these, each for its minutes.'),
    ...rows,
    field(
      'New photo every',
      chips(
        [
          { value: '15', label: '15 s' },
          { value: '30', label: '30 s' },
          { value: '60', label: '1 min' },
          { value: '300', label: '5 min' },
        ],
        ['15', '30', '60', '300'].includes(interval) ? interval : '30',
        (x) => void save({ PHOTO_INTERVAL_SECONDS: x }, 'Photo timing changed'),
      ),
    ),
  );
}

function tvCard(v: (k: string, f?: string) => string, save: Save): HTMLElement {
  const on = h('input', { type: 'time', value: v('TV_ON_AT', '06:30') }) as HTMLInputElement;
  const off = h('input', { type: 'time', value: v('TV_OFF_AT', '22:30') }) as HTMLInputElement;
  const commit = (key: string, input: HTMLInputElement, label: string) =>
    input.addEventListener('change', () => void save({ [key]: input.value || null }, label));
  commit('TV_ON_AT', on, 'Morning time saved');
  commit('TV_OFF_AT', off, 'Night time saved');
  return section(
    'TV',
    '📺',
    toggle(
      'Switch the TV on and off by itself',
      v('TV_CONTROL', 'on') !== 'off',
      (x) => void save({ TV_CONTROL: x ? 'on' : 'off' }, x ? 'TV timing on' : 'TV timing off'),
      'Needs “CEC” on in the TV’s settings',
    ),
    h('div', { class: 'two' }, field('Wake at', on), field('Sleep at', off)),
  );
}

function accountsCard(s: Settings, save: Save): HTMLElement {
  const set = (k: string) => s.secretsSet.includes(k);
  const status = (ok: boolean) => h('span', { class: `status ${ok ? 'ok' : ''}` }, ok ? 'Connected' : 'Not connected');
  const row = (emoji: string, title: string, ok: boolean, open: () => void) =>
    h(
      'button',
      { class: 'row link-row', type: 'button', onclick: () => (tap(), open()) },
      h('span', { class: 'row-emoji', 'aria-hidden': 'true' }, emoji),
      h('span', { class: 'row-text' }, title),
      status(ok),
      icon('chevron', 18),
    );

  const secretSheet = (
    title: string,
    intro: (Node | string)[],
    fields: { key: string; label: string; placeholder: string; type?: string; secret?: boolean; value?: string }[],
    what: string,
  ) =>
    sheet(title, (body, close) => {
      const inputs = fields.map((f) => {
        const input = h('input', {
          type: f.type ?? 'text',
          placeholder: f.secret && set(f.key) ? 'Saved. Leave empty to keep it.' : f.placeholder,
          autocomplete: 'off',
          autocapitalize: 'off',
          spellcheck: 'false',
          value: f.value ?? '',
        }) as HTMLInputElement;
        return { f, input };
      });
      const go = h('button', { class: 'btn primary wide', type: 'button' }, 'Connect') as HTMLButtonElement;
      go.addEventListener('click', async () => {
        const changes: Record<string, string> = {};
        for (const { f, input } of inputs) if (input.value.trim() || !f.secret) changes[f.key] = input.value.trim();
        busy(go, true, 'Connecting…');
        if (await save(changes, what)) close();
        else busy(go, false, 'Connect');
      });
      body.append(h('div', { class: 'help' }, ...intro), ...inputs.map(({ f, input }) => field(f.label, input)), go);
    });

  const icloud = (who: 'YOU' | 'PARTNER', label: string) => () =>
    secretSheet(
      `${label} iCloud calendars`,
      [
        h('p', {}, 'Ourglass uses an app-specific password: it can only reach calendars, and you can revoke it any time.'),
        h(
          'ol',
          { class: 'steps' },
          h('li', {}, 'Open ', h('b', {}, 'account.apple.com'), ' and sign in'),
          h('li', {}, 'Sign-In and Security → ', h('b', {}, 'App-Specific Passwords')),
          h('li', {}, 'Make one called “Ourglass” and paste it below'),
        ),
      ],
      [
        {
          key: `ICLOUD_${who}_USER`,
          label: 'Apple ID email',
          placeholder: 'name@icloud.com',
          type: 'email',
          value: s.values[`ICLOUD_${who}_USER`] ?? '',
        },
        { key: `ICLOUD_${who}_APP_PASSWORD`, label: 'App-specific password', placeholder: 'xxxx-xxxx-xxxx-xxxx', secret: true },
      ],
      'Calendars connected',
    );

  const feeds = s.feeds.map((k) => {
    const name = k.slice('CALENDAR_FEED_'.length).toLowerCase().replace(/_/g, ' ');
    return h(
      'div',
      { class: 'row' },
      h('span', { class: 'row-emoji', 'aria-hidden': 'true' }, '🔗'),
      h('span', { class: 'row-text' }, name.charAt(0).toUpperCase() + name.slice(1)),
      h(
        'button',
        {
          class: 'btn ghost small',
          type: 'button',
          onclick: () =>
            void save({ [k]: null, [k.replace('_FEED_', '_SKIP_')]: null, [k.replace('_FEED_', '_KEEP_')]: null }, 'Calendar link removed'),
        },
        'Remove',
      ),
    );
  });

  const addFeed = () =>
    sheet('Add a calendar link', (body, close) => {
      const name = h('input', { type: 'text', placeholder: 'e.g. School', maxlength: 40 }) as HTMLInputElement;
      const url = h('input', { type: 'url', placeholder: 'https://… or webcal://…', autocapitalize: 'off' }) as HTMLInputElement;
      let who: Person | 'meals' = 'family';
      const go = h('button', { class: 'btn primary wide', type: 'button' }, 'Add link') as HTMLButtonElement;
      go.addEventListener('click', async () => {
        const key = `CALENDAR_FEED_${name.value
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, '_')
          .replace(/^_|_$/g, '')}`;
        if (key === 'CALENDAR_FEED_') return name.focus();
        if (!url.value.trim()) return url.focus();
        busy(go, true, 'Adding…');
        if (await save({ [key]: `${who}|${url.value.trim()}` }, 'Calendar link added')) close();
        else busy(go, false, 'Add link');
      });
      body.append(
        h(
          'div',
          { class: 'help' },
          h(
            'p',
            {},
            'Google Calendar: Settings → your calendar → Integrate calendar → “Secret address in iCal format”. Schools and clubs often have one too.',
          ),
        ),
        field('Name', name),
        field('Link', url),
        field(
          'Whose is it?',
          chips(
            [
              ...PEOPLE.map((p) => ({
                value: p as Person | 'meals',
                label: { you: 'You', partner: 'Partner', kids: 'Kids', family: 'Everyone' }[p],
                dot: p,
              })),
              { value: 'meals' as const, label: '🍲 Meal plan' },
            ],
            who,
            (x) => (who = x),
          ),
        ),
        go,
      );
    });

  return section(
    'Accounts',
    '🔐',
    row('', 'Your iCloud calendars', set('ICLOUD_YOU_APP_PASSWORD'), icloud('YOU', 'Your')),
    row('', 'Partner’s iCloud calendars', set('ICLOUD_PARTNER_APP_PASSWORD'), icloud('PARTNER', 'Partner’s')),
    row('🖼️', 'iCloud shared album', set('PHOTOS_ALBUM_URL'), () =>
      secretSheet(
        'Shared album',
        [h('p', {}, 'In Photos, open the shared album → the people icon → turn on Public Website → Share Link. Paste it here.')],
        [{ key: 'PHOTOS_ALBUM_URL', label: 'Album link', placeholder: 'https://www.icloud.com/sharedalbum/#…', type: 'url', secret: true }],
        'Album connected',
      ),
    ),
    row('✅', 'Todoist lists', set('TODOIST_API_TOKEN'), () =>
      secretSheet(
        'Todoist lists',
        [h('p', {}, 'Todoist → Settings → Integrations → Developer → copy the API token. Shared projects become the lists on the TV.')],
        [
          { key: 'TODOIST_API_TOKEN', label: 'API token', placeholder: 'Paste the token', secret: true },
          { key: 'TODOIST_LISTS', label: 'Which lists (optional)', placeholder: 'Home, Home/Grocery', value: s.values.TODOIST_LISTS ?? '' },
        ],
        'Lists connected',
      ),
    ),
    h('div', { class: 'subhead' }, 'Calendar links'),
    ...feeds,
    h('button', { class: 'btn ghost wide', type: 'button', onclick: () => (tap(), addFeed()) }, icon('plus', 18), 'Add a calendar link'),
  );
}

function phonesCard(app: App): HTMLElement {
  const list = h('div', {}, h('div', { class: 'spinner small' }));
  const roleLabel = { 'grown-up': 'Grown-up', kid: 'Kid', guest: 'Guest', shortcut: 'Siri shortcut' } as const;
  const load = async () => {
    try {
      const devices = await get<DeviceInfo[]>('/api/phone/devices');
      list.replaceChildren(
        ...devices.map((d) =>
          h(
            'div',
            { class: 'row' },
            dot(d.person),
            h(
              'span',
              { class: 'row-text' },
              h('span', {}, d.name, d.isYou ? h('em', { class: 'you-tag' }, ' this phone') : null),
              h(
                'small',
                {},
                `${roleLabel[d.role]} · ${personName(app.me.people, d.person)}${d.expiresAt ? ' · until ' + new Date(d.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}`,
              ),
            ),
            d.isYou
              ? null
              : h(
                  'button',
                  {
                    class: 'btn ghost small',
                    type: 'button',
                    onclick: async () => {
                      if (!confirm(`Remove “${d.name}”? It will need a new invite to come back.`)) return;
                      await api('DELETE', `/api/phone/devices/${encodeURIComponent(d.id)}`).catch(() => {});
                      void load();
                    },
                  },
                  'Remove',
                ),
          ),
        ),
      );
    } catch {
      list.replaceChildren(h('p', { class: 'dim small' }, 'Couldn’t load the phones.'));
    }
  };
  void load();

  const invite = (role: 'grown-up' | 'kid' | 'guest') => async () => {
    tap();
    try {
      const inv = await post<Invite>('/api/phone/invites', { role });
      sheet(
        role === 'guest' ? 'Guest remote' : `Add a ${role === 'kid' ? 'kid’s' : ''} phone`.replace('a  ', 'a '),
        (body) => {
          body.append(
            h('p', { class: 'center dim' }, 'Scan this with the other phone’s camera, or send the link.'),
            h('img', { class: 'qr', src: inv.qr, alt: 'Invite QR code' }),
            h(
              'p',
              { class: 'center dim small' },
              role === 'guest' ? 'Works for 2 hours: the remote only.' : 'This invite works once, for 24 hours.',
            ),
            'share' in navigator
              ? h(
                  'button',
                  {
                    class: 'btn primary wide',
                    type: 'button',
                    onclick: () =>
                      void navigator.share({ title: 'Join Ourglass', text: 'Join our Ourglass', url: inv.url }).catch(() => {}),
                  },
                  icon('share', 18),
                  'Send the link',
                )
              : h(
                  'button',
                  {
                    class: 'btn primary wide',
                    type: 'button',
                    onclick: () => void navigator.clipboard.writeText(inv.url).then(() => toast('Link copied')),
                  },
                  'Copy the link',
                ),
          );
        },
        { onClose: () => void load() },
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Couldn’t make an invite', { kind: 'bad' });
    }
  };

  return section(
    'Phones',
    '📱',
    list,
    h('div', { class: 'subhead' }, 'Add a phone'),
    h(
      'div',
      { class: 'chips' },
      h('button', { class: 'chip', type: 'button', onclick: invite('grown-up') }, '🧑 Grown-up'),
      h('button', { class: 'chip', type: 'button', onclick: invite('kid') }, '🧒 Kid'),
      h('button', { class: 'chip', type: 'button', onclick: invite('guest') }, '🎟️ Guest remote'),
    ),
  );
}

function urlB64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function notificationsCard(app: App): HTMLElement {
  const box = h('div', {}, h('div', { class: 'spinner small' }));
  if (!app.me.features.push || !can(app.me.role, 'push')) return h('div', {});
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const installed =
    matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

  const load = async () => {
    const state = await get<{ publicKey: string | null; subscribed: boolean; notify: { events: boolean; lists: boolean; tv: boolean } }>(
      '/api/phone/push',
    );
    if (!supported) {
      box.replaceChildren(
        h(
          'p',
          { class: 'dim small' },
          /iPhone|iPad/.test(navigator.userAgent) && !installed
            ? 'On iPhone, add Ourglass to your Home Screen first, then open it from there.'
            : 'This browser can’t show notifications.',
        ),
      );
      return;
    }
    const prefs = { ...state.notify };
    const savePrefs = () => void post('/api/phone/push', { notify: prefs }).catch(() => {});
    const enable = h(
      'button',
      { class: 'btn primary wide', type: 'button' },
      icon('bell', 18),
      'Turn on notifications',
    ) as HTMLButtonElement;
    enable.addEventListener('click', async () => {
      tap();
      if (!state.publicKey) return;
      busy(enable, true, 'Asking…');
      try {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') throw new Error('Notifications were not allowed. You can allow them in the phone’s settings.');
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(state.publicKey) });
        await post('/api/phone/push', { subscription: sub.toJSON() });
        toast('Notifications are on 🔔');
        void load();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Couldn’t turn them on', { kind: 'bad', ms: 6000 });
        busy(enable, false, 'Turn on notifications');
      }
    });
    fill(
      box,
      state.subscribed ? h('p', { class: 'ok-note' }, '🔔 This phone gets notifications') : enable,
      toggle('An hour before events', prefs.events, (x) => ((prefs.events = x), savePrefs())),
      toggle('When someone adds to a list', prefs.lists, (x) => ((prefs.lists = x), savePrefs())),
      app.me.role === 'grown-up' ? toggle('If the TV doesn’t switch on', prefs.tv, (x) => ((prefs.tv = x), savePrefs())) : null,
      state.subscribed
        ? h(
            'button',
            {
              class: 'btn ghost small',
              type: 'button',
              onclick: async () => {
                const reg = await navigator.serviceWorker.ready;
                await (await reg.pushManager.getSubscription())?.unsubscribe();
                await post('/api/phone/push', { subscription: null });
                void load();
              },
            },
            'Turn off on this phone',
          )
        : null,
    );
  };
  void load().catch(() => box.replaceChildren(h('p', { class: 'dim small' }, 'Couldn’t load notification settings.')));
  return section('Notifications', '🔔', box);
}

function shortcutsCard(app: App): HTMLElement {
  const make = async () => {
    tap();
    try {
      const { key, url } = await post<{ key: string; url: string }>('/api/phone/shortcut-keys', {
        name: `Siri (${personName(app.me.people, app.me.person)})`,
      });
      sheet('Siri shortcut key', (body) => {
        const keyBox = h('code', { class: 'secret-key' }, key);
        body.append(
          h('p', { class: 'dim' }, 'Copy it now: it is shown only once. Anyone with it can add to your lists and switch the TV.'),
          keyBox,
          h(
            'button',
            {
              class: 'btn primary wide',
              type: 'button',
              onclick: () => void navigator.clipboard.writeText(key).then(() => toast('Key copied')),
            },
            'Copy the key',
          ),
          h(
            'div',
            { class: 'help' },
            h('p', {}, h('b', {}, 'Make “Add milk to Ourglass”:')),
            h(
              'ol',
              { class: 'steps' },
              h('li', {}, 'Shortcuts app → ＋ → Add Action → “Get Contents of URL”'),
              h('li', {}, 'URL: ', h('code', {}, `${url}/api/phone/lists/default/items`)),
              h('li', {}, 'Method POST; Headers: Authorization = “Bearer ” + the key, x-ourglass = 1'),
              h('li', {}, 'Request Body JSON: titles = a list with “Ask Each Time”'),
              h('li', {}, 'Behind Cloudflare Access, also add its service token headers (see docs)'),
            ),
          ),
        );
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Couldn’t make a key', { kind: 'bad' });
    }
  };
  return section(
    'Siri shortcuts',
    '🎙️',
    h(
      'p',
      { class: 'dim small' },
      '“Hey Siri, add milk to Ourglass”, “TV on”. A shortcut key can only add to lists, show a screen and switch the TV.',
    ),
    h('button', { class: 'btn ghost wide', type: 'button', onclick: () => void make() }, icon('wand', 18), 'Make a shortcut key'),
  );
}

function advancedCard(v: (k: string, f?: string) => string, save: Save): HTMLElement {
  const stats = v('SYSTEM_STATS', 'on') as 'on' | 'alerts' | 'off';
  const notes = v('EVENT_NOTES', 'on') !== 'off';
  const more = h(
    'div',
    { class: 'advanced', hidden: true },
    field(
      'Device stats pill on the TV',
      chips(
        [
          { value: 'on', label: 'Show' },
          { value: 'alerts', label: 'Only alerts' },
          { value: 'off', label: 'Hide' },
        ],
        stats,
        (x) => void save({ SYSTEM_STATS: x }, 'Stats pill changed'),
      ),
    ),
    toggle('Show event notes on the TV', notes, (x) => void save({ EVENT_NOTES: x ? 'on' : 'off' }, 'Notes changed')),
    liveText('World clocks', v('WORLD_CLOCKS'), (x) => void save({ WORLD_CLOCKS: x || null }, 'World clocks saved'), {
      maxlength: 200,
      placeholder: 'Mumbai=Asia/Kolkata, London=Europe/London',
    }),
    liveText('Week view in the morning', v('VIEW_WEEK_HOURS'), (x) => void save({ VIEW_WEEK_HOURS: x || null }, 'Week hours saved'), {
      maxlength: 20,
      placeholder: '05:00-10:00',
    }),
    liveText('Hide these calendars', v('CALENDARS_HIDE'), (x) => void save({ CALENDARS_HIDE: x || null }, 'Saved'), {
      maxlength: 200,
      placeholder: 'Work, Birthdays',
    }),
    liveText('Everyone’s calendars', v('CALENDARS_FAMILY'), (x) => void save({ CALENDARS_FAMILY: x || null }, 'Saved'), {
      maxlength: 200,
      placeholder: 'Family, Home',
    }),
    liveText('Kids’ calendars', v('CALENDARS_KIDS'), (x) => void save({ CALENDARS_KIDS: x || null }, 'Saved'), {
      maxlength: 200,
      placeholder: 'School, Daycare',
    }),
    liveText('Meal plan calendar', v('CALENDARS_MEALS'), (x) => void save({ CALENDARS_MEALS: x || null }, 'Saved'), {
      maxlength: 200,
      placeholder: 'Meals',
    }),
    h(
      'p',
      { class: 'dim small' },
      'Typing a sentence on ＋ sends just that sentence, today’s date, the family’s names and the list names to Anthropic’s Claude to understand it. Phones reach home through Cloudflare when away.',
    ),
  );
  const open = h('button', { class: 'btn ghost wide', type: 'button' }, icon('gear', 18), 'Advanced') as HTMLButtonElement;
  open.addEventListener('click', () => {
    tap();
    more.hidden = !more.hidden;
    open.classList.toggle('on', !more.hidden);
  });
  return h('section', { class: 'card' }, open, more);
}

function youCard(app: App): HTMLElement {
  const { me } = app;
  return section(
    'This phone',
    '📱',
    liveText('Name', me.name, async (x) => {
      await api('PATCH', '/api/phone/me', { name: x || 'Phone' }).catch(() => {});
      toast('Renamed ✓');
    }),
    field(
      'Who uses it',
      chips(
        PEOPLE.map((p) => ({ value: p, label: personName(me.people, p), dot: p })),
        me.person,
        async (p) => {
          await api('PATCH', '/api/phone/me', { person: p }).catch(() => {});
          await app.refreshMe().catch(() => {});
          toast('Saved ✓');
        },
      ),
    ),
  );
}

function leaveCard(app: App): HTMLElement {
  return h(
    'button',
    {
      class: 'btn danger-ghost wide',
      type: 'button',
      onclick: async () => {
        if (!confirm('Unpair this phone? You’ll need a new code from the TV to come back.')) return;
        await api('DELETE', '/api/phone/me').catch(() => {});
        localStorage.clear();
        location.reload();
      },
    },
    `Unpair ${app.me.name}`,
  );
}
