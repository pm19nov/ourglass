import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, LogController } from 'fastify';
import { z } from 'zod';
import type { CalendarEvent, DisplayConfig, Person, Photo, Sourced, SystemStats, TodoList, Weather } from '../../shared/types.js';
import { type CachedSource, SourceUnavailableError } from './cache.js';
import { mergeEvents, withoutNotesIf } from './calendar/household.js';
import type { Config } from './config.js';
import type { GameLauncher } from './games/launcher.js';
import type { GameLibrary } from './games/library.js';
import type { DisplayStream } from './display-stream.js';
import type { FaceStore } from './faces.js';
import { registerGameRoutes } from './games/routes.js';
import type { PairingCodes } from './phone/devices.js';
import { registerPairingRoutes } from './phone/pairing-routes.js';
import type { UploadStore } from './phone/uploads.js';
import type { StoredPhoto } from './photos/library.js';
import { currentRelease } from './release.js';
import { registerSetupRoutes } from './setup/routes.js';
import type { SetupManager } from './setup/setup.js';
import type { SystemMonitor } from './system.js';
import { registerVoiceRoutes, type VoiceControls } from './voice/routes.js';

export interface Sources {
  weather: CachedSource<Weather>;
  /** iCloud (or sample data) plus one source per calendar link; each caches and fails independently. */
  events: CachedSource<CalendarEvent[]>[];
  photos: CachedSource<StoredPhoto[]>;
  /** Household lists (Todoist); absent when no token is set. */
  lists?: CachedSource<TodoList[]>;
}

export interface AppOptions {
  config: Config;
  sources: Sources;
  /** Device stats for the display's stats pill and /api/health; omitted in tests that don't need them. */
  system?: Pick<SystemMonitor, 'current'>;
  /** Phone setup (QR code on the screen). */
  setup?: SetupManager;
  /** TV control status for /api/health (null when switched off). */
  tv?: () => unknown;
  /** Games mode (GAMES=on). */
  games?: { library: GameLibrary; launcher: GameLauncher };
  /** The live channel to the display (phone app: remote keys, refreshes, toasts). */
  stream?: DisplayStream;
  /** The phone app (PHONE_APP=on): photos from phones, hidden photos, and "Add a phone" on the TV. */
  phone?: { uploads: UploadStore; pairing: PairingCodes; baseUrl: () => string };
  /** Each person's face, set from a phone. */
  faces?: FaceStore;
  /** Jarvis, the voice assistant (VOICE=on). */
  voice?: VoiceControls;
  logger?: boolean | { level: string };
}

/**
 * Headers Cloudflare adds to everything it forwards. The main server only ever serves this device (the display,
 * `npm run setup`) and trusts requests from 127.0.0.1; a tunnel also connects from 127.0.0.1. So a request carrying
 * these came through a tunnel pointed at the wrong port, and is refused outright: tunnels belong on PHONE_PORT.
 */
export const TUNNEL_HEADERS = ['cf-ray', 'cf-connecting-ip', 'cf-access-jwt-assertion', 'cf-ipcountry', 'cdn-loop'];

export function refuseTunnelled(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    if (TUNNEL_HEADERS.some((h) => req.headers[h] !== undefined)) {
      req.log.warn('refused a request that came through a tunnel to the main port (point the tunnel at PHONE_PORT)');
      return reply.code(403).send({ error: 'Not reachable through a tunnel. Point the tunnel at the phone app port.' });
    }
  });
}

export const startedAt = Date.now();
/** Which release is running (null in a plain checkout); deploy/activate.sh checks it after switching. */
export const release = currentRelease();

/** What the display reports every 30 s, proving it is alive and drawing (the watchdog restarts it if this stops). */
const heartbeatSchema = z.object({
  view: z.string().max(16),
  heapMb: z.number().nonnegative().max(100_000).nullable(),
  uptimeSeconds: z.number().nonnegative(),
});
type Heartbeat = z.infer<typeof heartbeatSchema>;

