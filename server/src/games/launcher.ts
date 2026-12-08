/**
 * Starting and stopping games. Each game runs as its own systemd user unit (`ourglass-game.service`, made on the fly
 * with systemd-run), not as a child of the server:
 * - it has its own memory ceiling, so a game can never starve the server or the browser (and the server's own
 *   ceiling isn't shared with it);
 * - it survives a server restart (a deploy, a crash): the server finds it running again (`recover`) and carries on;
 * - stopping it is `systemctl stop`, a SIGTERM, on which RetroArch writes the resume point and exits (~150 ms on a
 *   Pi 4), then systemd kills whatever is left after 10 s.
 *
 * While a game runs, the launcher checks every couple of seconds whether it is still running (so the display comes
 * back as soon as it ends), whether any controller is still connected (none for 2 minutes ends the game) and whether
 * anyone is using one (nobody for 20 minutes ends it too: a PlayStation controller never switches itself off). So a
 * display left on a game goes back to the calendar by itself, with the game's resume point saved.
 *
 * It also checks that the game is still alive: RetroArch's main thread must keep using CPU (GAME_HANG_MS). A frozen
 * one is killed straight away (it would ignore a SIGTERM and hold the TV for the 10 s stop timeout), and the shelf
 * says so. There's no resume point to save from a frozen game; the one from the time before is kept.
 */
import { execFile } from 'node:child_process';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type GameEndReason,
  type GameSession,
  type GamesState,
  GAME_HANG_CPU_MS,
  shouldEndForHang,
  shouldEndForIdle,
  shouldEndForNoController,
  systemById,
} from '../../../shared/games.js';
import type { InputActivity } from './activity.js';
import type { GameLibrary } from './library.js';
import { corePath, type RetroArchPaths, retroarchConfig } from './retroarch.js';

export const GAME_UNIT = 'ourglass-game.service';

export type UnitState = 'running' | 'stopped' | 'failed';

/** systemd, behind an interface so the launcher is tested without one. */
export interface UnitRunner {
  start(unit: string, description: string, command: string[], limits: { memoryMaxMb: number }): Promise<void>;
  state(unit: string): Promise<UnitState>;
  stop(unit: string): Promise<void>;
  /** Ends the unit at once (SIGKILL): for a frozen game, which would ignore a stop. */
  kill(unit: string): Promise<void>;
  /** CPU time used so far by the unit's main thread, in ms; null when it can't be read (no such unit, not Linux). */
  mainThreadCpuMs(unit: string): Promise<number | null>;
  /** Forgets a failed unit, so the name can be used again. */
  reset(unit: string): Promise<void>;
}

/**
 * CPU time (user + system) in ms from a /proc/<pid>/task/<tid>/stat line. Its fields 14 and 15 count clock ticks,
 * 100 a second on Linux (USER_HZ). The thread's name (field 2) may hold spaces and brackets, so fields are counted
 * from the last ")".
 */
export function threadCpuMs(stat: string, ticksPerSecond = 100): number | null {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  // fields[0] is field 3 (state), so utime (14) and stime (15) are fields[11] and fields[12].
  const utime = Number(fields[11]);
  const stime = Number(fields[12]);
  if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
  return ((utime + stime) * 1000) / ticksPerSecond;
}

const run = (cmd: string, args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { timeout: 20_000, encoding: 'utf8' }, (err, out, errOut) =>
      err ? reject(new Error((errOut || err.message).trim())) : resolve(out),
    ),
  );

export const systemdRunner: UnitRunner = {
  async start(unit, description, command, { memoryMaxMb }) {
    await run('systemd-run', [
      '--user',
      `--unit=${unit}`,
      `--description=${description}`,
      // Hard ceiling, and a softer one before it where the kernel reclaims memory first.
      `--property=MemoryMax=${memoryMaxMb}M`,
      `--property=MemoryHigh=${Math.round(memoryMaxMb * 0.8)}M`,
      '--property=TimeoutStopSec=10',
      '--property=KillMode=mixed',
      '--quiet',
      '--',
      ...command,
    ]);
  },
  async state(unit) {
    // A unit that has gone (a clean exit is unloaded at once) shows as inactive.
    const out = await run('systemctl', ['--user', 'show', unit, '--property=ActiveState', '--value']);
    const s = out.trim();
    if (s === 'failed') return 'failed';
    return s === 'active' || s === 'activating' || s === 'deactivating' || s === 'reloading' ? 'running' : 'stopped';
  },
  async stop(unit) {
    await run('systemctl', ['--user', 'stop', unit]);
  },
  async kill(unit) {
    await run('systemctl', ['--user', 'kill', '--signal=SIGKILL', unit]);
  },
  async mainThreadCpuMs(unit) {
    const pid = Number((await run('systemctl', ['--user', 'show', unit, '--property=MainPID', '--value'])).trim());
    if (!Number.isInteger(pid) || pid <= 0) return null;
    // The main thread only (its task has the process's id): RetroArch's other threads (sound) may keep running
    // while the one that draws the game is stuck.
    const stat = await readFile(`/proc/${pid}/task/${pid}/stat`, 'utf8').catch(() => null);
    return stat === null ? null : threadCpuMs(stat);
  },
  async reset(unit) {
    await run('systemctl', ['--user', 'reset-failed', unit]).catch(() => {});
  },
};

