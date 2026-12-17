/**
 * The phone app's own listener (PHONE_PORT, default 8789): the app's files under /app/ and its API under
 * /api/phone/. **Nothing else exists here.** A tunnel (cloudflared) points at this port and never at the main one,
 * because the main server trusts requests from this device (the TV display, `npm run setup`), and a tunnel's
 * requests also come from this device.
 *
 * Three locks, each enough on its own to stop a stranger:
 * 1. Cloudflare Access in front of PHONE_URL (when configured);
 * 2. its signed token verified again here (access.ts);
 * 3. a device key per phone (devices.ts), with a role checked on every route (shared/phone.ts `CAN`).
 * Plus: changes need the x-ourglass header and a matching Origin (no cross-site requests), bodies are validated
 * with zod and size-limited, and requests are rate-limited per device.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { z } from 'zod';
import {
  type Ability,
  can,
  CSRF_HEADER,
  type DeviceInfo,
  type Home,
  KEY_NAMES,
  LIMITS,
  type Me,
  type PhoneEvent,
  type PhonePhoto,
  REMOTE_KEYS,
  REPEATS,
  type Role,
  VIEWS,
} from '../../../shared/phone.js';
import { dateKey, zonedParts } from '../../../shared/time.js';
import { PEOPLE, type CalendarEvent, type Person, type TodoList } from '../../../shared/types.js';
import type { Assistant } from '../assistant.js';
import { quietRequests, type Sources } from '../app.js';
import { SourceUnavailableError } from '../cache.js';
import { mergeEvents } from '../calendar/household.js';
import { type EventWriter, UnknownCalendarError } from '../calendar/write.js';
import type { Config } from '../config.js';
import type { DisplayStream } from '../display-stream.js';
import type { SettingsStore } from '../settings-store.js';
import { addTask, closeTask, deleteTask, reopenTask } from '../todoist.js';
import type { TickLog } from '../ticks.js';
import { FACE_PEOPLE, type FaceStore } from '../faces.js';
import type { AccessVerifier } from './access.js';
import { type Device, type DeviceStore, GUEST_HOURS, type PairingCodes } from './devices.js';
import type { PushService } from './push.js';
import { TooManyUploadsError, type UploadStore } from './uploads.js';

export const COOKIE = 'og_device';
const ONE_YEAR_S = 365 * 24 * 3600;

export interface PhoneDeps {
  config: Config;
  devices: DeviceStore;
  pairing: PairingCodes;
  /** Cloudflare Access verification; null when PHONE_URL isn't behind Access. */
  access: AccessVerifier | null;
  stream: DisplayStream;
  sources: Sources;
  settings: SettingsStore;
  uploads: UploadStore;
  events: EventWriter | null;
  assistant: Assistant | null;
  push: PushService | null;
  /** Who ticked what off (Todoist credits the shared token's owner). */
  ticks?: TickLog;
  /** Each person's face on the TV. */
  faces?: FaceStore;
  tv: { wake(): Promise<boolean>; off(): Promise<boolean>; status(): Home['tv'] } | null;
  /** The display's last heartbeat. */
  display: () => { view: string; lastSeenSecondsAgo: number } | null;
  /** The built phone app (dist/phone). */
  staticDir: string;
  /** Where thumbnails are cached. */
  thumbsDir: string;
  /** The address phones use: PHONE_URL, else this device on home Wi-Fi. */
  baseUrl: () => string;
  logger?: boolean | { level: string; stream?: { write(line: string): void } };
  now?: () => number;
}

declare module 'fastify' {
  interface FastifyRequest {
    device: Device | null;
    accessWho: string | null;
  }
}

/** Fixed-window rate limit per key: plenty for a person, a ceiling for a script. */
class Limiter {
  private windows = new Map<string, { start: number; count: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}
  allow(key: string, now: number): boolean {
    const w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      if (this.windows.size > 1000) this.windows.clear();
      this.windows.set(key, { start: now, count: 1 });
      return true;
    }
    w.count++;
    return w.count <= this.max;
  }
}

/** Retried actions (the phone's outbox) are answered once: the same action id gets the first answer back. */
class ActionMemory {
  private seen = new Map<string, { at: number; body: unknown }>();
  get(key: string): unknown {
    return this.seen.get(key)?.body;
  }
  set(key: string, body: unknown, now: number): void {
    for (const [k, v] of this.seen) if (now - v.at > 24 * 3_600_000) this.seen.delete(k);
    if (this.seen.size > 2000) this.seen.clear();
    this.seen.set(key, { at: now, body });
  }
}