export async function buildApp({
  config,
  sources,
  system,
  setup,
  tv,
  games,
  stream,
  phone,
  faces,
  voice,
  logger = false,
}: AppOptions): Promise<FastifyInstance> {
  // Routine polling (the display asks every few seconds) isn't logged: on a Pi that would be ~30k journal lines a
  // day. Errors and warnings still are.
  const app = Fastify({ logger, logController: quietRequests() });
  refuseTunnelled(app);

  // Data must always be live from our own cache, never from the browser's HTTP cache.
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof SourceUnavailableError) {
      req.log.warn(err.message);
      return reply.code(503).send({ error: err.message });
    }
    // Client mistakes (bad JSON, too large, not found) keep their 4xx code; only real faults are 500s.
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ error: 'Internal error' });
  });

  const withFace = (p: Person, name: string) => {
    const face = faces?.url(p);
    return face ? { name, face } : { name };
  };

  app.get('/api/config', async (): Promise<DisplayConfig> => ({
    timezone: config.timezone,
    locationName: config.locationName,
    people: {
      you: withFace('you', config.names.you),
      partner: withFace('partner', config.names.partner),
      kids: withFace('kids', config.names.kids),
      family: { name: config.names.family },
    },
    photoIntervalSeconds: config.photos.intervalSeconds,
    views: config.views,
    ...config.display,
    night: config.night,
    games: games !== undefined,
    phoneApp: phone !== undefined,
    voice: voice !== undefined,
    serverVersion: String(startedAt),
  }));

  app.get('/api/weather', () => sources.weather.get());
  app.get('/api/events', async (): Promise<Sourced<CalendarEvent[]>> => {
    const results = await Promise.allSettled(sources.events.map((s) => s.get()));
    const ok = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    if (ok.length === 0) {
      const first = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      throw first?.reason ?? new SourceUnavailableError('calendar', 'no calendars configured');
    }
    // One feed being down shouldn't blank the others: show what we have, flagged as stale.
    return {
      data: withoutNotesIf(!config.calendar.notes, mergeEvents(ok.map((r) => r.data))),
      fetchedAt: ok.map((r) => r.fetchedAt).sort()[0]!,
      stale: ok.length < results.length || ok.some((r) => r.stale),
      source: 'calendar',
    };
  });

  app.get('/api/photos', async (): Promise<Sourced<Photo[]>> => {
    const stored = await (phone && phone.uploads.list().length > 0
      ? // Photos from phones show even while the album can't be reached.
        sources.photos
          .get()
          .catch(() => ({ data: [] as StoredPhoto[], fetchedAt: new Date().toISOString(), stale: true, source: 'photos' }))
      : sources.photos.get());
    const hidden = phone?.uploads.hiddenIds();
    const all = [...(phone?.uploads.list() ?? []), ...stored.data].filter((p) => !hidden?.has(p.id));
    return {
      ...stored,
      // `source` and the upload fields are internal bookkeeping; the display gets just what it draws.
      data: all.map((p) => ({
        id: p.id,
        width: p.width,
        height: p.height,
        takenAt: p.takenAt,
        caption: p.caption,
        focusX: p.focusX,
        focusY: p.focusY,
        url: `/photos/${p.id}.jpg`,
        blurUrl: `/photos/${p.id}.blur.jpg`,
      })),
    };
  });

  // No lists configured is not an error: the display just shows no list pane.
  app.get('/api/lists', async (): Promise<Sourced<TodoList[]>> =>
    sources.lists ? sources.lists.get() : { data: [], fetchedAt: new Date(startedAt).toISOString(), stale: false, source: 'lists' },
  );

  mkdirSync(config.photos.dir, { recursive: true });
  // Photo files are named by their iCloud id and never change, so browsers may cache them.
  // Only *.jpg directly in the folder is reachable; nothing else in the data directory is served.
  await app.register(fastifyStatic, {
    root: config.photos.dir,
    prefix: '/photos/',
    decorateReply: false,
    index: false,
    maxAge: '7d',
    immutable: true,
    allowedPath: (pathName) => /^\/[A-Za-z0-9-]{1,100}(\.blur)?\.jpg$/.test(pathName),
  });

  if (faces) {
    // Faces change rarely and their URLs carry a version, so they may be cached for good.
    await app.register(fastifyStatic, {
      root: faces.dir,
      prefix: '/faces/',
      decorateReply: false,
      index: false,
      maxAge: '7d',
      immutable: true,
      allowedPath: (pathName) => /^\/(you|partner|kids)\.jpg$/.test(pathName),
    });
  }

  app.get('/api/system', async (_req, reply): Promise<SystemStats | undefined> => {
    if (!system) return reply.code(404).send({ error: 'system stats are not available' });
    return system.current();
  });

  const display = registerHeartbeat(app);
  app.decorate('displayStatus', display);
  if (setup) registerSetupRoutes(app, setup);
  if (games) registerGameRoutes(app, games.library, games.launcher);
  if (stream) stream.register(app);
  if (voice) registerVoiceRoutes(app, voice);
  if (phone) registerPairingRoutes(app, phone.pairing, phone.baseUrl);

  // `ok` is about data (false while offline with nothing cached); the watchdog only needs this to answer,
  // plus `display.lastSeenSecondsAgo` to know the screen is still drawing.
  app.get('/api/health', async () => {
    const statuses = [
      sources.weather.status(),
      ...sources.events.map((s) => s.status()),
      sources.photos.status(),
      ...(sources.lists ? [sources.lists.status()] : []),
    ];
    return {
      ok: statuses.every((s) => s.fetchedAt !== null),
      release,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      display: display(),
      system: system ? await system.current() : null,
      tv: tv ? tv() : null,
      // While a game is on the TV the watchdog leaves the browser alone (a restart would put it over the game).
      game: games ? { playing: games.launcher.busy(), title: games.launcher.status().playing?.title ?? null } : null,
      voice: voice ? voice.status() : null,
      sources: statuses,
    };
  });

  // In production the built display is served from here; in development Vite serves it.
  if (existsSync(path.join(config.staticDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: config.staticDir });
  }

  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** The display's last heartbeat (what it shows, how long ago); null before the first one. */
    displayStatus?: () => DisplayStatus | null;
  }
}

export interface DisplayStatus {
  lastSeenSecondsAgo: number;
  view: string;
  heapMb: number | null;
  uptimeSeconds: number;
}

/**
 * POST /api/heartbeat: the display reports every 30 s that it is alive and drawing. Returns what /api/health shows
 * (the watchdog restarts the browser when it goes quiet).
 */
export function registerHeartbeat(app: FastifyInstance): () => DisplayStatus | null {
  let last: (Heartbeat & { at: number }) | null = null;
  app.post('/api/heartbeat', { bodyLimit: 1024 }, async (req, reply) => {
    const parsed = heartbeatSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid heartbeat' });
    last = { ...parsed.data, at: Date.now() };
    return reply.code(204).send();
  });
  return () =>
    last
      ? {
          lastSeenSecondsAgo: Math.round((Date.now() - last.at) / 1000),
          view: last.view,
          heapMb: last.heapMb,
          uptimeSeconds: last.uptimeSeconds,
        }
      : null;
}

/** No per-request log lines (the display polls every few seconds); warnings and errors are still logged. */
export function quietRequests(): LogController {
  return new LogController({ disableRequestLogging: true });
}
