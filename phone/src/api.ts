/**
 * Talking to home. Every request goes to the same address the app came from (the phone listener), with the
 * x-ourglass header on changes (the server refuses changes without it), and never follows a redirect: when
 * Cloudflare's sign-in has expired, Cloudflare answers with a redirect to its login page, which the app turns into
 * a friendly "Sign in again" screen instead of an error.
 *
 * The outbox: list changes made with no connection are kept on the phone and sent when home is reachable again,
 * each with an action id so a retry never adds milk twice.
 */
import { CSRF_HEADER } from '../../shared/phone.js';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly kind: 'signin' | 'pair' | 'offline' | 'error' = 'error',
  ) {
    super(message);
  }
}

type Listener = (kind: 'signin' | 'pair') => void;
let onAuth: Listener = () => {};
export const whenSignedOut = (fn: Listener) => (onAuth = fn);

export async function api<T>(method: string, path: string, body?: unknown, opts: { timeoutMs?: number } = {}): Promise<T> {
  let res: Response;
  const isBlob = body instanceof Blob;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      redirect: 'manual',
      cache: 'no-store',
      headers: {
        ...(method === 'GET' ? {} : { [CSRF_HEADER]: '1' }),
        ...(body === undefined ? {} : { 'content-type': isBlob ? body.type || 'image/jpeg' : 'application/json' }),
      },
      ...(body === undefined ? {} : { body: isBlob ? body : JSON.stringify(body) }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
  } catch {
    throw new ApiError('Can’t reach home right now.', 0, 'offline');
  }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    onAuth('signin');
    throw new ApiError('Sign in again to reach home.', 401, 'signin');
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; signin?: boolean; pair?: boolean };
  if (!res.ok) {
    if (res.status === 401 && data.signin) {
      onAuth('signin');
      throw new ApiError(data.error ?? 'Sign in again.', 401, 'signin');
    }
    if (res.status === 401 && data.pair) {
      onAuth('pair');
      throw new ApiError(data.error ?? 'This phone isn’t paired.', 401, 'pair');
    }
    throw new ApiError(data.error ?? 'Something went wrong. Try again.', res.status);
  }
  return data as T;
}

export const get = <T>(path: string) => api<T>('GET', path);
export const post = <T>(path: string, body?: unknown, opts?: { timeoutMs?: number }) => api<T>('POST', path, body ?? {}, opts);

export const newId = () =>
  typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

// ---------- Outbox ----------

interface Pending {
  id: string;
  path: string;
  body: Record<string, unknown>;
  label: string;
  at: number;
}

const KEY = 'ourglass.outbox';
const read = (): Pending[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Pending[];
  } catch {
    return [];
  }
};
const write = (list: Pending[]) => localStorage.setItem(KEY, JSON.stringify(list));
let changed: (count: number) => void = () => {};
export const onOutbox = (fn: (count: number) => void) => {
  changed = fn;
  fn(read().length);
};

/**
 * Sends a change now; if home can't be reached, keeps it to send later. Resolves 'sent' or 'queued';
 * throws for a real refusal (bad input, not allowed), which retrying won't fix.
 */
export async function send(path: string, body: Record<string, unknown>, label: string): Promise<'sent' | 'queued'> {
  const actionId = newId();
  try {
    await post(path, { ...body, actionId });
    return 'sent';
  } catch (err) {
    if (!(err instanceof ApiError) || err.kind !== 'offline') throw err;
    const list = read();
    // A week-old change is no longer what anyone meant.
    write([
      ...list.filter((p) => Date.now() - p.at < 7 * 86_400_000),
      { id: actionId, path, body: { ...body, actionId }, label, at: Date.now() },
    ]);
    changed(read().length);
    return 'queued';
  }
}

let flushing = false;
/** Tries the outbox in order; stops at the first one that still can't reach home. */
export async function flush(): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  let sent = 0;
  try {
    for (const p of read()) {
      try {
        await post(p.path, p.body);
      } catch (err) {
        if (err instanceof ApiError && (err.kind === 'offline' || err.kind === 'signin')) break;
        // Refused for good (the list is gone, say): drop it rather than retry forever.
      }
      write(read().filter((x) => x.id !== p.id));
      sent++;
    }
  } finally {
    flushing = false;
    changed(read().length);
  }
  return sent;
}