const actionId = z
  .string()
  .regex(/^[A-Za-z0-9-]{8,64}$/)
  .optional();
const person = z.enum(PEOPLE as [Person, ...Person[]]);
const deviceName = z.string().trim().min(1).max(LIMITS.deviceName);

function cookieKey(req: FastifyRequest): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=') || null;
  }
  return null;
}

function bearerKey(req: FastifyRequest): string | null {
  const m = /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(req.headers.authorization ?? '');
  return m ? m[1]! : null;
}

/**
 * Push subscriptions may only point at the browsers' own push services: the Pi posts to this address, so any other
 * would let a paired phone make home send requests elsewhere.
 */
const PUSH_HOSTS = [
  /^web\.push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/,
];
export function isPushService(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && u.port === '' && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
}

export function deviceInfo(d: Device, me: Device | null): DeviceInfo {
  return {
    id: d.id,
    name: d.name,
    person: d.person,
    role: d.role,
    createdAt: d.createdAt,
    lastSeenAt: d.lastSeenAt,
    expiresAt: d.expiresAt,
    isYou: d.id === me?.id,
  };
}

export async function buildPhoneApp(deps: PhoneDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const now = deps.now ?? Date.now;
  const app = Fastify({ logger: deps.logger ?? false, logController: quietRequests(), bodyLimit: 64 * 1024, trustProxy: false });
  const secure = config.phone.url?.startsWith('https://') ?? false;
  const allowedOrigins = new Set([config.phone.url].filter((u): u is string => !!u));
  const perDevice = new Limiter(600, 60_000);
  const pairTries = new Limiter(10, 60_000);
  const actions = new ActionMemory();
  const people = (): Record<Person, string> => ({
    you: config.names.you,
    partner: config.names.partner,
    kids: config.names.kids,
    family: config.names.family,
  });
  const nameOf = (d: Device) => (d.person === 'family' ? d.name : people()[d.person]);

  app.decorateRequest('device', null);
  app.decorateRequest('accessWho', null);

  // Images arrive as raw bytes, one photo per request (the phone shows progress per photo).
  app.addContentTypeParser(
    /^image\/(jpeg|png|webp|heic|heif|avif)$/,
    { parseAs: 'buffer', bodyLimit: LIMITS.photoBytes },
    (_req, body, done) => done(null, body),
  );

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('cross-origin-opener-policy', 'same-origin');
    reply.header('permissions-policy', 'geolocation=(), microphone=(), camera=(self)');
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    if (secure) reply.header('strict-transport-security', 'max-age=31536000');
    reply.header(
      'content-security-policy',
      "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
    );
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof SourceUnavailableError)
      return reply.code(503).send({ error: 'That isn’t available right now. Try again in a minute.' });
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 413) return reply.code(413).send({ error: 'That’s too big to send.' });
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: 'That request didn’t look right.' });
    req.log.error(err);
    return reply.code(500).send({ error: 'Something went wrong at home. Try again.' });
  });

  // Lock 1+2: Cloudflare Access, checked on every request when configured (the app's files too).
  app.addHook('onRequest', async (req, reply) => {
    if (deps.access) {
      const header = req.headers['cf-access-jwt-assertion'];
      const who = await deps.access.verify(typeof header === 'string' ? header : undefined);
      if (!who) return reply.code(401).send({ error: 'Sign in again to reach home.', signin: true });
      req.accessWho = who.who;
    }
    // CSRF: anything that changes something needs our header (a cross-site form can't send it) and a known Origin.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (req.headers[CSRF_HEADER] !== '1') return reply.code(403).send({ error: 'Refused: not from the Ourglass app.' });
      const origin = req.headers.origin;
      const host = req.headers.host;
      const ok = !origin || allowedOrigins.has(origin) || (host && (origin === `http://${host}` || origin === `https://${host}`));
      if (!ok) return reply.code(403).send({ error: 'Refused: not from the Ourglass app.' });
    }
    // Lock 3: the device key (cookie, or a Bearer key for Siri shortcuts).
    const device = deps.devices.authenticate(bearerKey(req) ?? cookieKey(req));
    req.device = device;
    const limitKey = device?.id ?? `ip:${req.headers['cf-connecting-ip'] ?? req.ip}`;
    if (!perDevice.allow(limitKey, now())) return reply.code(429).send({ error: 'Slow down a little.' });
  });

  /** The device for this request, if it may use `ability`; otherwise answers 401/403 and returns null. */
  const need = (req: FastifyRequest, reply: FastifyReply, ability: Ability): Device | null => {
    const d = req.device;
    if (!d) {
      void reply.code(401).send({ error: 'This phone isn’t paired yet.', pair: true });
      return null;
    }
    if (!can(d.role, ability)) {
      void reply.code(403).send({ error: 'Ask a grown-up to do that.' });
      return null;
    }
    return d;
  };

  /** Runs an action once per action id (the outbox may retry it). */
  const once = async <T>(d: Device, id: string | undefined, run: () => Promise<T>): Promise<T> => {
    if (!id) return run();
    const key = `${d.id}:${id}`;
    const seen = actions.get(key);
    if (seen !== undefined) return seen as T;
    const body = await run();
    actions.set(key, body, now());
    return body;
  };

  // ---------- Pairing ----------

  app.post('/api/phone/pair', async (req, reply) => {
    if (!pairTries.allow(`pair:${req.headers['cf-connecting-ip'] ?? req.ip}`, now())) {
      return reply.code(429).send({ error: 'Too many tries. Wait a minute.' });
    }
    const body = z.object({ code: z.string().max(64), name: deviceName, person }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Pick who you are and name this phone.' });
    const spec = deps.pairing.redeem(body.data.code);
    if (!spec) return reply.code(400).send({ error: 'That code has expired. Show a new one on the TV.' });
    let created: Awaited<ReturnType<DeviceStore['create']>>;
    try {
      created = await deps.devices.create({ name: body.data.name, person: body.data.person, role: spec.role });
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
    app.log.info(`phone: paired "${created.device.name}" (${created.device.role})${req.accessWho ? ' via Cloudflare Access' : ''}`);
    deps.stream.send({ type: 'toast', text: `${people()[body.data.person] ?? body.data.name}’s phone is paired 🎉` });
    void reply.header(
      'set-cookie',
      `${COOKIE}=${created.key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${created.device.expiresAt ? GUEST_HOURS * 3600 : ONE_YEAR_S}${secure ? '; Secure' : ''}`,
    );
    return me(created.device);
  });

  app.post('/api/phone/pair/peek', async (req, reply) => {
    if (!pairTries.allow(`pair:${req.headers['cf-connecting-ip'] ?? req.ip}`, now())) {
      return reply.code(429).send({ error: 'Too many tries. Wait a minute.' });
    }
    const body = z.object({ code: z.string().max(64) }).safeParse(req.body);
    const spec = body.success ? deps.pairing.peek(body.data.code) : null;
    if (!spec) return reply.code(400).send({ error: 'That code has expired. Show a new one on the TV.' });
    return { people: people(), role: spec.role, place: config.locationName };
  });

  const me = (d: Device): Me => ({
    id: d.id,
    name: d.name,
    person: d.person,
    role: d.role,
    people: people(),
    features: {
      lists: !!deps.sources.lists,
      events: !!deps.events?.available(),
      assistant: !!deps.assistant,
      push: !!deps.push,
      tv: !!deps.tv,
    },
    faces: Object.fromEntries(
      FACE_PEOPLE.flatMap((p) => {
        const url = deps.faces?.url(p);
        return url ? [[p, url.replace('/faces/', '/api/phone/faces/')]] : [];
      }),
    ),
    timezone: config.timezone,
    clock: config.display.clock,
  });

  // ---------- Faces (Family → The people) ----------

  const facePerson = (req: { params: unknown }) => {
    const p = (req.params as { person: string }).person.replace(/\.jpg$/, '') as Person;
    return FACE_PEOPLE.includes(p) ? p : null;
  };

  app.get('/api/phone/faces/:person', async (req, reply) => {
    if (!need(req, reply, 'home')) return;
    const p = facePerson(req);
    if (!p || !deps.faces?.url(p)) return reply.code(404).send({ error: 'No face yet.' });
    return reply
      .type('image/jpeg')
      .header('cache-control', 'private, max-age=604800, immutable')
      .send(await readFile(path.join(deps.faces.dir, `${p}.jpg`)));
  });

  app.post('/api/phone/faces/:person', async (req, reply) => {
    const d = need(req, reply, 'settings');
    if (!d) return;
    const p = facePerson(req);
    if (!p || !deps.faces) return reply.code(404).send({ error: 'No such person.' });
    if (!Buffer.isBuffer(req.body) || req.body.length < 100) return reply.code(400).send({ error: 'Send a photo.' });
    try {
      await deps.faces.set(p, req.body);
    } catch (err) {
      req.log.warn(`phone: a face photo couldn't be read (${(err as Error).message.slice(0, 80)})`);
      return reply.code(415).send({ error: 'That photo couldn’t be read. Try a JPEG.' });
    }
    deps.stream.send({ type: 'config' });
    return me(d);
  });

  app.delete('/api/phone/faces/:person', async (req, reply) => {
    const d = need(req, reply, 'settings');
    if (!d) return;
    const p = facePerson(req);
    if (!p || !deps.faces) return reply.code(404).send({ error: 'No such person.' });
    await deps.faces.remove(p);
    deps.stream.send({ type: 'config' });
    return me(d);
  });

  app.get('/api/phone/me', async (req, reply) => {
    const d = req.device;
    if (!d) return reply.code(401).send({ error: 'This phone isn’t paired yet.', pair: true });
    return me(d);
  });

  app.patch('/api/phone/me', async (req, reply) => {
    const d = req.device;
    if (!d) return reply.code(401).send({ error: 'This phone isn’t paired yet.', pair: true });
    const body = z.object({ name: deviceName.optional(), person: person.optional() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'That name doesn’t fit.' });
    const updated = await deps.devices.update(d.id, body.data);
    return me(updated ?? d);
  });

  /** Unpair this phone (anyone may leave). */
  app.delete('/api/phone/me', async (req, reply) => {
    const d = req.device;
    if (!d) return reply.code(401).send({ error: 'This phone isn’t paired yet.', pair: true });
    await deps.devices.remove(d.id);
    void reply.header('set-cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`);
    return { ok: true };
  });

  // ---------- Home ----------

  const allEvents = async (): Promise<CalendarEvent[]> => {
    const results = await Promise.allSettled(deps.sources.events.map((s) => s.get()));
    return mergeEvents(results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.data] : [])));
  };

  app.get('/api/phone/home', async (req, reply) => {
    if (!need(req, reply, 'home')) return;
    const t = new Date(now());
    const tz = config.timezone;
    const today = dateKey(t, tz);
    const tomorrowDate = new Date(t.getTime() + 86_400_000);
    const tomorrow = dateKey(tomorrowDate, tz);
    const hour = zonedParts(t, tz).hour;
    const toPhone = (e: CalendarEvent): PhoneEvent => ({ title: e.title, person: e.person, allDay: e.allDay, start: e.start, end: e.end });
    const onDay = (e: CalendarEvent, day: string) => (e.allDay ? e.start <= day && e.end > day : dateKey(new Date(e.start), tz) === day);
    const events = (await allEvents()).filter((e) => e.kind !== 'meal');
    const weather = await deps.sources.weather.get().catch(() => null);
    const lists = deps.sources.lists ? ((await deps.sources.lists.get().catch(() => null))?.data ?? []) : [];
    const shown = deps.display();
    const body: Home = {
      partOfDay: hour < 5 ? 'night' : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : hour < 22 ? 'evening' : 'night',
      today: events
        .filter((e) => onDay(e, today) && (e.allDay || Date.parse(e.end) > t.getTime()))
        .slice(0, 6)
        .map(toPhone),
      tomorrow: events
        .filter((e) => onDay(e, tomorrow))
        .slice(0, 3)
        .map(toPhone),
      weather: weather
        ? {
            temp: weather.data.current.temp,
            code: weather.data.current.code,
            isDay: weather.data.current.isDay,
            high: weather.data.daily[0]?.high ?? null,
            low: weather.data.daily[0]?.low ?? null,
            unit: weather.data.unit,
          }
        : null,
      lists: lists.map((l) => ({ id: l.id, name: l.name, count: l.items.length })),
      showing: shown && shown.lastSeenSecondsAgo < 120 ? { view: shown.view, secondsAgo: shown.lastSeenSecondsAgo } : null,
      tv: deps.tv ? deps.tv.status() : null,
    };
    return body;
  });

  // ---------- Remote ----------

  app.post('/api/phone/remote/key', async (req, reply) => {
    if (!need(req, reply, 'remote')) return;
    const body = z.object({ key: z.enum(REMOTE_KEYS as [string, ...string[]]) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Unknown key.' });
    deps.stream.send({ type: 'key', key: KEY_NAMES[body.data.key as keyof typeof KEY_NAMES] });
    return { ok: true, listening: deps.stream.listeners() > 0 };
  });

  app.post('/api/phone/remote/view', async (req, reply) => {
    if (!need(req, reply, 'remote')) return;
    const body = z.object({ view: z.enum(VIEWS as [string, ...string[]]) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Unknown screen.' });
    deps.stream.send({ type: 'view', view: body.data.view });
    return { ok: true, listening: deps.stream.listeners() > 0 };
  });

  app.post('/api/phone/tv', async (req, reply) => {
    if (!need(req, reply, 'remote')) return;
    if (!deps.tv) return reply.code(404).send({ error: 'Ourglass doesn’t control this TV (TV control is off).' });
    const body = z.object({ on: z.boolean() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'On or off?' });
    const ok = body.data.on ? await deps.tv.wake() : await deps.tv.off();
    if (!ok)
      return reply.code(502).send({
        error: body.data.on ? 'The TV didn’t answer. If its light is orange, use its own remote once.' : 'The TV didn’t answer.',
      });
    return { ok: true };
  });

  // ---------- Lists ----------

  const listsNow = async (): Promise<TodoList[]> => (deps.sources.lists ? (await deps.sources.lists.get()).data : []);
  const todoistToken = () => config.lists.todoistToken;

  app.get('/api/phone/lists', async (req, reply) => {
    if (!need(req, reply, 'lists')) return;
    return (await listsNow()).map((l) => ({ id: l.id, name: l.name, items: l.items }));
  });

  app.post('/api/phone/lists/:listId/items', async (req, reply) => {
    const d = need(req, reply, 'addItems');
    if (!d) return;
    const token = todoistToken();
    if (!token || !deps.sources.lists) return reply.code(404).send({ error: 'Lists aren’t set up. Add Todoist in Settings.' });
    const body = z
      .object({ titles: z.array(z.string().trim().min(1).max(LIMITS.itemChars)).min(1).max(LIMITS.itemsPerRequest), actionId })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Type what to add.' });
    const { listId } = req.params as { listId: string };
    const lists = await listsNow();
    // A shortcut may say "default": the first list (usually groceries).
    const list = listId === 'default' ? lists[0] : lists.find((l) => l.id === listId);
    if (!list?.projectId) return reply.code(404).send({ error: 'That list is gone. Pull down to refresh.' });
    const result = await once(d, body.data.actionId, async () => {
      const ids: string[] = [];
      for (const title of body.data.titles) {
        ids.push(
          await addTask(token, {
            content: title,
            projectId: list.projectId!,
            sectionId: list.sectionId ?? null,
            description: `Added by ${nameOf(d)} with Ourglass`,
          }),
        );
      }
      return { ids, list: list.name };
    });
    await deps.sources.lists.refreshNow();
    deps.stream.send({ type: 'refresh', source: 'lists' });
    const what = body.data.titles.length === 1 ? body.data.titles[0]! : `${body.data.titles.length} things`;
    deps.stream.send({ type: 'toast', text: `${nameOf(d)} added ${what} to ${list.name}` });
    void deps.push?.notify(
      'lists',
      { title: list.name, body: `${nameOf(d)} added ${what}`, tag: `list-${list.id}`, url: '/app/#lists' },
      d.id,
    );
    return result;
  });

  const itemAction = (path: string, run: (token: string, id: string, d: Device) => Promise<void>, ability: Ability = 'lists') =>
    app.post(path, async (req, reply) => {
      const d = need(req, reply, ability);
      if (!d) return;
      const token = todoistToken();
      if (!token || !deps.sources.lists) return reply.code(404).send({ error: 'Lists aren’t set up.' });
      const { id } = req.params as { id: string };
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return reply.code(400).send({ error: 'No such item.' });
      const body = z.object({ actionId }).safeParse(req.body ?? {});
      if (!body.success) return reply.code(400).send({ error: 'That request didn’t look right.' });
      await once(d, body.data.actionId, async () => {
        await run(token, id, d);
        return { ok: true };
      });
      await deps.sources.lists.refreshNow();
      deps.stream.send({ type: 'refresh', source: 'lists' });
      return { ok: true };
    });
  itemAction('/api/phone/items/:id/done', async (t, id, d) => {
    await closeTask(t, id);
    await deps.ticks?.record(id, d.person).catch(() => {});
  });
  itemAction('/api/phone/items/:id/undo-done', async (t, id) => {
    await reopenTask(t, id);
    await deps.ticks?.forget(id).catch(() => {});
  });
  itemAction('/api/phone/items/:id/remove', (t, id) => deleteTask(t, id));

  // ---------- Events ----------

  app.get('/api/phone/calendars', async (req, reply) => {
    if (!need(req, reply, 'events')) return;
    if (!deps.events?.available()) return [];
    return deps.events.list();
  });

  const newEvent = z.object({
    title: z.string().trim().min(1).max(LIMITS.titleChars),
    calendarId: z.string().regex(/^[A-Za-z0-9_-]{8,40}$/),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .nullable(),
    durationMinutes: z.number().int().min(0).max(1440),
    repeat: z.enum(REPEATS as [string, ...string[]]),
    location: z.string().trim().max(120).optional(),
    actionId,
  });

  app.post('/api/phone/events', async (req, reply) => {
    const d = need(req, reply, 'events');
    if (!d) return;
    if (!deps.events?.available()) return reply.code(404).send({ error: 'Adding events needs an iCloud calendar in Settings.' });
    const body = newEvent.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Check the title, day and time.' });
    const { actionId: aid, ...event } = body.data;
    if (event.time !== null && event.durationMinutes < 5) return reply.code(400).send({ error: 'How long is it?' });
    try {
      const uid = await once(d, aid, () =>
        deps.events!.create({ ...event, repeat: event.repeat as (typeof REPEATS)[number] }, `Added by ${nameOf(d)} with Ourglass`),
      );
      void Promise.all(deps.sources.events.map((s) => s.refreshNow())).then(() => deps.stream.send({ type: 'refresh', source: 'events' }));
      deps.stream.send({ type: 'toast', text: `${nameOf(d)} added “${event.title}”` });
      return { uid };
    } catch (err) {
      if (err instanceof UnknownCalendarError) return reply.code(400).send({ error: err.message });
      throw err;
    }
  });

  app.delete('/api/phone/events/:uid', async (req, reply) => {
    if (!need(req, reply, 'events')) return;
    const { uid } = req.params as { uid: string };
    if (!deps.events || !(await deps.events.undo(uid))) return reply.code(404).send({ error: 'That one can’t be undone any more.' });
    void Promise.all(deps.sources.events.map((s) => s.refreshNow())).then(() => deps.stream.send({ type: 'refresh', source: 'events' }));
    return { ok: true };
  });

  // ---------- Typing a sentence ----------

  app.post('/api/phone/assist', async (req, reply) => {
    if (!need(req, reply, 'assist')) return;
    if (!deps.assistant) return reply.code(404).send({ error: 'Typing sentences isn’t switched on.' });
    const body = z.object({ text: z.string().trim().min(2).max(LIMITS.sentenceChars) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Type a little more.' });
    const t = new Date(now());
    const lists = deps.sources.lists ? await listsNow().catch(() => []) : [];
    try {
      return await deps.assistant.understand({
        text: body.data.text,
        today: dateKey(t, config.timezone),
        weekday: new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: config.timezone }).format(t),
        timezone: config.timezone,
        people: people(),
        lists: lists.map((l) => ({ id: l.id, name: l.name })),
      });
    } catch (err) {
      req.log.warn(`phone: the assistant failed (${(err as Error).name})`);
      return reply.code(502).send({ error: 'Couldn’t understand that right now. Use the form instead.' });
    }
  });

  // ---------- Photos ----------

  const albumPhotos = () => deps.sources.photos.current() ?? [];

  app.get('/api/phone/photos', async (req, reply) => {
    if (!need(req, reply, 'photos')) return;
    const fromPhones: PhonePhoto[] = deps.uploads.list().map((u) => ({
      id: u.id,
      url: `/api/phone/photos/${u.id}/thumb.jpg`,
      width: u.width,
      height: u.height,
      fromPhone: true,
      hidden: deps.uploads.isHidden(u.id),
      by: u.by,
    }));
    const album: PhonePhoto[] = albumPhotos().map((p) => ({
      id: p.id,
      url: `/api/phone/photos/${p.id}/thumb.jpg`,
      width: p.width,
      height: p.height,
      fromPhone: false,
      hidden: deps.uploads.isHidden(p.id),
      by: null,
    }));
    return [...fromPhones, ...album];
  });

  const knownPhoto = (id: string) =>
    /^[A-Za-z0-9-]{1,100}$/.test(id) && (albumPhotos().some((p) => p.id === id) || deps.uploads.list().some((u) => u.id === id));

  /** Small copies for the phone's grid (the stored 1920 px photos are too heavy to list). Made once, cached. */
  let thumbing: Promise<unknown> = Promise.resolve();
  app.get('/api/phone/photos/:id/thumb.jpg', async (req, reply) => {
    if (!need(req, reply, 'photos')) return;
    const { id } = req.params as { id: string };
    if (!knownPhoto(id)) return reply.code(404).send({ error: 'No such photo.' });
    const file = path.join(deps.thumbsDir, `${id}.jpg`);
    if (!existsSync(file)) {
      const make = thumbing.then(async () => {
        if (existsSync(file)) return;
        const data = await sharp(path.join(config.photos.dir, `${id}.jpg`))
          .resize({ width: 400, height: 400, fit: 'cover', position: sharp.strategy.attention })
          .jpeg({ quality: 72 })
          .toBuffer();
        await mkdir(deps.thumbsDir, { recursive: true });
        await writeFile(`${file}.tmp`, data);
        await rename(`${file}.tmp`, file);
      });
      thumbing = make.catch(() => {});
      await make;
    }
    // Private: only this phone's cache, never a shared one.
    return reply
      .type('image/jpeg')
      .header('cache-control', 'private, max-age=604800, immutable')
      .send(await readFile(file));
  });

  app.post('/api/phone/photos', async (req, reply) => {
    const d = need(req, reply, 'photos');
    if (!d) return;
    if (!Buffer.isBuffer(req.body) || req.body.length < 100) return reply.code(400).send({ error: 'Send a photo.' });
    const show = (req.query as { show?: string }).show === '1';
    try {
      const upload = await deps.uploads.add(req.body, nameOf(d));
      deps.stream.send({ type: 'refresh', source: 'photos' });
      if (show) deps.stream.send({ type: 'photo', id: upload.id });
      return { id: upload.id };
    } catch (err) {
      if (err instanceof TooManyUploadsError) return reply.code(409).send({ error: err.message });
      req.log.warn(`phone: a photo couldn't be read (${(err as Error).message.slice(0, 80)})`);
      return reply.code(415).send({ error: 'That photo couldn’t be read. Try a JPEG.' });
    }
  });

  app.post('/api/phone/photos/:id/hidden', async (req, reply) => {
    if (!need(req, reply, 'hidePhotos')) return;
    const { id } = req.params as { id: string };
    const body = z.object({ hidden: z.boolean() }).safeParse(req.body);
    if (!body.success || !knownPhoto(id)) return reply.code(400).send({ error: 'No such photo.' });
    await deps.uploads.setHidden(id, body.data.hidden);
    deps.stream.send({ type: 'refresh', source: 'photos' });
    return { ok: true };
  });

  app.post('/api/phone/photos/:id/show', async (req, reply) => {
    if (!need(req, reply, 'photos')) return;
    const { id } = req.params as { id: string };
    if (!knownPhoto(id)) return reply.code(404).send({ error: 'No such photo.' });
    deps.stream.send({ type: 'photo', id });
    return { ok: true, listening: deps.stream.listeners() > 0 };
  });

  app.delete('/api/phone/photos/:id', async (req, reply) => {
    const d = need(req, reply, 'photos');
    if (!d) return;
    const { id } = req.params as { id: string };
    const upload = deps.uploads.list().find((u) => u.id === id);
    if (!upload) return reply.code(404).send({ error: 'Only photos sent from phones can be deleted here.' });
    // Kids may delete only what they sent themselves.
    if (d.role !== 'grown-up' && upload.by !== nameOf(d)) return reply.code(403).send({ error: 'Ask a grown-up to do that.' });
    await deps.uploads.remove(id);
    deps.stream.send({ type: 'refresh', source: 'photos' });
    return { ok: true };
  });

  // ---------- Settings ----------

  /** City search for Settings (Open-Meteo geocoding: free, no key). Through here because the app talks only to home. */
  app.get('/api/phone/places', async (req, reply) => {
    if (!need(req, reply, 'settings')) return;
    const q = z
      .string()
      .trim()
      .min(2)
      .max(80)
      .safeParse((req.query as { q?: unknown }).q);
    if (!q.success) return [];
    const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
    url.searchParams.set('count', '6');
    url.searchParams.set('language', 'en');
    url.searchParams.set('name', q.data);
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) }).catch(() => null);
    if (!res?.ok) return reply.code(502).send({ error: 'Couldn’t search right now.' });
    const body = z
      .object({
        results: z
          .array(
            z.object({
              name: z.string(),
              latitude: z.number(),
              longitude: z.number(),
              timezone: z.string().optional(),
              admin1: z.string().optional(),
              country: z.string().optional(),
            }),
          )
          .optional(),
      })
      .safeParse(await res.json());
    return body.success ? (body.data.results ?? []) : [];
  });

  app.get('/api/phone/settings', async (req, reply) => {
    if (!need(req, reply, 'settings')) return;
    return deps.settings.read();
  });

  app.patch('/api/phone/settings', async (req, reply) => {
    const d = need(req, reply, 'settings');
    if (!d) return;
    const body = z
      .object({ changes: z.record(z.string().max(60), z.string().max(2000).nullable()).refine((c) => Object.keys(c).length <= 80) })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'That change didn’t look right.' });
    const result = await deps.settings.save(body.data.changes);
    if (!result.ok) return reply.code(400).send({ error: result.problems[0] ?? 'That setting isn’t valid.', problems: result.problems });
    app.log.info(`phone: ${nameOf(d)} changed ${Object.keys(body.data.changes).join(', ')} (${result.applied})`);
    return { applied: result.applied, previous: result.previous };
  });

  // ---------- Devices and invites ----------

  app.get('/api/phone/devices', async (req, reply) => {
    const d = need(req, reply, 'devices');
    if (!d) return;
    return deps.devices.list().map((x) => deviceInfo(x, d));
  });

  app.delete('/api/phone/devices/:id', async (req, reply) => {
    const d = need(req, reply, 'devices');
    if (!d) return;
    const { id } = req.params as { id: string };
    if (!(await deps.devices.remove(id))) return reply.code(404).send({ error: 'Already removed.' });
    app.log.info(`phone: ${nameOf(d)} unpaired a device`);
    return { ok: true };
  });

  app.post('/api/phone/invites', async (req, reply) => {
    const d = need(req, reply, 'devices');
    if (!d) return;
    const body = z.object({ role: z.enum(['grown-up', 'kid', 'guest']) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Who is it for?' });
    const role = body.data.role as Role;
    const ttl = role === 'guest' ? GUEST_HOURS * 3_600_000 : 24 * 3_600_000;
    const { code, expiresAt } = deps.pairing.issue({ from: d.id, role }, ttl);
    const url = `${deps.baseUrl()}/app/#pair=${code}`;
    const qr = await QRCode.toString(url, {
      type: 'svg',
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0b0d14ff', light: '#ffffffff' },
    });
    return {
      code,
      url,
      role,
      expiresAt: new Date(expiresAt).toISOString(),
      qr: `data:image/svg+xml;base64,${Buffer.from(qr).toString('base64')}`,
    };
  });

  app.post('/api/phone/shortcut-keys', async (req, reply) => {
    const d = need(req, reply, 'devices');
    if (!d) return;
    const body = z.object({ name: deviceName }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Name the shortcut.' });
    const created = await deps.devices.create({ name: body.data.name, person: d.person, role: 'shortcut' });
    // Shown once: only its hash is kept.
    return { key: created.key, device: deviceInfo(created.device, d), url: deps.baseUrl() };
  });

  // ---------- Notifications ----------

  app.get('/api/phone/push', async (req, reply) => {
    const d = need(req, reply, 'push');
    if (!d) return;
    return { publicKey: deps.push?.publicKey() ?? null, subscribed: !!d.push, notify: d.notify };
  });

  app.post('/api/phone/push', async (req, reply) => {
    const d = need(req, reply, 'push');
    if (!d) return;
    if (!deps.push) return reply.code(404).send({ error: 'Notifications aren’t available.' });
    const body = z
      .object({
        subscription: z
          .object({
            endpoint: z.string().url().max(1000).refine(isPushService),
            keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
          })
          .nullable()
          .optional(),
        notify: z.object({ events: z.boolean(), lists: z.boolean(), tv: z.boolean() }).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'That subscription didn’t look right.' });
    await deps.devices.update(d.id, {
      ...(body.data.subscription !== undefined ? { push: body.data.subscription } : {}),
      ...(body.data.notify ? { notify: body.data.notify } : {}),
    });
    return { ok: true };
  });

  // ---------- The app itself ----------

  app.get('/', async (_req, reply) => reply.redirect('/app/'));
  if (existsSync(path.join(deps.staticDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: deps.staticDir,
      prefix: '/app/',
      index: 'index.html',
      // Hashed assets never change; the page, the manifest and the service worker are checked each time.
      setHeaders: (res, file) => {
        res.header('cache-control', /[.-][A-Za-z0-9_-]{8}\.(js|css)$/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  } else {
    app.get('/app/', async (_req, reply) => reply.code(503).type('text/plain').send('The phone app has not been built (npm run build).'));
  }

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Not found' }));
  return app;
}
