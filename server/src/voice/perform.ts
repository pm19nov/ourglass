/** Doing what was confirmed: Todoist items and iCloud events, and taking them out again. */
import { firstNames } from '../../../shared/people.js';
import type { Person } from '../../../shared/types.js';
import type { WritableCalendar } from '../calendar/write.js';
import type { NewEvent } from '../../../shared/phone.js';
import type { NewTask } from '../todoist.js';
import type { Action } from './brain.js';

/** Shown under the item in Todoist and in the event's notes. */
export const NOTE = 'Added by Jarvis with Ourglass';

export interface Hands {
  addTask(task: NewTask): Promise<string>;
  closeTask(id: string): Promise<void>;
  reopenTask(id: string): Promise<void>;
  deleteTask(id: string): Promise<void>;
  calendars(): Promise<WritableCalendar[]>;
  createEvent(event: NewEvent, note: string): Promise<string>;
  /** False when it can't be undone any more. */
  undoEvent(uid: string): Promise<boolean>;
  /** Fetch these again and tell the display. */
  refresh(what: { lists: boolean; events: boolean }): void;
}

/** The calendar for a person's event: one named after them, else the family's, else the first (as on the phone). */
export function pickCalendar(calendars: WritableCalendar[], person: Person | null, names: Record<Person, string>): WritableCalendar | null {
  const named = (n: string) => calendars.find((c) => c.name.toLowerCase().includes(n.toLowerCase()));
  const own = person && person !== 'family' ? firstNames(names[person], person).map(named).find(Boolean) : undefined;
  return own ?? named('family') ?? named('home') ?? calendars[0] ?? null;
}

export interface Performed {
  /** Whether each thing was written, in the order of the cards on screen (toCards). */
  saved: boolean[];
  /** Takes out everything that was written. False if any of it is still there. */
  undo: () => Promise<boolean>;
}

/** Does each thing in turn; one that fails doesn't stop the others. */
export async function perform(
  actions: Action[],
  names: Record<Person, string>,
  hands: Hands,
  log: (msg: string) => void,
): Promise<Performed> {
  const undos: (() => Promise<unknown>)[] = [];
  const saved: boolean[] = [];
  const step = async (run: () => Promise<() => Promise<unknown>>) => {
    try {
      undos.push(await run());
      saved.push(true);
    } catch (err) {
      saved.push(false);
      log(`voice: couldn't write something (${(err as Error).name})`);
    }
  };
  for (const a of actions) {
    if (a.type === 'items') {
      for (const content of a.titles) {
        await step(async () => {
          const id = await hands.addTask({
            content,
            projectId: a.list.projectId!,
            sectionId: a.list.sectionId ?? null,
            description: NOTE,
          });
          return () => hands.deleteTask(id);
        });
      }
    } else if (a.type === 'tick') {
      for (const { id } of a.items) {
        await step(async () => {
          await hands.closeTask(id);
          return () => hands.reopenTask(id);
        });
      }
    } else {
      await step(async () => {
        const calendar = pickCalendar(await hands.calendars(), a.person, names);
        if (!calendar) throw new Error('no calendar');
        const uid = await hands.createEvent({ ...a.event, calendarId: calendar.id }, NOTE);
        return async () => {
          if (!(await hands.undoEvent(uid))) throw new Error('too late');
        };
      });
    }
  }
  const touched = { lists: actions.some((a) => a.type !== 'event'), events: actions.some((a) => a.type === 'event') };
  hands.refresh(touched);
  return {
    saved,
    undo: async () => {
      const results = await Promise.allSettled(undos.map((u) => u()));
      hands.refresh(touched);
      return results.every((r) => r.status === 'fulfilled');
    },
  };
}
