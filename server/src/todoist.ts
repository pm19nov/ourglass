/**
 * Todoist client: the household's shared lists (groceries, chores) for the Home screen.
 *
 * The display only reads (GET). The phone app also writes, through addTask/closeTask/reopenTask below: adding an
 * item, ticking it off, and undoing that. Each section of a chosen project becomes one list ("Home" → Grocery,
 * Chores); a project without sections is one list. Subtasks are left out.
 *
 * The API token is a secret: it is sent only in the Authorization header and never logged or put in an error.
 */
import { z } from 'zod';
import { mentionsKids, type Names, ourglassAuthor, personByName, prefixPerson } from '../../shared/people.js';
import { addDays, dateKey, startOfDay, weekday } from '../../shared/time.js';
import type { DoneItem, Person, TodoItem, TodoList, WeekStart } from '../../shared/types.js';

const API = 'https://api.todoist.com/api/v1';
/** A household's lists are small; this only stops a runaway cursor from paging forever. */
const MAX_PAGES = 25;

const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  is_shared: z.boolean().optional().default(false),
  is_archived: z.boolean().optional().default(false),
  is_deleted: z.boolean().optional().default(false),
  inbox_project: z.boolean().optional().default(false),
  child_order: z.number().optional().default(0),
});
const sectionSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  name: z.string(),
  section_order: z.number().optional().default(0),
  is_archived: z.boolean().optional().default(false),
  is_deleted: z.boolean().optional().default(false),
});
const taskSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  section_id: z.string().nullable().optional().default(null),
  parent_id: z.string().nullable().optional().default(null),
  content: z.string(),
  child_order: z.number().optional().default(0),
  checked: z.boolean().optional().default(false),
  is_deleted: z.boolean().optional().default(false),
  // Who and when (read for the faces on the TV; all optional, so an older response still parses).
  added_by_uid: z.string().nullable().optional().default(null),
  responsible_uid: z.string().nullable().optional().default(null),
  added_at: z.string().nullable().optional().default(null),
  description: z.string().nullable().optional().default(null),
});
/** A task ticked off (`/tasks/completed/by_completion_date`). */
const completedSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  section_id: z.string().nullable().optional().default(null),
  parent_id: z.string().nullable().optional().default(null),
  content: z.string(),
  completed_at: z.string(),
  completed_by_uid: z.string().nullable().optional().default(null),
  responsible_uid: z.string().nullable().optional().default(null),
});
const collaboratorSchema = z.object({ id: z.string(), name: z.string() });
const pageSchema = <T extends z.ZodTypeAny>(item: T) => z.object({ results: z.array(item), next_cursor: z.string().nullable().optional() });

export type TodoistProject = z.infer<typeof projectSchema>;
export type TodoistSection = z.infer<typeof sectionSchema>;
export type TodoistTask = z.infer<typeof taskSchema>;
export type TodoistCompleted = z.infer<typeof completedSchema>;

const personSchema = z.enum(['you', 'partner', 'kids', 'family']);

/** Validates the disk cache (our own shape). */
export const todoListsSchema: z.ZodType<TodoList[]> = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    items: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        by: personSchema.optional(),
        for: personSchema.optional(),
        kids: z.boolean().optional(),
        addedAt: z.string().optional(),
        fromPhone: z.boolean().optional(),
      }),
    ),
    projectId: z.string().optional(),
    sectionId: z.string().nullable().optional(),
    done: z
      .array(
        z.object({
          id: z.string(),
          title: z.string(),
          by: personSchema.optional(),
          for: personSchema.optional(),
          kids: z.boolean().optional(),
          at: z.string(),
        }),
      )
      .optional(),
    doneThisWeek: z.number().optional(),
  }),
);

/** "Home 🏡" and "home" are the same list: compare letters and digits only, any case. */
export const normaliseName = (name: string) =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Builds the lists to show. `wanted` holds TODOIST_LISTS entries: "Home" (every section of the project) or
 * "Home/Grocery" (one section), in the order they should appear. Empty = every shared project, in Todoist's order.
 * Entries that match nothing are reported through `warn` and skipped, so one typo never hides the other lists.
 */
