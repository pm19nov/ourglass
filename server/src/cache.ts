/**
 * Offline-first cache for one data source.
 *
 * - Serves fresh data from memory while it is younger than `ttlMs`.
 * - Otherwise refreshes; if the refresh fails, keeps serving the last good copy marked `stale`.
 * - Persists the last good copy to disk, so a reboot without network still shows data.
 * - After a failure, waits `retryAfterMs` before trying again, so an outage isn't hammered.
 * - Concurrent callers share a single in-flight refresh.
 * - A refresh that hangs is abandoned after `timeoutMs` (counted as a failure), so a stuck network call can
 *   never wedge the source; and callers that already have data wait at most `maxWaitMs` for a refresh
 *   (stale-while-revalidate), so a slow upstream never makes the display wait.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Sourced } from '../../shared/types.js';

export interface CachedSourceOptions<T> {
  name: string;
  /** File to persist to, or null for memory only. */
  file: string | null;
  ttlMs: number;
  retryAfterMs: number;
  fetch: () => Promise<T>;
  /** Validates data read back from disk; throw if it doesn't match. */
  parse: (raw: unknown) => T;
  /** Give up on a refresh after this long (default 2 minutes). */
  timeoutMs?: number;
  /** With data in hand, wait at most this long for a refresh before answering with what we have (default 5 s). */
  maxWaitMs?: number;
  now?: () => number;
  onError?: (message: string, err: unknown) => void;
}

export interface SourceStatus {
  name: string;
  fetchedAt: string | null;
  stale: boolean;
  lastError: string | null;
}

export class SourceUnavailableError extends Error {
  constructor(source: string, reason: string | null) {
    super(`${source} is unavailable${reason ? `: ${reason}` : ''}`);
    this.name = 'SourceUnavailableError';
  }
}

interface Entry<T> {
  data: T;
  fetchedAt: number;
}

export class CachedSource<T> {
  private entry: Entry<T> | null = null;
  private diskLoaded = false;
  private inflight: Promise<void> | null = null;
  private lastFailureAt = Number.NEGATIVE_INFINITY;
  private lastError: string | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: CachedSourceOptions<T>) {
    this.now = opts.now ?? Date.now;
  }

  async get(): Promise<Sourced<T>> {
    await this.loadFromDisk();
    const now = this.now();
    const fresh = this.entry !== null && now - this.entry.fetchedAt < this.opts.ttlMs;
    const backingOff = now - this.lastFailureAt < this.opts.retryAfterMs;
    if (!fresh && !backingOff) {
      const refresh = this.refresh();
      if (this.entry) await withDeadline(refresh, this.opts.maxWaitMs ?? 5_000);
      else await refresh;
    }

    if (!this.entry) throw new SourceUnavailableError(this.opts.name, this.lastError);
    return {
      data: this.entry.data,
      fetchedAt: new Date(this.entry.fetchedAt).toISOString(),
      stale: this.lastError !== null,
      source: this.opts.name,
    };
  }

  /**
   * Fetches again now, ignoring the TTL and any backoff: after Ourglass itself changed the data upstream (an item
   * added from a phone), so the change shows at once. A refresh already running finishes first, then a new one
   * starts, so the result can't predate the change. Failures keep the last good copy, as always.
   */
  async refreshNow(): Promise<void> {
    await this.loadFromDisk();
    if (this.inflight) await this.inflight;
    await this.refresh();
  }

  /** The last good data, if any, without triggering a refresh. */
  current(): T | null {
    return this.entry?.data ?? null;
  }

  status(): SourceStatus {
    return {
      name: this.opts.name,
      fetchedAt: this.entry ? new Date(this.entry.fetchedAt).toISOString() : null,
      stale: this.lastError !== null,
      lastError: this.lastError,
    };
  }

  private refresh(): Promise<void> {
    if (this.inflight) return this.inflight;
    const run = (async () => {
      try {
        const data = await timeout(
          Promise.resolve().then(() => this.opts.fetch()),
          this.opts.timeoutMs ?? 120_000,
        );
        this.entry = { data, fetchedAt: this.now() };
        this.lastError = null;
      } catch (err) {
        this.lastFailureAt = this.now();
        this.lastError = err instanceof Error ? err.message : String(err);
        this.opts.onError?.(`${this.opts.name}: refresh failed`, err);
        return;
      }
      await this.persist();
    })();
    this.inflight = run;
    void run.finally(() => {
      if (this.inflight === run) this.inflight = null;
    });
    return run;
  }

  private async loadFromDisk(): Promise<void> {
    if (this.diskLoaded) return;
    this.diskLoaded = true;
    if (!this.opts.file) return;
    let text: string;
    try {
      text = await readFile(this.opts.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.opts.onError?.(`${this.opts.name}: could not read cache`, err);
      }
      return;
    }
    try {
      const raw = JSON.parse(text) as { fetchedAt?: unknown; data?: unknown };
      if (typeof raw.fetchedAt !== 'number' || !Number.isFinite(raw.fetchedAt)) throw new Error('missing fetchedAt');
      const data = this.opts.parse(raw.data);
      // Never let an older disk copy replace something fetched meanwhile.
      if (!this.entry) this.entry = { data, fetchedAt: raw.fetchedAt };
    } catch (err) {
      this.opts.onError?.(`${this.opts.name}: ignoring corrupt cache file`, err);
    }
  }

  /** Atomic write (temp file + rename) so a power cut can't leave a half-written cache. */
  private async persist(): Promise<void> {
    if (!this.opts.file || !this.entry) return;
    const tmp = `${this.opts.file}.${process.pid}.tmp`;
    try {
      await mkdir(path.dirname(this.opts.file), { recursive: true });
      await writeFile(tmp, JSON.stringify({ fetchedAt: this.entry.fetchedAt, data: this.entry.data }));
      await rename(tmp, this.opts.file);
    } catch (err) {
      this.opts.onError?.(`${this.opts.name}: could not write cache`, err);
    }
  }
}

/** Resolves when `p` settles or after `ms`, whichever is first (never rejects). */
function withDeadline(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    p.finally(() => {
      clearTimeout(t);
      resolve();
    }).catch(() => {});
  });
}

/** Rejects if `p` hasn't settled within `ms`. The work itself can't be cancelled; its result is ignored. */
function timeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out after ${Math.round(ms / 1000)} s`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (err: unknown) => {
        clearTimeout(t);
        reject(err);
      },
    );
  });
}
