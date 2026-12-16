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
import type { TodoList } from '../../shared/types.js';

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
});
const pageSchema = <T extends z.ZodTypeAny>(item: T) => z.object({ results: z.array(item), next_cursor: z.string().nullable().optional() });

export type TodoistProject = z.infer<typeof projectSchema>;
export type TodoistSection = z.infer<typeof sectionSchema>;
export type TodoistTask = z.infer<typeof taskSchema>;

/** Validates the disk cache (our own shape). */
export const todoListsSchema: z.ZodType<TodoList[]> = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    items: z.array(z.object({ id: z.string(), title: z.string() })),
    projectId: z.string().optional(),
    sectionId: z.string().nullable().optional(),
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
): TodoList[] {
  const liveProjects = projects.filter((p) => !p.is_archived && !p.is_deleted).sort((a, b) => a.child_order - b.child_order);
  const liveSections = sections.filter((s) => !s.is_archived && !s.is_deleted).sort((a, b) => a.section_order - b.section_order);
  const open = tasks.filter((t) => !t.checked && !t.is_deleted && !t.parent_id).sort((a, b) => a.child_order - b.child_order);
  const items = (pred: (t: TodoistTask) => boolean) => open.filter(pred).map((t) => ({ id: t.id, title: t.content.trim() }));

  /** A project's lists: one per section, plus its unsectioned items as a list of their own (if there are any). */
  const projectLists = (p: TodoistProject): TodoList[] => {
    const own = liveSections.filter((s) => s.project_id === p.id);
    const loose = items((t) => t.project_id === p.id && !t.section_id);
    const whole = { id: p.id, name: p.name, items: loose, projectId: p.id, sectionId: null };
    if (own.length === 0) return [whole];
    return [
      ...(loose.length ? [whole] : []),
      ...own.map((s) => ({ id: s.id, name: s.name, items: items((t) => t.section_id === s.id), projectId: p.id, sectionId: s.id })),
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
    out.push({
      id: section.id,
      name: section.name,
      items: items((t) => t.section_id === section.id),
      projectId: project.id,
      sectionId: section.id,
    });
  }
  // The same list asked for twice ("Home" and "Home/Grocery") is shown once.
  return out.filter((l, i) => out.findIndex((o) => o.id === l.id) === i);
}

export interface TodoistOptions {
  token: string;
  /** TODOIST_LISTS entries; empty = every shared project. */
  lists: string[];
  fetchImpl?: typeof fetch;
  warn?: (message: string) => void;
}

/** Every page of one collection (GET only). */
async function getAll<T extends z.ZodTypeAny>(path: string, item: T, token: string, fetchImpl: typeof fetch): Promise<z.infer<T>[]> {
  const out: z.infer<T>[] = [];
  let cursor: string | null | undefined = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(API + path);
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
    const body = pageSchema(item).parse(await res.json());
    out.push(...body.results);
    cursor = body.next_cursor;
    if (!cursor) return out;
  }
  throw new Error(`Todoist ${path}: more than ${MAX_PAGES} pages`);
}

export async function fetchTodoLists({ token, lists, fetchImpl = fetch, warn }: TodoistOptions): Promise<TodoList[]> {
  const [projects, sections, tasks] = await Promise.all([
    getAll('/projects', projectSchema, token, fetchImpl),
    getAll('/sections', sectionSchema, token, fetchImpl),
    getAll('/tasks', taskSchema, token, fetchImpl),
  ]);
  return buildLists(projects, sections, tasks, lists, warn);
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