export function buildLists(
  projects: TodoistProject[],
  sections: TodoistSection[],
  tasks: TodoistTask[],
  wanted: string[],
  warn: (message: string) => void = () => {},
  who?: Who,
): TodoList[] {
  const liveProjects = projects.filter((p) => !p.is_archived && !p.is_deleted).sort((a, b) => a.child_order - b.child_order);
  const liveSections = sections.filter((s) => !s.is_archived && !s.is_deleted).sort((a, b) => a.section_order - b.section_order);
  const open = tasks.filter((t) => !t.checked && !t.is_deleted && !t.parent_id).sort((a, b) => a.child_order - b.child_order);
  const finished = (who?.completed ?? []).filter((t) => !t.parent_id).sort((a, b) => b.completed_at.localeCompare(a.completed_at));
  const items = (pred: (t: { project_id: string; section_id: string | null }) => boolean) =>
    open.filter(pred).map((t) => (who ? itemWithWho(t, who) : { id: t.id, title: t.content.trim() }));
  /** Today's done items and the week's count, for one list (only when who is known). */
  const doneOf = (pred: (t: { project_id: string; section_id: string | null }) => boolean) => {
    if (!who) return {};
    const mine = finished.filter(pred);
    const today = mine.filter((t) => Date.parse(t.completed_at) >= who.todayStart);
    return {
      done: today.map((t) => doneWithWho(t, who)),
      doneThisWeek: mine.filter((t) => Date.parse(t.completed_at) >= who.weekStart).length,
    };
  };

  /** A project's lists: one per section, plus its unsectioned items as a list of their own (if there are any). */
  const projectLists = (p: TodoistProject): TodoList[] => {
    const own = liveSections.filter((s) => s.project_id === p.id);
    const isLoose = (t: { project_id: string; section_id: string | null }) => t.project_id === p.id && !t.section_id;
    const loose = items(isLoose);
    const whole = { id: p.id, name: p.name, items: loose, projectId: p.id, sectionId: null, ...doneOf(isLoose) };
    if (own.length === 0) return [whole];
    return [
      ...(loose.length ? [whole] : []),
      ...own.map((s) => {
        const inSection = (t: { section_id: string | null }) => t.section_id === s.id;
        return { id: s.id, name: s.name, items: items(inSection), projectId: p.id, sectionId: s.id, ...doneOf(inSection) };
      }),
    ];
  };

  if (wanted.length === 0) return liveProjects.filter((p) => p.is_shared && !p.inbox_project).flatMap(projectLists);

  const out: TodoList[] = [];
  for (const entry of wanted) {
    const [projectName, sectionName] = entry.split('/', 2).map((s) => s.trim());
    const project = liveProjects.find((p) => normaliseName(p.name) === normaliseName(projectName ?? ''));
    if (!project) {
      warn(`Todoist: no project named "${projectName}" (TODOIST_LISTS)`);
      continue;
    }
    if (!sectionName) {
      out.push(...projectLists(project));
      continue;
    }
    const section = liveSections.find((s) => s.project_id === project.id && normaliseName(s.name) === normaliseName(sectionName));
    if (!section) {
      warn(`Todoist: no section "${sectionName}" in "${project.name}" (TODOIST_LISTS)`);
      continue;
    }
    const inSection = (t: { section_id: string | null }) => t.section_id === section.id;
    out.push({
      id: section.id,
      name: section.name,
      items: items(inSection),
      projectId: project.id,
      sectionId: section.id,
      ...doneOf(inSection),
    });
  }
  // The same list asked for twice ("Home" and "Home/Grocery") is shown once.
  return out.filter((l, i) => out.findIndex((o) => o.id === l.id) === i);
}

// ---------- Who (faces on the TV) ----------

/** What buildLists needs to say who added, owns and ticked off each item. */
export interface Who {
  names: Names;
  /** Todoist user id → the name Todoist knows them by (the shown projects' collaborators). */
  users: Map<string, string>;
  /** Ticked off since the week began. */
  completed: TodoistCompleted[];
  /** Task id → who ticked it off from a phone (the tick log): Todoist only knows the token's owner did. */
  ticks: Map<string, Person>;
  /** Start of today and of this week (ms), in the household's time zone. */
  todayStart: number;
  weekStart: number;
}

const userPerson = (uid: string | null, who: Who): Person | undefined => {
  const name = uid ? who.users.get(uid) : undefined;
  return (name && personByName(name, who.names)) || undefined;
};

/**
 * One open item with its people. Added by: the phone app's note, else Todoist's own record. For: the assignee, else a
 * "Name:" prefix (dropped from the title, since the face says it). About the kids: one of them is named in it.
 */
/** The default names the phone app writes before anyone is named: "Added by You with Ourglass". */
function placeholderPerson(name: string): 'you' | 'partner' | null {
  const n = name.trim().toLowerCase();
  return n === 'you' ? 'you' : n === 'partner' ? 'partner' : null;
}

