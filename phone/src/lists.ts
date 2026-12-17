/** One list: add to it, tick things off (with Undo). Works offline through the outbox. */
import type { PhoneList } from '../../shared/phone.js';
import { ApiError, get, post, send } from './api.js';
import type { App } from './main.js';
import { itemFace } from '../../shared/people.js';
import { dot, h, icon, personName, tap, toast } from './ui.js';

export function renderList(view: HTMLElement, app: App, id: string): void {
  /** Whose it is, as on the TV: "● Priya". */
  const whose = (it: PhoneList['items'][number]) => {
    const p = itemFace(it);
    return p ? h('span', { class: 'item-who' }, dot(p), personName(app.me.people, p)) : null;
  };
  const title = h('h1', {}, 'List');
  const items = h('ul', { class: 'items' }, h('li', { class: 'skeleton-line' }), h('li', { class: 'skeleton-line' }));
  const input = h('input', {
    type: 'text',
    placeholder: 'Add something… (milk, eggs)',
    maxlength: 200,
    enterkeyhint: 'done',
    autocomplete: 'off',
    'aria-label': 'Add to this list',
  }) as HTMLInputElement;
  const addBtn = h('button', { class: 'btn primary', type: 'submit', 'aria-label': 'Add' }, icon('plus'));
  const form = h('form', { class: 'add-row' }, input, addBtn);
  view.append(
    h(
      'header',
      { class: 'page-head' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Back', onclick: () => app.go('home') }, icon('left')),
      title,
    ),
    form,
    items,
  );

  let list: PhoneList | null = null;

  const draw = () => {
    if (!list) return;
    title.textContent = list.name;
    if (list.items.length === 0) {
      items.replaceChildren(h('li', { class: 'empty big' }, h('span', { class: 'big-emoji', 'aria-hidden': 'true' }, '🎉'), 'All done!'));
      return;
    }
    items.replaceChildren(
      ...list.items.map((it) => {
        const row = h(
          'li',
          { class: 'item' },
          h(
            'button',
            {
              class: 'tick',
              type: 'button',
              'aria-label': `Done: ${it.title}`,
              onclick: () => done(it, row),
            },
            icon('check', 18),
          ),
          h('span', { class: 'item-title' }, it.title),
          whose(it),
        );
        return row;
      }),
    );
  };

  const done = async (it: { id: string; title: string }, row: HTMLElement) => {
    tap(10);
    row.classList.add('ticked');
    setTimeout(() => {
      if (!list) return;
      list.items = list.items.filter((x) => x.id !== it.id);
      draw();
      if (list.items.length === 0) celebrate();
    }, 350);
    try {
      const how = await send(`/api/phone/items/${encodeURIComponent(it.id)}/done`, {}, `Tick off ${it.title}`);
      toast(how === 'queued' ? `${it.title}: ticked off (will sync)` : `${it.title} ✓`, {
        undo:
          how === 'sent'
            ? async () => {
                await post(`/api/phone/items/${encodeURIComponent(it.id)}/undo-done`).catch(() => {});
                void load();
              }
            : undefined,
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'That didn’t work', { kind: 'bad' });
      void load();
    }
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const titles = input.value
      .split(/,|\n/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 20);
    if (!titles.length || !list) return;
    tap(10);
    input.value = '';
    const listId = list.id;
    // Show it straight away; the real ids arrive with the next load.
    list.items = [...list.items, ...titles.map((t, i) => ({ id: `pending-${Date.now()}-${i}`, title: t }))];
    draw();
    try {
      const how = await send(`/api/phone/lists/${encodeURIComponent(listId)}/items`, { titles }, `Add ${titles.join(', ')}`);
      const what = titles.length === 1 ? titles[0]! : `${titles.length} things`;
      toast(how === 'queued' ? `${what} will be added when home is reachable` : `Added ${what}`);
      if (how === 'sent') void load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'That didn’t work', { kind: 'bad' });
      void load();
    }
  });

  const celebrate = () => {
    const burst = h(
      'div',
      { class: 'confetti', 'aria-hidden': 'true' },
      ...Array.from({ length: 18 }, (_, i) => h('i', { class: `c${i % 6}` })),
    );
    document.body.append(burst);
    setTimeout(() => burst.remove(), 1600);
  };

  const load = async () => {
    try {
      const lists = await get<PhoneList[]>('/api/phone/lists');
      list = lists.find((l) => l.id === id) ?? null;
      if (!list) {
        items.replaceChildren(h('li', { class: 'empty' }, 'That list is gone.'));
        return;
      }
      draw();
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'offline' && !list)
        items.replaceChildren(h('li', { class: 'empty' }, 'Can’t reach home right now.'));
    }
  };
  void load();
}
