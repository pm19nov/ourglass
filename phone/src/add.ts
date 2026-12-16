/**
 * The ＋ sheet: add anything. Type a sentence ("Swim class for Riya every Tuesday at 5", "milk, eggs"), or pick
 * Item, Event or Photo. A sentence always comes back as a card to check and edit; nothing is added until you tap Add.
 */
import { type AssistResult, can, LIMITS, type NewEvent, type PhoneList, type Repeat } from '../../shared/phone.js';
import type { Person } from '../../shared/types.js';
import { ApiError, api, get, newId, post, send } from './api.js';
import { dayLabel, todayKey } from './format.js';
import type { App } from './main.js';
import { pickAndUpload } from './photos.js';
import { add as addTo, busy, chips, field, h, icon, personName, sheet, tap, toast } from './ui.js';

interface Calendar {
  id: string;
  name: string;
  owner: 'you' | 'partner';
}

export function openAdd(app: App): void {
  const { me } = app;
  sheet('Add', (body, close) => {
    const canEvents = me.features.events && can(me.role, 'events');
    const canAssist = me.features.assistant && can(me.role, 'assist');
    const canLists = me.features.lists && can(me.role, 'addItems');
    const text = h('textarea', {
      class: 'big-input',
      rows: 2,
      maxlength: LIMITS.sentenceChars,
      placeholder: canAssist
        ? canEvents
          ? 'Try “Dentist for Aarav next Thursday 4:30” or “milk, eggs”'
          : 'Try “milk, eggs and bread”'
        : 'What do you need? (milk, eggs)',
      enterkeyhint: 'go',
      'aria-label': 'What to add',
    }) as HTMLTextAreaElement;
    const go = h(
      'button',
      { class: 'btn primary wide', type: 'button' },
      canAssist ? icon('sparkle', 18) : icon('plus', 18),
      canAssist ? 'Understand' : 'Add to a list',
    ) as HTMLButtonElement;
    const result = h('div', { class: 'result' });

    const run = async () => {
      const value = text.value.trim();
      if (value.length < 2) return text.focus();
      tap(10);
      if (!canAssist) {
        itemsCard(
          result,
          app,
          value
            .split(/,|\n| and /)
            .map((s) => s.trim())
            .filter(Boolean),
          null,
          close,
        );
        return;
      }
      busy(go, true, 'Thinking…');
      try {
        const r = await post<AssistResult>('/api/phone/assist', { text: value }, { timeoutMs: 45_000 });
        showResult(r);
      } catch (err) {
        result.replaceChildren(h('p', { class: 'error' }, err instanceof Error ? err.message : 'That didn’t work'));
      } finally {
        busy(go, false);
        go.replaceChildren(icon('sparkle', 18), 'Understand');
      }
    };
    const showResult = (r: AssistResult) => {
      if (r.kind === 'unclear') result.replaceChildren(h('p', { class: 'hint-bubble' }, `🤔 ${r.message}`));
      else if (r.kind === 'items') itemsCard(result, app, r.items, r.listId, close);
      else if (canEvents) eventCard(result, app, { ...r.event }, r.event.person, close);
      else result.replaceChildren(h('p', { class: 'hint-bubble' }, 'Ask a grown-up to add events.'));
    };
    go.addEventListener('click', () => void run());
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void run();
      }
    });

    const kind = (label: string, emoji: string, onClick: () => void, show = true) =>
      show
        ? h(
            'button',
            { class: 'kind', type: 'button', onclick: () => (tap(), onClick()) },
            h('span', { class: 'kind-emoji', 'aria-hidden': 'true' }, emoji),
            label,
          )
        : null;

    // The sentence box only when it can lead somewhere: the assistant, or a list to add to.
    const typing = canAssist || canLists;
    addTo(
      body,
      typing ? text : null,
      typing ? go : null,
      !typing && me.role === 'grown-up'
        ? h('p', { class: 'hint-bubble' }, '✨ Connect Todoist or iCloud in Family → Accounts to add list items and events here.')
        : null,
      h(
        'div',
        { class: 'kinds' },
        kind('Item', '🛒', () => itemsCard(result, app, [], null, close), canLists),
        kind('Event', '📅', () => eventCard(result, app, blankEvent(me.timezone), me.person, close), canEvents),
        kind(
          'Photo',
          '🖼️',
          () => {
            close();
            void pickAndUpload();
          },
          can(me.role, 'photos'),
        ),
      ),
      result,
    );
    if (typing) setTimeout(() => text.focus(), 300);
  });
}