export function itemWithWho(t: TodoistTask, who: Who): TodoItem {
  const content = t.content.trim();
  const prefix = prefixPerson(content, who.names);
  const author = ourglassAuthor(t.description);
  // Added through the phone app: Todoist credits the token's owner, so the note says who. A note from before the
  // person was named ("You", "Partner") still says which of them it was; one naming nobody we know (an old
  // nickname) falls back to Todoist's record.
  const fromNote = author === null ? null : (personByName(author, who.names) ?? placeholderPerson(author));
  const by = fromNote ?? userPerson(t.added_by_uid, who);
  const owner = userPerson(t.responsible_uid, who) ?? prefix?.person;
  return {
    id: t.id,
    title: prefix?.rest ?? content,
    ...(by ? { by } : {}),
    ...(owner ? { for: owner } : {}),
    ...(mentionsKids(content, who.names) ? { kids: true } : {}),
    ...(t.added_at ? { addedAt: t.added_at } : {}),
    ...(author !== null ? { fromPhone: true } : {}),
  };
}

/** How recent an item must be to be announced: a refresh after an outage doesn't announce the whole backlog. */
export const ANNOUNCE_WITHIN_MS = 15 * 60_000;

/**
 * What to say on the TV about items that are new since the last refresh: "Priya added Avocado and Milk".
 * Nothing on the first refresh, for items the phone app added (it already said so), or for old items.
 */
export function announcements(
  previous: TodoList[] | null,
  next: TodoList[],
  names: Names,
  now: number,
): { text: string; person?: Person }[] {
  if (!previous) return [];
  const known = new Set(previous.flatMap((l) => l.items.map((i) => i.id)));
  const byPerson = new Map<Person | undefined, { titles: string[]; list: string }>();
  for (const list of next) {
    for (const item of list.items) {
      if (known.has(item.id) || item.fromPhone) continue;
      const age = item.addedAt ? now - Date.parse(item.addedAt) : Number.POSITIVE_INFINITY;
      if (!(age < ANNOUNCE_WITHIN_MS)) continue;
      const group = byPerson.get(item.by) ?? { titles: [], list: list.name };
      group.titles.push(item.title);
      byPerson.set(item.by, group);
    }
  }
  return [...byPerson].map(([person, { titles, list }]) => {
    const what =
      titles.length === 1
        ? titles[0]!
        : titles.length === 2
          ? `${titles[0]} and ${titles[1]}`
          : `${titles[0]} and ${titles.length - 1} more`;
    const name = person ? names[person] : '';
    return person && name ? { text: `${name} added ${what}`, person } : { text: `${what} added to ${list}` };
  });
}

export function doneWithWho(t: TodoistCompleted, who: Who): DoneItem {
  const content = t.content.trim();
  const prefix = prefixPerson(content, who.names);
  const by = who.ticks.get(t.id) ?? userPerson(t.completed_by_uid, who);
  const owner = userPerson(t.responsible_uid, who) ?? prefix?.person;
  return {
    id: t.id,
    title: prefix?.rest ?? content,
    ...(by ? { by } : {}),
    ...(owner ? { for: owner } : {}),
    ...(mentionsKids(content, who.names) ? { kids: true } : {}),
    at: t.completed_at,
  };
}

/** Start of today and of the week (WEEK_START), in the household zone. */
export function dayAndWeekStart(now: Date, timeZone: string, weekStart: WeekStart): { todayStart: number; weekStart: number } {
  const today = dateKey(now, timeZone);
  const back = (weekday(today) - weekStart + 7) % 7;
  return { todayStart: startOfDay(today, timeZone).getTime(), weekStart: startOfDay(addDays(today, -back), timeZone).getTime() };
}

export interface TodoistOptions {
  token: string;
  /** TODOIST_LISTS entries; empty = every shared project. */
  lists: string[];
  fetchImpl?: typeof fetch;
  warn?: (message: string) => void;
  /** With these, items say who added, owns and ticked them off (and the lists carry today's done items). */
  people?: {
    names: () => Names;
    timeZone: string;
    weekStart: WeekStart;
    ticks?: () => Map<string, Person>;
    now?: () => Date;
  };
}

