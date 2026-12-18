import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../server/src/config.js';
import type { TodoList } from '../shared/types.js';
import {
  announcements,
  buildLists,
  dayAndWeekStart,
  doneWithWho,
  fetchTodoLists,
  itemWithWho,
  normaliseName,
  type TodoistCompleted,
  type TodoistProject,
  type TodoistSection,
  type TodoistTask,
  type Who,
} from '../server/src/todoist.js';

// Obviously fake and low-entropy, so secret scanners (gitleaks in CI) don't mistake it for a real token.
const FAKE_TOKEN = 'x'.repeat(40);

const project = (id: string, name: string, extra: Partial<TodoistProject> = {}): TodoistProject => ({
  id,
  name,
  is_shared: false,
  is_archived: false,
  is_deleted: false,
  inbox_project: false,
  child_order: 0,
  ...extra,
});
const section = (id: string, project_id: string, name: string, section_order = 0, extra: Partial<TodoistSection> = {}): TodoistSection => ({
  id,
  project_id,
  name,
  section_order,
  is_archived: false,
  is_deleted: false,
  ...extra,
});
const task = (
  id: string,
  project_id: string,
  section_id: string | null,
  content: string,
  extra: Partial<TodoistTask> = {},
): TodoistTask => ({
  id,
  project_id,
  section_id,
  parent_id: null,
  content,
  child_order: 0,
  checked: false,
  is_deleted: false,
  added_by_uid: null,
  responsible_uid: null,
  added_at: null,
  description: null,
  ...extra,
});

/** A household like the real one: a shared "Home 🏡" project with Grocery and Chores sections, plus private ones. */
const projects = [
  project('inbox', 'Inbox', { inbox_project: true }),
  project('home', 'Home 🏡', { is_shared: true, child_order: 2 }),
  project('work', 'Work', { child_order: 1 }),
  project('trip', 'Trip packing', { is_shared: true, child_order: 3 }),
];
const sections = [
  section('chores', 'home', 'Chores', 2),
  section('grocery', 'home', 'Grocery', 1),
  section('old', 'home', 'Old', 3, { is_archived: true }),
];
const tasks = [
  task('t1', 'home', 'grocery', 'Eggs', { child_order: 2 }),
  task('t2', 'home', 'grocery', ' Milk ', { child_order: 1 }),
  task('t3', 'home', 'chores', 'Laundry'),
  task('t4', 'home', 'chores', 'Fold it', { parent_id: 't3' }),
  task('t5', 'home', 'chores', 'Done already', { checked: true }),
  task('t6', 'work', null, 'Quarterly report'),
  task('t7', 'trip', null, 'Passports'),
];

/** What the display draws; where new items go is checked on its own below. */
const shape = ({ id, name, items }: TodoList) => ({ id, name, items });

