/**
 * The server's side of the ear: starts the listening process, passes on what it hears, and starts it again when it
 * dies (5 s, then longer, up to 5 minutes).
 */
import { type ChildProcess, fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { EarCommand, EarMessage, EarOptions } from './ear-process.js';
import { ensureModels } from './models.js';

export interface EarHandlers {
  onWake: () => void;
  onLevel: (level: number) => void;
  onHeard: (wav: Buffer) => void;
  onNothing: () => void;
  /** The listening process died: whatever was being recorded is lost. */
  onLost: () => void;
}

/** What the assistant needs from the ear (a fake one in tests). */
export interface Ear {
  wait(): void;
  reply(): void;
  pause(): void;
}

export class EarProcess implements Ear {
  private child: ChildProcess | null = null;
  private timer: NodeJS.Timeout | undefined;
  private failures = 0;
  private closed = false;
  private muted: boolean;
  private micStatus = 'starting';

  constructor(
    private readonly opts: {
      modelsDir: string;
      limit: number;
      device: string | null;
      muted: boolean;
      handlers: EarHandlers;
      log: (msg: string) => void;
    },
  ) {
    this.muted = opts.muted;
  }

  start(): this {
    void this.run();
    return this;
  }

  status(): string {
    return this.micStatus;
  }

  wait(): void {
    this.send({ type: 'wait' });
  }
  reply(): void {
    this.send({ type: 'reply' });
  }
  pause(): void {
    this.send({ type: 'pause' });
  }

  mute(muted: boolean): void {
    this.muted = muted;
    if (!muted) this.micStatus = 'starting';
    this.send({ type: 'mute', muted });
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.child?.kill();
  }

  private send(m: EarCommand): void {
    if (this.child?.connected) this.child.send(m);
  }

  private again(why: string): void {
    if (this.closed) return;
    this.micStatus = why;
    const wait = Math.min(300, 5 * 2 ** this.failures++);
    this.opts.log(`voice: ${why} Trying again in ${wait} s.`);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), wait * 1000);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    let models;
    try {
      models = await ensureModels(this.opts.modelsDir);
    } catch (err) {
      return this.again(`Couldn’t get the listening models: ${(err as Error).message}.`);
    }
    if (this.closed) return;
    const options: EarOptions = { models, limit: this.opts.limit, device: this.opts.device };
    // Run from source in development (tsx), from the build otherwise.
    const file = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './ear-process.ts' : './ear-process.js', import.meta.url));
    const { PATH, HOME, LANG } = process.env;
    const child = fork(file, [JSON.stringify(options)], { env: { PATH, HOME, LANG }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    this.child = child;
    const { handlers } = this.opts;
    child.on('message', (raw) => {
      const m = raw as EarMessage;
      if (m.type === 'ready') this.send({ type: 'mute', muted: this.muted });
      else if (m.type === 'mic') {
        this.micStatus = m.status;
        if (m.status === 'ok') this.failures = 0;
        this.opts.log(m.status === 'ok' ? 'voice: listening for "Jarvis"' : `voice: ${m.status}`);
        if (m.status !== 'ok') handlers.onLost();
      } else if (m.type === 'wake') {
        this.opts.log(`voice: heard the name (${m.score.toFixed(2)})`);
        handlers.onWake();
      } else if (m.type === 'level') handlers.onLevel(m.level);
      else if (m.type === 'heard') handlers.onHeard(Buffer.from(m.wav, 'base64'));
      else handlers.onNothing();
    });
    let ended = false;
    const end = (why: string) => {
      if (ended) return;
      ended = true;
      this.child = null;
      if (this.closed) return;
      handlers.onLost();
      this.again(why);
    };
    child.once('error', (err) => end(`The listening process couldn’t start (${err.message}).`));
    child.once('exit', (code) => end(`The listening process stopped (${code ?? 'killed'}).`));
  }
}
