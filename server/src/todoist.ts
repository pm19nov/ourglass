/**
 * Todoist client: the household's shared lists (groceries, chores) for the Home screen.
 *
 * Read-only by design: only GET requests, to Todoist's API v1. Items are ticked off in the Todoist app and simply
 * disappear from the display. Each section of a chosen project becomes one list ("Home" → Grocery, Chores); a
 * project without sections is one list. Subtasks are left out.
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
  z.object({ id: z.string(), name: z.string(), items: z.array(z.object({ id: z.string(), title: z.string() })) }),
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
    if (own.length === 0) return [{ id: p.id, name: p.name, items: loose }];
    return [
      ...(loose.length ? [{ id: p.id, name: p.name, items: loose }] : []),
      ...own.map((s) => ({ id: s.id, name: s.name, items: items((t) => t.section_id === s.id) })),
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
    out.push({ id: section.id, name: section.name, items: items((t) => t.section_id === section.id) });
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