/** Every page of one collection (GET only). */
async function getAll<T extends z.ZodTypeAny>(
  path: string,
  item: T,
  token: string,
  fetchImpl: typeof fetch,
  query: Record<string, string> = {},
): Promise<z.infer<T>[]> {
  const out: z.infer<T>[] = [];
  let cursor: string | null | undefined = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    url.searchParams.set('limit', '200');
    if (cursor) url.searchParams.set('cursor', cursor);
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Todoist rejected the API token (HTTP ${res.status}): check TODOIST_API_TOKEN`);
    }
    if (!res.ok) throw new Error(`Todoist ${path} responded ${res.status}`);
    const json = (await res.json()) as Record<string, unknown>;
    // The completed-items endpoint calls its list `items`; every other one `results`.
    const body = pageSchema(item).parse(path.startsWith('/tasks/completed') && json.items ? { ...json, results: json.items } : json);
    out.push(...body.results);
    cursor = body.next_cursor;
    if (!cursor) return out;
  }
  throw new Error(`Todoist ${path}: more than ${MAX_PAGES} pages`);
}

export async function fetchTodoLists({ token, lists, fetchImpl = fetch, warn, people }: TodoistOptions): Promise<TodoList[]> {
  const [projects, sections, tasks] = await Promise.all([
    getAll('/projects', projectSchema, token, fetchImpl),
    getAll('/sections', sectionSchema, token, fetchImpl),
    getAll('/tasks', taskSchema, token, fetchImpl),
  ]);
  if (!people) return buildLists(projects, sections, tasks, lists, warn);

  const shown = buildLists(projects, sections, tasks, lists);
  const now = people.now?.() ?? new Date();
  const starts = dayAndWeekStart(now, people.timeZone, people.weekStart);
  // Who is who: only shared projects have collaborators. Done items: since the week began. Neither may cost the
  // lists themselves, so a failure here is logged and the lists show without faces or done items.
  const sharedIds = [...new Set(shown.map((l) => l.projectId))].filter((id) => projects.find((p) => p.id === id)?.is_shared);
  const [users, completed] = await Promise.all([
    Promise.all(sharedIds.map((id) => getAll(`/projects/${id}/collaborators`, collaboratorSchema, token, fetchImpl)))
      .then((all) => new Map(all.flat().map((u) => [u.id, u.name])))
      .catch((err: Error) => {
        warn?.(`Todoist: couldn't read who shares the lists (${err.message})`);
        return new Map<string, string>();
      }),
    getAll('/tasks/completed/by_completion_date', completedSchema, token, fetchImpl, {
      since: new Date(starts.weekStart).toISOString(),
      until: now.toISOString(),
    }).catch((err: Error) => {
      warn?.(`Todoist: couldn't read what was ticked off (${err.message})`);
      return [] as TodoistCompleted[];
    }),
  ]);
  const who: Who = { names: people.names(), users, completed, ticks: people.ticks?.() ?? new Map(), ...starts };
  return buildLists(projects, sections, tasks, lists, warn, who);
}

// ---------- Writes (the phone app) ----------

/** Todoist ids are short alphanumeric strings; anything else never reaches a URL. */
const TODOIST_ID = /^[A-Za-z0-9_-]{1,64}$/;

async function post(path: string, token: string, body: unknown, fetchImpl: typeof fetch): Promise<Response> {
  const res = await fetchImpl(API + path, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Todoist rejected the API token (HTTP ${res.status}): check TODOIST_API_TOKEN`);
  }
  if (!res.ok) throw new Error(`Todoist ${path.replace(/\/[A-Za-z0-9_-]+\//, '/…/')} responded ${res.status}`);
  return res;
}

export interface NewTask {
  content: string;
  projectId: string;
  sectionId: string | null;
  /** Shown under the item in Todoist, e.g. "Added by Riya with Ourglass". */
  description?: string;
}

/** Adds one item to a list. Returns the new task's id. */
export async function addTask(token: string, task: NewTask, fetchImpl: typeof fetch = fetch): Promise<string> {
  if (!TODOIST_ID.test(task.projectId) || (task.sectionId !== null && !TODOIST_ID.test(task.sectionId))) {
    throw new Error('Todoist: invalid list id');
  }
  const content = task.content.trim();
  if (!content || content.length > 500) throw new Error('Todoist: an item needs 1 to 500 characters');
  const res = await post(
    '/tasks',
    token,
    {
      content,
      project_id: task.projectId,
      ...(task.sectionId ? { section_id: task.sectionId } : {}),
      ...(task.description ? { description: task.description } : {}),
    },
    fetchImpl,
  );
  return z.object({ id: z.string() }).parse(await res.json()).id;
}

/** Ticks an item off. */
export async function closeTask(token: string, id: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!TODOIST_ID.test(id)) throw new Error('Todoist: invalid item id');
  await post(`/tasks/${id}/close`, token, undefined, fetchImpl);
}

/** Undoes closeTask. */
export async function reopenTask(token: string, id: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!TODOIST_ID.test(id)) throw new Error('Todoist: invalid item id');
  await post(`/tasks/${id}/reopen`, token, undefined, fetchImpl);
}

/** Removes an item outright (Undo of an add). */
export async function deleteTask(token: string, id: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (!TODOIST_ID.test(id)) throw new Error('Todoist: invalid item id');
  const res = await fetchImpl(`${API}/tasks/${id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401 || res.status === 403) throw new Error(`Todoist rejected the API token (HTTP ${res.status})`);
  if (!res.ok && res.status !== 404) throw new Error(`Todoist delete responded ${res.status}`);
}
