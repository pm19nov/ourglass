/**
 * The Family screen and the faces on lists: who each thing belongs to. Pure, so it is tested without a browser.
 *
 * - An event goes to the lane of its calendar's person; a shared (family) calendar's event goes by a "Name:" at the
 *   start of its title or a kid named in it ("Maya's 9-month checkup"); anything else is for everyone.
 * - A list item goes to its owner (Todoist assignee or "Name:"); one about a kid also shows in the kids' lane, with
 *   the face of whoever is doing it.
 */
import { type AgendaItem, eventsOnDay, keepUpcoming, type MealItem, mealsOn } from './agenda.js';
import { firstNames, NAMED_PEOPLE, type NamedPerson, type Names, personInTitle } from './people.js';
import { dateKey } from './time.js';
import type { CalendarEvent, Person, TodoItem, TodoList } from './types.js';

export { itemFace } from './people.js';

/** The person an event belongs to (null = everyone). */
export function eventPerson(event: CalendarEvent, names: Names): NamedPerson | null {
  if (event.person !== 'family') return event.person;
  return personInTitle(event.title, names);
}

export interface LaneTodo {
  id: string;
  listId: string;
  title: string;
  done: boolean;
  /** In the kids' lane: who is doing it (when someone is). */
  doer?: Person;
}

export interface Lane {
  person: NamedPerson;
  events: AgendaItem[];
  /** Events that didn't fit. */
  moreEvents: number;
  todos: LaneTodo[];
  moreTodos: number;
}

export interface FamilyDay {
  lanes: Lane[];
  /** Today's events for everyone (shared calendars, nobody named). */
  everyone: AgendaItem[];
  meals: MealItem[];
  /** Open items nobody has taken, per list: "Grocery 3". */
  open: { listId: string; name: string; count: number }[];
}

export const LANE_EVENTS = 3;
export const LANE_TODOS = 4;

/**
 * Today for each person. A lane is shown for each grown-up and the kids when they have a real name or anything
 * today; at least the two grown-ups' lanes are always there, so the screen keeps its shape.
 */
export function familyDay(
  events: readonly CalendarEvent[],
  lists: readonly TodoList[],
  names: Names,
  now: Date,
  timeZone: string,
): FamilyDay {
  const key = dateKey(now, timeZone);
  const today = eventsOnDay(
    events.filter((e) => e.kind !== 'meal'),
    key,
    timeZone,
    now,
  );
  const byPerson = new Map<NamedPerson | null, AgendaItem[]>();
  for (const item of today) {
    const p = eventPerson(item.event, names);
    byPerson.set(p, [...(byPerson.get(p) ?? []), item]);
  }

  const todosFor = (p: NamedPerson): LaneTodo[] => {
    const out: LaneTodo[] = [];
    for (const list of lists) {
      const mine = (i: Pick<TodoItem, 'for' | 'kids'>) => i.for === p || (p === 'kids' && i.kids === true);
      for (const i of list.items.filter(mine)) {
        out.push({
          id: i.id,
          listId: list.id,
          title: i.title,
          done: false,
          ...(p === 'kids' && i.for && i.for !== 'kids' ? { doer: i.for } : {}),
        });
      }
      for (const d of (list.done ?? []).filter(mine)) {
        out.push({
          id: d.id,
          listId: list.id,
          title: d.title,
          done: true,
          ...(p === 'kids' && (d.by ?? d.for) ? { doer: d.by ?? d.for } : {}),
        });
      }
    }
    // Still to do first, then what's done; each in list order.
    return [...out.filter((t) => !t.done), ...out.filter((t) => t.done)];
  };

  const lanes: Lane[] = NAMED_PEOPLE.map((person) => {
    const items = byPerson.get(person) ?? [];
    const shown = keepUpcoming(items, LANE_EVENTS);
    const todos = todosFor(person);
    return {
      person,
      events: shown,
      moreEvents: items.length - shown.length,
      todos: todos.slice(0, LANE_TODOS),
      moreTodos: Math.max(0, todos.length - LANE_TODOS),
    };
  }).filter((l) => l.person !== 'kids' || firstNames(names.kids, 'kids').length > 0 || l.events.length > 0 || l.todos.length > 0);

  const open = lists
    .map((l) => ({ listId: l.id, name: l.name, count: l.items.filter((i) => !i.for && !i.kids).length }))
    .filter((o) => o.count > 0);

  return { lanes, everyone: byPerson.get(null) ?? [], meals: mealsOn(events, key, timeZone, now), open };
}