describe('buildLists', () => {
  it('remembers where a new item for each list goes (project, and section if any)', () => {
    const lists = buildLists(projects, sections, tasks, ['Home', 'Work']);
    expect(lists.map((l) => [l.id, l.projectId, l.sectionId])).toEqual([
      ['grocery', 'home', 'grocery'],
      ['chores', 'home', 'chores'],
      ['work', 'work', null],
    ]);
  });

  it('shows every shared project by default: one list per section, in Todoist order, items trimmed', () => {
    expect(buildLists(projects, sections, tasks, []).map(shape)).toEqual([
      {
        id: 'grocery',
        name: 'Grocery',
        items: [
          { id: 't2', title: 'Milk' },
          { id: 't1', title: 'Eggs' },
        ],
      },
      { id: 'chores', name: 'Chores', items: [{ id: 't3', title: 'Laundry' }] },
      { id: 'trip', name: 'Trip packing', items: [{ id: 't7', title: 'Passports' }] },
    ]);
  });

  it('leaves out subtasks, checked items, archived sections and private projects', () => {
    const lists = buildLists(projects, sections, tasks, []);
    const titles = lists.flatMap((l) => l.items.map((i) => i.title));
    expect(titles).not.toContain('Fold it');
    expect(titles).not.toContain('Done already');
    expect(titles).not.toContain('Quarterly report');
    expect(lists.map((l) => l.name)).not.toContain('Old');
  });

  it('picks projects and sections by name, ignoring case and emoji, in the order asked', () => {
    expect(buildLists(projects, sections, tasks, ['home/chores', 'Trip Packing']).map((l) => l.name)).toEqual(['Chores', 'Trip packing']);
    expect(buildLists(projects, sections, tasks, ['Home']).map((l) => l.name)).toEqual(['Grocery', 'Chores']);
    // A private project can be chosen by name.
    expect(buildLists(projects, sections, tasks, ['Work']).map(shape)).toEqual([
      { id: 'work', name: 'Work', items: [{ id: 't6', title: 'Quarterly report' }] },
    ]);
  });

  it('keeps a sectioned project’s loose items as a list named after the project', () => {
    const withLoose = [...tasks, task('t8', 'home', null, 'Call plumber')];
    expect(buildLists(projects, sections, withLoose, ['Home']).map((l) => l.name)).toEqual(['Home 🏡', 'Grocery', 'Chores']);
  });

  it('skips names that match nothing, with a warning, and shows the rest', () => {
    const warn = vi.fn();
    expect(buildLists(projects, sections, tasks, ['Groceries', 'Home/Shopping', 'Home/Grocery'], warn).map((l) => l.name)).toEqual([
      'Grocery',
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no project named "Groceries"'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no section "Shopping"'));
  });

  it('shows a list asked for twice only once', () => {
    expect(buildLists(projects, sections, tasks, ['Home', 'Home/Grocery']).map((l) => l.id)).toEqual(['grocery', 'chores']);
  });

  it('keeps an empty section, so the display can say it is done', () => {
    expect(buildLists(projects, sections, [], ['Home/Grocery']).map(shape)).toEqual([{ id: 'grocery', name: 'Grocery', items: [] }]);
  });
});

describe('normaliseName', () => {
  it('compares letters and digits only', () => {
    expect(normaliseName('Home 🏡')).toBe('home');
    expect(normaliseName('  To-Do ')).toBe('todo');
  });
});

describe('fetchTodoLists', () => {
  const page = (results: unknown[], next_cursor: string | null = null) => new Response(JSON.stringify({ results, next_cursor }));

  it('only reads (GET with the token in the header, never in the URL) and follows the cursor', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl = (async (url: URL | string, init?: RequestInit) => {
      const u = new URL(String(url));
      calls.push({ url: u.toString(), init });
      if (u.pathname.endsWith('/projects')) return page([{ ...projects[1], extra_field: 1 }]);
      if (u.pathname.endsWith('/sections')) return page([sections[1]]);
      // Two pages of tasks.
      return u.searchParams.get('cursor') ? page([tasks[0]]) : page([tasks[1]], 'next-page');
    }) as typeof fetch;

    const lists = await fetchTodoLists({ token: FAKE_TOKEN, lists: [], fetchImpl });
    expect(lists.map(shape)).toEqual([
      {
        id: 'grocery',
        name: 'Grocery',
        items: [
          { id: 't2', title: 'Milk' },
          { id: 't1', title: 'Eggs' },
        ],
      },
    ]);
    expect(calls).toHaveLength(4);
    for (const c of calls) {
      expect(c.url.startsWith('https://api.todoist.com/api/v1/')).toBe(true);
      expect(c.url).not.toContain(FAKE_TOKEN);
      expect(c.init?.method).toBe('GET');
      expect((c.init?.headers as Record<string, string>).authorization).toBe(`Bearer ${FAKE_TOKEN}`);
    }
  });

  it('explains a rejected token without repeating it', async () => {
    const fetchImpl = (async () => new Response('Forbidden', { status: 401 })) as unknown as typeof fetch;
    const err = await fetchTodoLists({ token: FAKE_TOKEN, lists: [], fetchImpl }).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/rejected the API token.*TODOIST_API_TOKEN/);
    expect((err as Error).message).not.toContain(FAKE_TOKEN);
  });

  it('fails on an unexpected response shape (the cache then keeps the last good lists)', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ items: [] }))) as unknown as typeof fetch;
    await expect(fetchTodoLists({ token: FAKE_TOKEN, lists: [], fetchImpl })).rejects.toThrow();
  });
});