export interface LauncherOptions {
  library: Pick<GameLibrary, 'get'>;
  runner?: UnitRunner;
  paths: RetroArchPaths;
  /** The ALSA device for the TV (GAMES_AUDIO_DEVICE, or found from the HDMI port in use). */
  audioDevice: () => Promise<string>;
  controllerConnected: () => Promise<boolean>;
  /** Whether the controllers are being used (JoystickActivity); without it a game never ends for being idle. */
  activity?: InputActivity;
  /** Where the RetroArch configuration and the running session are written. */
  stateDir: string;
  memoryMaxMb?: number;
  pollMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export class GameBusyError extends Error {}
export class GameNotFoundError extends Error {}
/** The console's core isn't installed (GAMES=on was set after installing: run the installer again). */
export class CoreMissingError extends Error {}

interface Playing extends GameSession {
  lastControllerAt: number;
  lastInputAt: number;
  /** The main thread's CPU time when it last made progress (null: not known yet), and when that was. */
  progressCpuMs: number | null;
  lastProgressAt: number;
}

export class GameLauncher {
  private playing: Playing | null = null;
  private ended: GamesState['ended'] = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopping: GameEndReason | null = null;
  private starting = false;
  /** The check under way, so the timer and stop() never run two at once (and never finish a game twice). */
  private checking: Promise<void> | null = null;
  private readonly runner: UnitRunner;

  constructor(private readonly opts: LauncherOptions) {
    this.runner = opts.runner ?? systemdRunner;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private get sessionFile(): string {
    return path.join(this.opts.stateDir, 'session.json');
  }

  status(): Pick<GamesState, 'playing' | 'ended'> {
    const p = this.playing;
    return { playing: p ? { id: p.id, title: p.title, startedAt: p.startedAt } : null, ended: this.ended };
  }

  /** Whether a game is on the TV (the watchdog and the TV schedule leave the screen alone meanwhile). */
  busy(): boolean {
    return this.playing !== null || this.starting;
  }

  /** After the server starts: a game still running from before (the server restarted under it) is picked up again. */
  async recover(): Promise<void> {
    let state: UnitState;
    try {
      state = await this.runner.state(GAME_UNIT);
    } catch {
      return; // no systemd here
    }
    if (state === 'failed') await this.runner.reset(GAME_UNIT);
    if (state !== 'running') {
      await rm(this.sessionFile, { force: true });
      return;
    }
    const saved = await readFile(this.sessionFile, 'utf8').then(
      (s) => JSON.parse(s) as GameSession,
      () => null,
    );
    this.playing = {
      id: saved?.id ?? 'unknown',
      title: saved?.title ?? 'Game',
      startedAt: saved?.startedAt ?? new Date(this.now()).toISOString(),
      lastControllerAt: this.now(),
      lastInputAt: this.now(),
      progressCpuMs: null,
      lastProgressAt: this.now(),
    };
    this.opts.log?.(`games: "${this.playing.title}" is still running`);
    this.schedule();
  }

  async play(id: string): Promise<GameSession> {
    if (this.busy()) throw new GameBusyError(`"${this.playing?.title ?? 'a game'}" is already playing`);
    // Taken before the first await: a second request arriving meanwhile (a double press) is turned away, not started.
    this.starting = true;
    try {
      const game = await this.opts.library.get(id);
      if (!game) throw new GameNotFoundError('no such game (was it removed from the games folder?)');
      const system = systemById(game.system)!;
      const core = corePath(this.opts.paths.coreDir, system.core);
      try {
        await access(core);
      } catch {
        throw new CoreMissingError(`${system.name} games need ${system.package}: run the installer again (deploy/install.sh)`);
      }
      await this.runner.reset(GAME_UNIT);
      const cfg = path.join(this.opts.stateDir, 'retroarch.cfg');
      await mkdir(this.opts.stateDir, { recursive: true });
      for (const d of [this.opts.paths.savesDir, this.opts.paths.statesDir]) await mkdir(d, { recursive: true });
      await writeAtomic(cfg, retroarchConfig({ paths: this.opts.paths, audioDevice: await this.opts.audioDevice() }));
      const session: GameSession = { id: game.id, title: game.title, startedAt: new Date(this.now()).toISOString() };
      await writeAtomic(this.sessionFile, JSON.stringify(session));
      await this.runner.start(
        GAME_UNIT,
        `Ourglass game: ${game.title.replace(/[^\p{L}\p{N} .,'!&-]/gu, '')}`,
        ['retroarch', `--config=${cfg}`, '-L', core, game.file],
        { memoryMaxMb: this.opts.memoryMaxMb ?? 400 },
      );
      this.playing = {
        ...session,
        lastControllerAt: this.now(),
        lastInputAt: this.now(),
        progressCpuMs: null,
        lastProgressAt: this.now(),
      };
      this.ended = null;
      this.opts.log?.(`games: playing "${game.title}" (${system.name})`);
      this.schedule();
      return session;
    } finally {
      this.starting = false;
    }
  }

  /**
   * Ends the game (its resume point is saved). Quietly does nothing when none is playing. A frozen game ('froze') is
   * killed instead: it can't save, and would only hold the TV until systemd's stop timeout.
   */
  async stop(reason: GameEndReason = 'stopped'): Promise<void> {
    if (!this.playing) return;
    this.stopping = reason;
    try {
      await (reason === 'froze' ? this.runner.kill(GAME_UNIT) : this.runner.stop(GAME_UNIT));
    } catch (err) {
      this.opts.log?.(`games: could not stop the game: ${(err as Error).message}`);
    }
    // A fresh look at the unit, after any check that began before the stop (it may be the one that asked for it).
    while (this.checking) await this.checking;
    await this.check();
  }

  /** Stops watching (server shutdown). The game itself keeps running; the next server picks it up. */
  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.opts.activity?.close();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.check().catch(() => {}), this.opts.pollMs ?? 2_000);
    this.timer.unref?.();
  }

