/**
 * The tick log: who ticked a list item off from a phone.
 *
 * The phone app ticks items off in Todoist with the household's one token, so Todoist credits that token's owner
 * whoever pressed the button. This small file remembers the real person per task, for the TV's "done by" faces.
 * Nothing else is kept: at most MAX_TICKS entries, none older than KEEP_DAYS. Todoist stays the one list.
 */
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { PEOPLE, type Person } from '../../shared/types.js';

export const MAX_TICKS = 500;
export const KEEP_DAYS = 14;

const tickSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  person: z.enum(PEOPLE as [Person, ...Person[]]),
  at: z.number(),
});
type Tick = z.infer<typeof tickSchema>;

export class TickLog {
  private ticks: Tick[] = [];
  private loaded = false;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      // A damaged file only loses who ticked what: start empty rather than refuse to start.
      this.ticks = z
        .array(tickSchema)
        .catch([])
        .parse(JSON.parse(await readFile(this.file, 'utf8')));
    } catch {
      this.ticks = [];
    }
    this.prune();
  }

  /** Who ticked each task off (the newest tick wins). */
  map(): Map<string, Person> {
    this.prune();
    return new Map(this.ticks.map((t) => [t.id, t.person]));
  }

  record(id: string, person: Person): Promise<void> {
    return this.change(() => {
      this.ticks = [...this.ticks.filter((t) => t.id !== id), { id, person, at: this.now() }];
    });
  }

  /** Undo of a tick: the item is open again. */
  forget(id: string): Promise<void> {
    return this.change(() => {
      this.ticks = this.ticks.filter((t) => t.id !== id);
    });
  }

  private prune(): void {
    const oldest = this.now() - KEEP_DAYS * 86_400_000;
    this.ticks = this.ticks.filter((t) => t.at >= oldest).slice(-MAX_TICKS);
  }

  private change(edit: () => void): Promise<void> {
    const run = this.chain.then(async () => {
      await this.load();
      edit();
      this.prune();
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, JSON.stringify(this.ticks), { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, this.file);
    });
    this.chain = run.catch(() => {});
    return run;
  }
}
