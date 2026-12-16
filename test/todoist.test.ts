import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../server/src/config.js';
import type { TodoList } from '../shared/types.js';
import {
  buildLists,
  fetchTodoLists,
  normaliseName,
  type TodoistProject,
  type TodoistSection,
  type TodoistTask,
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
