/**
 * The server's side of the mouth: starts the speaking process, hands it sentences, and starts it again when it dies.
 * Speech is an extra: whatever goes wrong here, the words are on the screen and the conversation goes on.
 */
import { type ChildProcess, fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { MouthCommand, MouthMessage, MouthOptions } from './mouth-process.js';

/** What the assistant needs from the mouth (a fake one in tests). */
export interface Mouth {
  /** True when it would speak now: it's ready, and it isn't night. */
  able(): boolean;
  /** Resolves when it has been said, was stopped, or couldn't be. Never rejects. */
  say(text: string): Promise<void>;
  stop(): void;
}

/** The longest answer takes about 20 s to say; beyond this the process hangs. */
const SAY_MS = 40_000;

export interface QuietHours {
  from: number;
  to: number;
}
/** Minutes of the day, household time; `from` may be later than `to` (over midnight). */
export const isQuiet = (q: QuietHours | null, now: number): boolean =>
  !!q && (q.from <= q.to ? now >= q.from && now < q.to : now >= q.from || now < q.to);

export class MouthProcess implements Mouth {
  private child: ChildProcess | null = null;
  private timer: NodeJS.Timeout | undefined;
  private failures = 0;
  private closed = false;
  private ready = false;
  private problem = '';
  private id = 0;
  private saying: { id: number; done: () => void } | null = null;

  constructor(
    private readonly opts: MouthOptions & {
      /** True during quiet hours. */
      quiet: () => boolean;
      onLevel: (level: number) => void;
      log: (msg: string) => void;
      /** The process to run (tests). */
      file?: string;
    },
  ) {}

  start(): this {
    this.run();
    return this;
  }

  status(): string {
    return this.problem || (!this.ready ? 'starting' : this.opts.quiet() ? 'quiet' : 'ok');
  }

  able(): boolean {
    return this.ready && !this.opts.quiet();
  }

  say(text: string): Promise<void> {
    this.finish();
    if (!this.able()) return Promise.resolve();
    const id = ++this.id;
    return new Promise((resolve) => {
      const hang = setTimeout(() => this.child?.kill('SIGKILL'), SAY_MS);
      this.saying = {
        id,
        done: () => {
          clearTimeout(hang);
          resolve();
        },
      };
      this.send({ type: 'say', id, text });
    });
  }

  stop(): void {
    if (!this.saying) return;
    this.send({ type: 'stop' });
    this.finish();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.child?.kill();
    this.finish();
  }

  private finish(): void {
    const { saying } = this;
    this.saying = null;
    saying?.done();
  }

  private send(m: MouthCommand): void {
    if (this.child?.connected) this.child.send(m);
  }

  private run(): void {
    if (this.closed) return;
    const { modelsDir, device, often, log } = this.opts;
    const options: MouthOptions = { modelsDir, device, often };
    // Run from source in development (tsx), from the build otherwise.
    const file =
      this.opts.file ??
      fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './mouth-process.ts' : './mouth-process.js', import.meta.url));
    const { PATH, HOME, LANG } = process.env;
    const child = fork(file, [JSON.stringify(options)], { env: { PATH, HOME, LANG }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    this.child = child;
    let why = '';
    child.on('message', (raw) => {
      const m = raw as MouthMessage;
      if (m.type === 'ready') {
        this.ready = true;
        this.problem = '';
        log('voice: ready to speak');
      } else if (m.type === 'level') {
        if (this.saying) this.opts.onLevel(m.level);
      } else if (m.type === 'broken') why = m.why;
      else {
        // Not heard (the TV is off, say): that says nothing about the next time.
        const problem = m.problem ? `Couldn’t speak: ${m.problem}` : '';
        if (problem && problem !== this.problem) log(`voice: ${problem}`);
        this.problem = problem;
        if (m.firstMs !== undefined) log(`voice: spoke after ${(m.firstMs / 1000).toFixed(1)} s`);
        if (!problem) this.failures = 0;
        if (this.saying?.id === m.id) this.finish();
      }
    });
    let ended = false;
    const end = (reason: string) => {
      if (ended) return;
      ended = true;
      this.child = null;
      this.ready = false;
      this.finish();
      if (this.closed) return;
      this.problem = `Can’t speak: ${why || reason}`;
      const wait = Math.min(600, 10 * 2 ** this.failures++);
      log(`voice: ${this.problem}. Trying again in ${wait} s.`);
      this.timer = setTimeout(() => this.run(), wait * 1000);
      this.timer.unref();
    };
    child.once('error', (err) => end(err.message));
    child.once('exit', (code) => end(`the speaking process stopped (${code ?? 'killed'})`));
  }
}