const blankEvent = (timezone: string): Omit<NewEvent, 'calendarId'> => ({
  title: '',
  date: todayKey(timezone, 1),
  time: '17:00',
  durationMinutes: 60,
  repeat: 'none',
});

function itemsCard(target: HTMLElement, _app: App, items: string[], listId: string | null, close: () => void): void {
  const card = h('div', { class: 'card result-card' }, h('div', { class: 'spinner small' }));
  target.replaceChildren(card);
  void get<PhoneList[]>('/api/phone/lists').then(
    (lists) => {
      if (!lists.length) {
        card.replaceChildren(h('p', {}, 'No lists yet. A grown-up can connect Todoist in Family → Accounts.'));
        return;
      }
      let chosen = listId && lists.some((l) => l.id === listId) ? listId : lists[0]!.id;
      const input = h('textarea', { rows: 2, maxlength: 400, 'aria-label': 'Items, separated by commas' }) as HTMLTextAreaElement;
      input.value = items.join(', ');
      const add = h('button', { class: 'btn primary wide', type: 'button' }, 'Add') as HTMLButtonElement;
      add.addEventListener('click', async () => {
        const titles = input.value
          .split(/,|\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, LIMITS.itemsPerRequest);
        if (!titles.length) return input.focus();
        tap(12);
        busy(add, true, 'Adding…');
        try {
          const how = await send(`/api/phone/lists/${encodeURIComponent(chosen)}/items`, { titles }, `Add ${titles.join(', ')}`);
          const name = lists.find((l) => l.id === chosen)?.name ?? 'the list';
          const what = titles.length === 1 ? titles[0]! : `${titles.length} things`;
          toast(how === 'queued' ? `${what} will go on ${name} when home is reachable` : `Added ${what} to ${name} 🛒`);
          close();
        } catch (err) {
          toast(err instanceof Error ? err.message : 'That didn’t work', { kind: 'bad' });
          busy(add, false, 'Add');
        }
      });
      card.replaceChildren(
        h('div', { class: 'result-kind' }, '🛒 Add to a list'),
        chips(
          lists.map((l) => ({ value: l.id, label: l.name })),
          chosen,
          (v) => (chosen = v),
        ),
        field('Items', input, 'Separate them with commas'),
        add,
      );
      if (!items.length) setTimeout(() => input.focus(), 50);
    },
    (err) => card.replaceChildren(h('p', { class: 'error' }, err instanceof Error ? err.message : 'Couldn’t load the lists')),
  );
}