describe('Todoist settings', () => {
  const base = { LATITUDE: '52.52', LONGITUDE: '13.41' };

  it('are off without a token', () => {
    expect(loadConfig(base).lists).toEqual({ todoistToken: null, todoist: [] });
  });

  it('read the token and the list names', () => {
    expect(loadConfig({ ...base, TODOIST_API_TOKEN: ` ${FAKE_TOKEN} `, TODOIST_LISTS: 'Home/Grocery, Home/Chores' }).lists).toEqual({
      todoistToken: FAKE_TOKEN,
      todoist: ['Home/Grocery', 'Home/Chores'],
    });
  });

  it('refuse a calendar link pasted in place of the token', () => {
    expect(() =>
      loadConfig({ ...base, TODOIST_API_TOKEN: 'https://ext.todoist.com/export/ical/todoist?user_id=1&ical_token=abc' }),
    ).toThrow(/TODOIST_API_TOKEN/);
  });
});

// ---------- Who added, owns and ticked off each item ----------

const names = { you: 'Sam', partner: 'Priya', kids: 'Maya', family: 'Family' };
const users = new Map([
  ['u-sam', 'Sam Lee'],
  ['u-priya', 'Priya'],
]);
const NOW = new Date('2026-12-16T15:00:00Z'); // Wednesday, 10 AM in New York
const NY = 'America/New_York';
const starts = dayAndWeekStart(NOW, NY, 0);
const done = (id: string, content: string, completed_at: string, extra: Partial<TodoistCompleted> = {}): TodoistCompleted => ({
  id,
  project_id: 'home',
  section_id: 'chores',
  parent_id: null,
  content,
  completed_at,
  completed_by_uid: null,
  responsible_uid: null,
  ...extra,
});
const who = (extra: Partial<Who> = {}): Who => ({ names, users, completed: [], ticks: new Map(), ...starts, ...extra });

describe('who: open items', () => {
  it('credits Todoist’s own record to the person with that first name', () => {
    const item = itemWithWho(task('t', 'home', 'grocery', 'Avocado', { added_by_uid: 'u-priya', added_at: '2026-12-16T14:00:00Z' }), who());
    expect(item).toEqual({ id: 't', title: 'Avocado', by: 'partner', addedAt: '2026-12-16T14:00:00Z' });
  });

  it('trusts the phone app’s note over Todoist (which credits the shared token’s owner)', () => {
    const t = task('t', 'home', 'grocery', 'Milk', { added_by_uid: 'u-sam', description: 'Added by Priya with Ourglass' });
    expect(itemWithWho(t, who())).toMatchObject({ by: 'partner', fromPhone: true });
    // A note from before the grown-ups were named still says which of them it was.
    const early = task('t', 'home', 'grocery', 'Milk', { added_by_uid: 'u-sam', description: 'Added by Partner with Ourglass' });
    expect(itemWithWho(early, who()).by).toBe('partner');
    // A note naming nobody we know (an old nickname) falls back to Todoist's record.
    const nick = task('t', 'home', 'grocery', 'Milk', { added_by_uid: 'u-sam', description: 'Added by Sammy with Ourglass' });
    expect(itemWithWho(nick, who()).by).toBe('you');
  });

  it('owner: the assignee, else a "Name:" prefix (taken off the title)', () => {
    expect(itemWithWho(task('t', 'home', 'chores', 'Laundry', { responsible_uid: 'u-sam' }), who()).for).toBe('you');
    expect(itemWithWho(task('t', 'home', 'chores', 'Priya: renew passport'), who())).toMatchObject({
      for: 'partner',
      title: 'Renew passport',
    });
    expect(itemWithWho(task('t', 'home', 'chores', 'Laundry'), who()).for).toBeUndefined();
  });

  it('marks items about a kid, even when a grown-up owns them', () => {
    expect(itemWithWho(task('t', 'home', 'chores', 'Maya’s medicine pickup', { responsible_uid: 'u-sam' }), who())).toMatchObject({
      for: 'you',
      kids: true,
    });
  });

  it('leaves unknown users alone', () => {
    expect(itemWithWho(task('t', 'home', 'chores', 'Laundry', { added_by_uid: 'u-guest', responsible_uid: 'u-guest' }), who())).toEqual({
      id: 't',
      title: 'Laundry',
    });
  });
});

