/**
 * How many requests went to the speech service today, and whether the microphone is switched off. Kept in one small
 * file, so neither a restart nor a crash forgets that someone muted it.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

const schema = z.object({ day: z.string(), used: z.number().int().min(0), muted: z.boolean() });

export class VoiceStore {
  private state = { day: '', used: 0, muted: false };
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: string,
    /** Today, household time (YYYY-MM-DD). */
    private readonly today: () => string,
    private readonly limit: number,
  ) {}

  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch {
      return; // first start
    }
    try {
      this.state = schema.parse(JSON.parse(raw));
    } catch {
      // Damaged: nobody can say whether the microphone was off, so it stays off until switched on again.
      this.state = { day: '', used: 0, muted: true };
    }
  }

  get muted(): boolean {
    return this.state.muted;
  }

  used(): number {
    return this.state.day === this.today() ? this.state.used : 0;
  }

  /** Counts one request. False (and nothing counted) when today's limit is reached. */
  take(): boolean {
    const used = this.used();
    if (used >= this.limit) return false;
    this.state = { ...this.state, day: this.today(), used: used + 1 };
    void this.save().catch(() => {});
    return true;
  }

  async mute(muted: boolean): Promise<void> {
    this.state = { ...this.state, muted };
    await this.save();
  }

  private save(): Promise<void> {
    const write = this.chain.then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeFile(`${this.file}.tmp`, JSON.stringify(this.state), { mode: 0o600 });
      await rename(`${this.file}.tmp`, this.file);
    });
    this.chain = write.catch(() => {});
    return write;
  }
}