function eventCard(target: HTMLElement, app: App, ev: Omit<NewEvent, 'calendarId'>, person: Person | null, close: () => void): void {
  const { me } = app;
  const card = h('div', { class: 'card result-card' }, h('div', { class: 'spinner small' }));
  target.replaceChildren(card);
  void get<Calendar[]>('/api/phone/calendars').then(
    (calendars) => {
      if (!calendars.length) {
        card.replaceChildren(h('p', {}, 'Events are added to iCloud calendars. Connect one in Family → Accounts.'));
        return;
      }
      // A good first guess: a calendar named after the person, else the family's, else the first.
      const named = (n: string) => calendars.find((c) => c.name.toLowerCase().includes(n.toLowerCase()));
      let calendarId =
        (person && person !== 'family' && named(personName(me.people, person))?.id) ||
        named('family')?.id ||
        named('home')?.id ||
        calendars[0]!.id;
      const title = h('input', {
        type: 'text',
        maxlength: LIMITS.titleChars,
        value: ev.title,
        placeholder: 'What is it?',
        'aria-label': 'Title',
      }) as HTMLInputElement;
      const date = h('input', { type: 'date', value: ev.date, 'aria-label': 'Day' }) as HTMLInputElement;
      const time = h('input', { type: 'time', value: ev.time ?? '17:00', 'aria-label': 'Time' }) as HTMLInputElement;
      let allDay = ev.time === null;
      let duration = ev.durationMinutes || 60;
      let repeat: Repeat = ev.repeat;
      const timeRow = h('div', { class: 'two' }, field('Time', time));
      timeRow.hidden = allDay;
      const durations = h('div', {});
      const drawDurations = () =>
        durations.replaceChildren(
          field(
            'How long',
            chips(
              [15, 30, 60, 90, 120, 180].map((m) => ({
                value: String(m),
                label: m < 60 ? `${m} min` : `${m / 60} h`.replace('.5 h', '½ h'),
              })),
              String([15, 30, 60, 90, 120, 180].includes(duration) ? duration : 60),
              (v) => (duration = Number(v)),
            ),
          ),
        );
      drawDurations();
      durations.hidden = allDay;
      const when = h('div', { class: 'when-note' });
      const updateWhen = () => (when.textContent = date.value ? `${dayLabel(date.value, me.timezone)}${allDay ? ', all day' : ''}` : '');
      date.addEventListener('input', updateWhen);
      updateWhen();

      const add = h('button', { class: 'btn primary wide', type: 'button' }, 'Add to calendar') as HTMLButtonElement;
      add.addEventListener('click', async () => {
        if (!title.value.trim()) return title.focus();
        if (!date.value) return date.focus();
        tap(12);
        busy(add, true, 'Adding…');
        const event: NewEvent = {
          title: title.value.trim(),
          calendarId,
          date: date.value,
          time: allDay ? null : time.value || '17:00',
          durationMinutes: allDay ? 0 : duration,
          repeat,
          ...(ev.location ? { location: ev.location } : {}),
        };
        try {
          const { uid } = await post<{ uid: string }>('/api/phone/events', { ...event, actionId: newId() });
          toast(`Added “${event.title}” 📅`, {
            undo: async () => {
              try {
                await api('DELETE', `/api/phone/events/${encodeURIComponent(uid)}`);
                toast('Removed');
              } catch (err) {
                toast(err instanceof Error ? err.message : 'Couldn’t undo', { kind: 'bad' });
              }
            },
          });
          close();
        } catch (err) {
          toast(err instanceof ApiError ? err.message : 'That didn’t work', { kind: 'bad' });
          busy(add, false, 'Add to calendar');
        }
      });

      card.replaceChildren(
        h('div', { class: 'result-kind' }, '📅 New event'),
        field('Title', title),
        h('div', { class: 'two' }, field('Day', date)),
        when,
        h(
          'div',
          { class: 'row-line' },
          h('span', {}, 'All day'),
          (() => {
            const sw = h('input', { type: 'checkbox', role: 'switch', class: 'switch', 'aria-label': 'All day' }) as HTMLInputElement;
            sw.checked = allDay;
            sw.addEventListener('change', () => {
              allDay = sw.checked;
              timeRow.hidden = allDay;
              durations.hidden = allDay;
              updateWhen();
            });
            return sw;
          })(),
        ),
        timeRow,
        durations,
        field(
          'Repeats',
          chips(
            (['none', 'daily', 'weekly', 'monthly', 'yearly'] as Repeat[]).map((r) => ({
              value: r,
              label: { none: 'Once', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' }[r],
            })),
            repeat,
            (v) => (repeat = v),
          ),
        ),
        field(
          'Calendar',
          chips(
            calendars.map((c) => ({ value: c.id, label: c.name, dot: c.owner })),
            calendarId,
            (v) => (calendarId = v),
          ),
        ),
        add,
      );
      if (!ev.title) setTimeout(() => title.focus(), 50);
    },
    (err) => card.replaceChildren(h('p', { class: 'error' }, err instanceof Error ? err.message : 'Couldn’t load the calendars')),
  );
}