describe('who: ticked off', () => {
  it('trusts the tick log (a phone) over Todoist’s record', () => {
    const d = done('d', 'Vacuum', '2026-12-16T14:30:00Z', { completed_by_uid: 'u-sam' });
    expect(doneWithWho(d, who()).by).toBe('you');
    expect(doneWithWho(d, who({ ticks: new Map([['d', 'partner']]) })).by).toBe('partner');
  });

  it('keeps today’s done items on each list, newest first, and counts the week', () => {
    const completed = [
      done('d1', 'Vacuum', '2026-12-16T13:00:00Z', { completed_by_uid: 'u-priya' }),
      done('d2', 'Dishes', '2026-12-16T14:30:00Z', { completed_by_uid: 'u-sam' }),
      done('d3', 'Sheets', '2026-12-14T20:00:00Z'), // Monday: this week, not today
      done('d4', 'Windows', '2026-12-12T20:00:00Z'), // last Saturday: not this week (weeks start on Sunday)
      done('d5', 'Sub-step', '2026-12-16T14:00:00Z', { parent_id: 'd2' }),
      done('g1', 'Eggs', '2026-12-16T14:00:00Z', { section_id: 'grocery' }),
    ];
    const lists = buildLists(projects, sections, tasks, ['Home'], undefined, who({ completed }));
    const chores = lists.find((l) => l.id === 'chores')!;
    expect(chores.done!.map((d) => [d.title, d.by])).toEqual([
      ['Dishes', 'you'],
      ['Vacuum', 'partner'],
    ]);
    expect(chores.doneThisWeek).toBe(3);
    expect(lists.find((l) => l.id === 'grocery')!.done!.map((d) => d.title)).toEqual(['Eggs']);
  });

  it('starts the week on the household’s first day', () => {
    expect(new Date(starts.todayStart).toISOString()).toBe('2026-12-16T05:00:00.000Z');
    expect(new Date(starts.weekStart).toISOString()).toBe('2026-12-13T05:00:00.000Z'); // Sunday
    expect(new Date(dayAndWeekStart(NOW, NY, 1).weekStart).toISOString()).toBe('2026-12-14T05:00:00.000Z'); // Monday
  });
});