  /** One check while playing: has it ended (and how), and is anyone still holding a controller? */
  check(): Promise<void> {
    this.checking ??= this.checkOnce().finally(() => (this.checking = null));
    return this.checking;
  }

  private async checkOnce(): Promise<void> {
    const p = this.playing;
    if (!p) return;
    let state: UnitState;
    try {
      state = await this.runner.state(GAME_UNIT);
    } catch {
      state = 'running'; // systemctl hiccup: look again next time
    }
    if (state !== 'running') {
      // A killed game shows as failed: it froze, it didn't crash.
      const reason: GameEndReason = this.stopping === 'froze' ? 'froze' : state === 'failed' ? 'crashed' : (this.stopping ?? 'quit');
      if (state === 'failed') await this.runner.reset(GAME_UNIT);
      this.finish(p, reason);
      return;
    }
    const now = this.now();
    const [connected, cpuMs] = await Promise.all([
      this.opts.controllerConnected().catch(() => true),
      this.runner.mainThreadCpuMs(GAME_UNIT).catch(() => null),
    ]);
    if (this.playing !== p) return;
    if (connected) p.lastControllerAt = now;
    if (this.opts.activity?.poll() !== false) p.lastInputAt = now;
    // Progress: enough CPU since the last mark. Can't tell (null), or a new process (less than before): a fresh mark.
    if (cpuMs === null || p.progressCpuMs === null || cpuMs < p.progressCpuMs || cpuMs - p.progressCpuMs >= GAME_HANG_CPU_MS) {
      p.progressCpuMs = cpuMs;
      p.lastProgressAt = now;
    }
    if (!this.stopping) {
      const reason: GameEndReason | null = shouldEndForHang(p.lastProgressAt, now)
        ? 'froze'
        : !connected && shouldEndForNoController(p.lastControllerAt, now)
          ? 'no-controller'
          : shouldEndForIdle(p.lastInputAt, now)
            ? 'idle'
            : null;
      if (reason) {
        const why = reason === 'froze' ? 'frozen' : reason === 'idle' ? 'nobody playing for a while' : 'no controller for a while';
        this.opts.log?.(`games: ${why}, ending "${p.title}"`);
        this.schedule(); // looks again if the stop fails
        void this.stop(reason);
        return;
      }
    }
    this.schedule();
  }

  private finish(p: Playing, reason: GameEndReason): void {
    if (this.playing !== p) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.opts.activity?.close();
    this.playing = null;
    this.stopping = null;
    this.ended = { title: p.title, reason, at: new Date(this.now()).toISOString() };
    void rm(this.sessionFile, { force: true });
    this.opts.log?.(`games: "${p.title}" ended (${reason})`);
  }
}

async function writeAtomic(file: string, data: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}