describe('fetchTodoLists with people', () => {
  const page = (results: unknown[]) => new Response(JSON.stringify({ results, next_cursor: null }));

  it('reads collaborators of the shared projects shown, and what was ticked off since the week began', async () => {
    const urls: URL[] = [];
    const fetchImpl = (async (url: URL | string) => {
      const u = new URL(String(url));
      urls.push(u);
      if (u.pathname.endsWith('/projects')) return page([projects[1]]);
      if (u.pathname.endsWith('/sections')) return page([sections[0]]);
      if (u.pathname.endsWith('/tasks')) return page([task('t1', 'home', 'chores', 'Laundry', { responsible_uid: 'u-priya' })]);
      if (u.pathname.endsWith('/collaborators')) return page([{ id: 'u-priya', name: 'Priya', email: 'priya@example.com' }]);
      if (u.pathname.endsWith('/by_completion_date')) {
        return new Response(
          JSON.stringify({ items: [done('d1', 'Dishes', '2026-12-16T14:00:00Z', { completed_by_uid: 'u-priya' })], next_cursor: null }),
        );
      }
      return new Response('nope', { status: 404 });
    }) as typeof fetch;
    const lists = await fetchTodoLists({
      token: FAKE_TOKEN,
      lists: [],
      fetchImpl,
      people: { names: () => names, timeZone: NY, weekStart: 0, now: () => NOW },
    });
    expect(lists[0]!.items[0]).toMatchObject({ title: 'Laundry', for: 'partner' });
    expect(lists[0]!.done).toEqual([{ id: 'd1', title: 'Dishes', by: 'partner', at: '2026-12-16T14:00:00Z' }]);
    const completed = urls.find((u) => u.pathname.endsWith('/by_completion_date'))!;
    expect(completed.searchParams.get('since')).toBe('2026-12-13T05:00:00.000Z');
    expect(urls.some((u) => u.pathname === '/api/v1/projects/home/collaborators')).toBe(true);
  });

  it('still shows the lists when the who-calls fail', async () => {
    const warnings: string[] = [];
    const fetchImpl = (async (url: URL | string) => {
      const u = new URL(String(url));
      if (u.pathname.endsWith('/projects')) return page([projects[1]]);
      if (u.pathname.endsWith('/sections')) return page([sections[0]]);
      if (u.pathname.endsWith('/tasks')) return page([task('t1', 'home', 'chores', 'Laundry')]);
      return new Response('down', { status: 503 });
    }) as typeof fetch;
    const lists = await fetchTodoLists({
      token: FAKE_TOKEN,
      lists: [],
      fetchImpl,
      warn: (m) => warnings.push(m),
      people: { names: () => names, timeZone: NY, weekStart: 0, now: () => NOW },
    });
    expect(lists[0]!.items).toEqual([{ id: 't1', title: 'Laundry' }]);
    expect(lists[0]!.done).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(warnings.join(' ')).not.toContain(FAKE_TOKEN);
  });
});

describe('announcements (new items on the TV)', () => {
  const list = (items: TodoList['items'], name = 'Grocery'): TodoList => ({ id: name, name, items });
  const fresh = '2026-12-16T14:55:00Z';
  const now = Date.parse('2026-12-16T15:00:00Z');

  it('says nothing on the first refresh', () => {
    expect(announcements(null, [list([{ id: 'a', title: 'Milk', by: 'partner', addedAt: fresh }])], names, now)).toEqual([]);
  });

  it('names who added what, grouped by person', () => {
    const before = [list([{ id: 'a', title: 'Milk' }])];
    const after = [
      list([
        { id: 'a', title: 'Milk' },
        { id: 'b', title: 'Avocado', by: 'partner', addedAt: fresh },
        { id: 'c', title: 'Eggs', by: 'partner', addedAt: fresh },
        { id: 'd', title: 'Bread', addedAt: fresh },
      ]),
    ];
    expect(announcements(before, after, names, now)).toEqual([
      { text: 'Priya added Avocado and Eggs', person: 'partner' },
      { text: 'Bread added to Grocery' },
    ]);
  });

  it('skips the phone app’s own items and old items (a refresh after an outage)', () => {
    const before = [list([])];
    const after = [
      list([
        { id: 'p', title: 'Milk', by: 'partner', addedAt: fresh, fromPhone: true },
        { id: 'o', title: 'Old', by: 'partner', addedAt: '2026-12-15T09:00:00Z' },
        { id: 'n', title: 'No date', by: 'partner' },
      ]),
    ];
    expect(announcements(before, after, names, now)).toEqual([]);
  });

  it('shortens a long batch', () => {
    const after = [list(['A', 'B', 'C', 'D'].map((t) => ({ id: t, title: t, by: 'you' as const, addedAt: fresh })))];
    expect(announcements([list([])], after, names, now)).toEqual([{ text: 'Sam added A and 3 more', person: 'you' }]);
  });
});
