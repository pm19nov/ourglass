import { statfs } from 'node:fs/promises';
import path from 'node:path';
import type { CalendarEvent, TodoList, Weather } from '../../shared/types.js';
import { formatTime, setClockFormat } from '../../shared/format.js';
import { buildApp, type Sources } from './app.js';
import { Assistant } from './assistant.js';
import { CachedSource } from './cache.js';
import { CalDavClient } from './calendar/caldav.js';
import { fetchFeedEvents } from './calendar/feeds.js';
import { calendarEventsSchema, calendarWindow, fetchHouseholdEvents, mergeEvents, yearWindow } from './calendar/household.js';
import { EventWriter } from './calendar/write.js';
import { sampleEvents } from '../../shared/sample.js';
import { type Config, loadConfig } from './config.js';
import { DisplayStream } from './display-stream.js';
import { loadEnv } from './env.js';
import { AccessVerifier } from './phone/access.js';
import { buildPhoneApp } from './phone/app.js';
import { DeviceStore, PairingCodes } from './phone/devices.js';
import { EventReminders, PushService } from './phone/push.js';
import { UploadStore } from './phone/uploads.js';
import { SettingsStore } from './settings-store.js';
import { CombinedAlbumClient, FolderAlbumClient } from './photos/folder.js';
import { type AlbumClient, ICloudAlbumClient } from './photos/icloud.js';
import { downloadImage, type StoredPhoto, storedPhotosSchema, syncAlbum } from './photos/library.js';
import { processPhoto } from './photos/process.js';
import { buildSetupOnlyApp } from './setup/routes.js';
import { DEFAULT_SETUP_PORT, lanAddress, SetupManager } from './setup/setup.js';
import { appVersion } from './release.js';
import { SystemMonitor } from './system.js';
import { CecController, readHdmiConnected } from './tv/cec.js';
import { TvManager } from './tv/tv.js';
import { addTask, announcements, closeTask, deleteTask, fetchTodoLists, reopenTask, todoListsSchema } from './todoist.js';
import { TickLog } from './ticks.js';
import { FaceStore } from './faces.js';
import { JoystickActivity } from './games/activity.js';
import { GameLauncher } from './games/launcher.js';
import { GameLibrary } from './games/library.js';
import { controllerConnected, DEBIAN_RETROARCH, detectHdmiAudioDevice } from './games/retroarch.js';
import { startVoice } from './voice/index.js';
import { fetchWeather, weatherSchema } from './weather.js';

loadEnv();

/** Exit code meaning "restart me with the new settings": systemd restarts on any exit, scripts/start.sh on this one. */
const RESTART = 75;
const ENV_FILE = path.resolve('.env');
const SETUP_PORT = Number(process.env.SETUP_PORT) || DEFAULT_SETUP_PORT;
const restartAfterSetup = () => {
  console.log('settings saved: restarting');
  process.exit(RESTART);
};

// First run: nothing configured yet, so show a QR code on the screen and wait for the phone to fill in the settings.
if (!process.env.LATITUDE?.trim() || !process.env.LONGITUDE?.trim()) await firstRun();

async function firstRun(): Promise<never> {
  const setup = new SetupManager({ envFile: ENV_FILE, port: SETUP_PORT, onSaved: restartAfterSetup, log: (m) => console.log(m) });
  const app = await buildSetupOnlyApp({ staticDir: path.resolve(process.env.STATIC_DIR ?? './dist/web'), setup });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void setup.stop().finally(() => process.exit(0)));
  await app.listen({ port: Number(process.env.PORT) || 8787, host: process.env.HOST || '127.0.0.1' });
  // If the setup port is taken, say so and keep trying (the screen stays up; crashing would just loop).
  for (;;) {
    try {
      await setup.start('first-run');
      break;
    } catch (err) {
      console.error(
        `could not open the phone setup page on port ${SETUP_PORT} (${(err as Error).message}); set SETUP_PORT in .env. Retrying in 30 s.`,
      );
      await new Promise((r) => setTimeout(r, 30_000));
    }
  }
  console.log('Ourglass is not set up yet: scan the QR code on the screen with your phone (same Wi-Fi).');
  return new Promise<never>(() => {}); // runs until setup saves and restarts the process
}

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  // A configuration mistake won't fix itself: say what's wrong and stop (exit 78 = EX_CONFIG; the systemd unit
  // doesn't restart on it, so the journal shows this message instead of a restart loop).
  console.error(err instanceof Error ? err.message : err);
  process.exit(78);
}

// Anything unexpected: log it and exit, so systemd starts a clean process within seconds
// (rather than limping on in an unknown state).
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(event, (err) => {
    console.error(`fatal: ${event}`, err);
    process.exit(1);
  });
}
const MINUTE = 60_000;

/** The display's calendars; with `year`, the same ones 18 months ahead, for Jarvis to look things up in. */
function calendarSources(year = false): CachedSource<CalendarEvent[]>[] {
  const { accounts, serverUrl, hidden, family, kids, meals, feeds } = config.calendar;
  const log = (msg: string, err: unknown) => app.log.warn({ err }, msg);
  const range = () => (year ? yearWindow : calendarWindow)(new Date(), config.timezone);
  const [prefix, slow] = year ? ['year-', 36] : ['', 1];
  const feedSources = feeds.map(
    (feed) =>
      new CachedSource<CalendarEvent[]>({
        name: `calendar link${year ? ' (year ahead)' : ''}: ${feed.name}`,
        file: path.join(config.dataDir, 'cache', `${prefix}feed-${feed.key}.json`),
        ttlMs: 15 * slow * MINUTE,
        retryAfterMs: 5 * MINUTE,
        fetch: () => fetchFeedEvents(feed, new Date(), config.timezone, fetch, log, range()),
        parse: (raw) => calendarEventsSchema.parse(raw),
        onError: log,
      }),
  );
  if (accounts.length === 0) {
    // Sample events only while nothing real is configured.
    if (feedSources.length > 0) return feedSources;
    return [
      new CachedSource<CalendarEvent[]>({
        name: 'calendar (sample)',
        file: null,
        ttlMs: 5 * MINUTE,
        retryAfterMs: MINUTE,
        fetch: async () => sampleEvents(new Date(), config.timezone),
        parse: (raw) => calendarEventsSchema.parse(raw),
        onError: log,
      }),
    ];
  }
  const clients = accounts.map((a) => ({ person: a.person, client: new CalDavClient(a.username, a.password, serverUrl) }));
  return [
    new CachedSource<CalendarEvent[]>({
      name: `calendar: iCloud${year ? ' (year ahead)' : ''}`,
      file: path.join(config.dataDir, 'cache', `${prefix}calendar.json`),
      ttlMs: 5 * slow * MINUTE,
      retryAfterMs: 2 * MINUTE,
      fetch: () => fetchHouseholdEvents(clients, { hidden, family, kids, meals }, new Date(), config.timezone, log, range()),
      parse: (raw) => calendarEventsSchema.parse(raw),
      onError: log,
    }),
    ...feedSources,
  ];
}

function photoSource(): CachedSource<StoredPhoto[]> {
  const { albumUrl, folder: folderPath } = config.photos;
  const folder = folderPath ? new FolderAlbumClient(folderPath) : null;
  const clients: AlbumClient[] = [...(albumUrl ? [new ICloudAlbumClient(albumUrl)] : []), ...(folder ? [folder] : [])];
  const client = clients.length === 0 ? null : clients.length === 1 ? clients[0]! : new CombinedAlbumClient(clients);
  const source: CachedSource<StoredPhoto[]> = new CachedSource<StoredPhoto[]>({
    name: client ? 'photos' : 'photos (none configured)',
    // Bump the version when stored photos change shape (v2: blurred copies), forcing a resync on upgrade.
    file: path.join(config.photos.dir, 'manifest.v2.json'),
    // One small request to iCloud; only new photos are downloaded. Removals show up within 10 minutes.
    ttlMs: 10 * MINUTE,
    retryAfterMs: 5 * MINUTE,
    // The first sync downloads and processes every photo (about a second each on a Pi).
    timeoutMs: 30 * MINUTE,
    fetch: async () => {
      if (!client) return [];
      // A sync abandoned by the cache's timeout may still be running: never let two write the same files.
      if (syncing) throw new Error('previous photo sync is still running');
      syncing = true;
      try {
        return await sync(client);
      } finally {
        syncing = false;
      }
    },
    parse: (raw) => storedPhotosSchema.parse(raw),
    onError: (msg, err) => app.log.warn({ err }, msg),
  });
  let syncing = false;
  const sync = async (client: AlbumClient) => {
    const photos = await syncAlbum({
      client,
      dir: config.photos.dir,
      previous: source.current() ?? [],
      download: (url) => (url.startsWith('file:') && folder ? folder.read(url) : downloadImage(url)),
      process: processPhoto,
      log: (msg, err) => app.log.warn({ err }, msg),
    });
    app.log.info(`photos: ${photos.length} in album`);
    return photos;
  };
  return source;
}

/** Who ticked what off from a phone (Todoist only knows the shared token did). */
const ticks = new TickLog(path.join(config.phone.dir, 'ticks.json'));
await ticks.load();

const names = () => ({ you: config.names.you, partner: config.names.partner, kids: config.names.kids, family: config.names.family });

function listSource(): CachedSource<TodoList[]> | undefined {
  const { todoistToken: token, todoist: lists } = config.lists;
  if (!token) return undefined;
  /** The last lists seen, to announce what's new on the TV ("Priya added Avocado"). */
  let previous: TodoList[] | null = null;
  // A TODOIST_LISTS name that matches nothing is logged once, not on every refresh.
  const warned = new Set<string>();
  const warn = (msg: string) => {
    if (warned.has(msg)) return;
    warned.add(msg);
    app.log.warn(msg);
  };
  return new CachedSource<TodoList[]>({
    name: 'lists: Todoist',
    file: path.join(config.dataDir, 'cache', 'todoist.json'),
    // Something added at the shop shows up at home within a couple of minutes; 3 small GETs each time.
    ttlMs: 2 * MINUTE,
    retryAfterMs: 2 * MINUTE,
    fetch: async () => {
      const next = await fetchTodoLists({
        token,
        lists,
        warn,
        people: { names, timeZone: config.timezone, weekStart: config.display.weekStart, ticks: () => ticks.map() },
      });
      for (const a of announcements(previous, next, names(), Date.now())) stream.send({ type: 'toast', ...a });
      previous = next;
      return next;
    },
    parse: (raw) => todoListsSchema.parse(raw),
    onError: (msg, err) => app.log.warn({ err }, msg),
  });
}

const sources: Sources = {
  weather: new CachedSource<Weather>({
    name: 'weather',
    // One file per unit, so switching TEMPERATURE_UNIT never shows the old unit's numbers.
    file: path.join(config.dataDir, 'cache', `weather-${config.display.temperatureUnit}.json`),
    ttlMs: 15 * MINUTE,
    retryAfterMs: 2 * MINUTE,
    fetch: () => fetchWeather({ ...config, temperatureUnit: config.display.temperatureUnit }),
    parse: (raw) => weatherSchema.parse(raw),
    onError: (msg, err) => app.log.warn({ err }, msg),
  }),
  events: calendarSources(),
  photos: photoSource(),
  lists: listSource(),
};

const system = new SystemMonitor().start();

// `npm run setup` (or POST /api/setup/start from this device) opens the phone settings page again.
const setup = new SetupManager({ envFile: ENV_FILE, port: SETUP_PORT, onSaved: restartAfterSetup, log: (m) => app.log.info(m) });

// Games mode: the shelf (the games folder) and the launcher (RetroArch, one game at a time, as its own systemd unit).
const games = config.games.enabled ? gamesMode() : undefined;

function gamesMode() {
  const { dir, stateDir, coverCacheDir, audioDevice } = config.games;
  const log = (m: string) => app.log.info(m);
  const library = new GameLibrary({ dir, cacheDir: coverCacheDir, log });
  const launcher = new GameLauncher({
    library,
    paths: { ...DEBIAN_RETROARCH, savesDir: path.join(stateDir, 'saves'), statesDir: path.join(stateDir, 'states'), stateDir },
    audioDevice: async () => audioDevice ?? (await detectHdmiAudioDevice()),
    controllerConnected: () => controllerConnected(),
    activity: new JoystickActivity(),
    stateDir,
    log,
  });
  return { library, launcher };
}

// The live channel to the display: the phone app's remote, refreshes and toasts.
const stream = new DisplayStream();

// The family phone app (PHONE_APP=on): its stores are made here, its own listener further down.
// A damaged phone file must never take the TV down with it: the phone app stays off and the log says why.
const phone = config.phone.enabled
  ? await phoneStores().catch((err: unknown) => {
      console.error(`phone app off: ${(err as Error).message}`);
      return undefined;
    })
  : undefined;

async function phoneStores() {
  const devices = new DeviceStore(path.join(config.phone.dir, 'devices.json'));
  await devices.load();
  const uploads = new UploadStore({
    photosDir: config.photos.dir,
    stateFile: path.join(config.phone.dir, 'uploads.json'),
    process: processPhoto,
  });
  await uploads.load();
  const baseUrl = () => config.phone.url ?? `http://${lanAddress()}:${config.phone.port}`;
  return { devices, uploads, pairing: new PairingCodes(), baseUrl };
}

// Each person's face (set from a phone), for the TV.
const faces = new FaceStore(path.join(config.dataDir, 'faces'));
await faces.load();

// Adding events to iCloud, from a phone or by voice.
const eventWriter = config.calendar.accounts.length
  ? new EventWriter({
      accounts: config.calendar.accounts.map((a) => ({
        person: a.person,
        client: new CalDavClient(a.username, a.password, config.calendar.serverUrl),
      })),
      skip: [...config.calendar.hidden, ...config.calendar.meals],
      timezone: () => config.timezone,
    })
  : null;

/** What Jarvis may say about Ourglass itself (server/src/voice/about.ts). */
async function aboutOurglass() {
  const disk = await statfs(config.dataDir).catch(() => null);
  const toGb = (blocks: number) => Math.round((blocks * disk!.bsize) / 1024 ** 3);
  const all = [sources.weather, ...sources.events, sources.photos, ...(sources.lists ? [sources.lists] : [])];
  return {
    place: config.locationName,
    worldClocks: config.display.worldClocks,
    system: await system.current().catch(() => null),
    disk: disk && { freeGb: toGb(disk.bavail), totalGb: toGb(disk.blocks) },
    version: appVersion() ?? 'unknown',
    view: app.displayStatus?.()?.view ?? null,
    views: config.views,
    tv: config.tv.control ? { onAt: config.tv.schedule.onAt, offAt: config.tv.schedule.offAt } : null,
    photos: (sources.photos.current()?.length ?? 0) + (phone?.uploads.list().length ?? 0),
    behind: all
      .map((s) => s.status())
      .filter((s) => s.stale || !s.fetchedAt)
      .map((s) => s.name.replace(/:.*/, '')),
    games: games ? (await games.library.list()).map((g) => g.title) : null,
    phones: phone ? phone.devices.list().length : null,
  };
}

// Jarvis, the voice assistant (VOICE=on). Like the phone app, a problem here never takes the TV down with it.
const yearAhead = config.voice ? calendarSources(true) : [];
const voice = config.voice
  ? await startVoice({
      config,
      settings: config.voice,
      names,
      stream,
      sources,
      yearAhead,
      events: eventWriter,
      todoist: { addTask, closeTask, reopenTask, deleteTask },
      about: aboutOurglass,
      busy: () => games?.launcher.busy() ?? false,
      log: (m) => app.log.info(m),
    }).catch((err: unknown) => {
      console.error(`voice off: ${(err as Error).message}`);
      return undefined;
    })
  : undefined;

const app = await buildApp({
  config,
  faces,
  logger: { level: config.logLevel },
  sources,
  system,
  setup,
  tv: () => tv?.status() ?? null,
  stream,
  ...(games ? { games } : {}),
  ...(phone ? { phone } : {}),
  ...(voice ? { voice: voice.controls } : {}),
});

// TV on/off over HDMI-CEC: wakes the TV after a reboot (during the "on" hours) and follows the schedule.
const tv = config.tv.control
  ? new TvManager({
      cec: new CecController(),
      schedule: config.tv.schedule,
      timezone: config.timezone,
      log: (m) => app.log.info(m),
      busy: () => games?.launcher.busy() ?? false,
      hdmi: () => readHdmiConnected(),
      onWakeFailed: () =>
        void push?.notify('tv', {
          title: 'The TV didn’t switch on',
          body: 'It may be in deep standby. Switch it on once with its own remote.',
          tag: 'tv-wake',
        }),
    }).start()
  : null;

// ---------- The family phone app: its own listener (the only port a tunnel may point at) ----------

const push = phone
  ? new PushService({
      file: path.join(config.phone.dir, 'vapid.json'),
      subject: phone.baseUrl(),
      devices: phone.devices,
      log: (m) => app.log.warn(m),
    })
  : null;
if (push) await push.init();

const reminders =
  phone && push
    ? new EventReminders({
        push,
        events: async () => {
          const results = await Promise.allSettled(sources.events.map((s) => s.get()));
          return mergeEvents(results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.data] : [])));
        },
        people: () => ({ you: config.names.you, partner: config.names.partner, kids: config.names.kids, family: config.names.family }),
        formatTime: (iso) => {
          setClockFormat(config.display.clock);
          return formatTime(new Date(iso), config.timezone);
        },
        log: (m) => app.log.warn(m),
      }).start()
    : null;

const phoneApp = phone ? await startPhoneApp(phone) : null;

async function startPhoneApp(stores: NonNullable<typeof phone>) {
  const settings = new SettingsStore({
    envFile: ENV_FILE,
    config,
    onLive: () => stream.send({ type: 'config' }),
    // Answer the phone first, then restart with the new settings (exit 75, as after the setup page).
    onRestart: () => setTimeout(restartAfterSetup, 400).unref(),
  });
  const access = config.phone.access
    ? new AccessVerifier({ teamDomain: config.phone.access.teamDomain, aud: config.phone.access.aud, log: (m) => app.log.warn(m) })
    : null;
  if (!access && config.phone.url)
    app.log.warn('phone: PHONE_URL is set without Cloudflare Access (CF_ACCESS_TEAM): only device keys protect it');
  const phoneServer = await buildPhoneApp({
    config,
    devices: stores.devices,
    pairing: stores.pairing,
    access,
    stream,
    sources,
    settings,
    uploads: stores.uploads,
    events: eventWriter,
    assistant: config.phone.assistant.apiKey ? new Assistant(config.phone.assistant.apiKey, config.phone.assistant.model) : null,
    push,
    ticks,
    faces,
    tv: tv
      ? {
          wake: () => tv.wakeWithRetry(),
          off: () => tv.switchOff(),
          status: () => ({ control: true, lastAction: tv.status().lastAction }),
        }
      : null,
    display: () => {
      const d = app.displayStatus?.();
      return d ? { view: d.view, lastSeenSecondsAgo: d.lastSeenSecondsAgo } : null;
    },
    staticDir: path.join(path.dirname(config.staticDir), 'phone'),
    thumbsDir: path.join(config.dataDir, 'cache', 'thumbs'),
    baseUrl: stores.baseUrl,
    logger: { level: config.logLevel },
  });
  await phoneServer.listen({ port: config.phone.port, host: config.phone.host });
  app.log.info(`phone app: listening on ${config.phone.host}:${config.phone.port} (${stores.baseUrl()}/app/)`);
  return phoneServer;
}

// Graceful shutdown so systemd restarts are clean.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info(`${signal} received, shutting down`);
    system.stop();
    tv?.stop();
    games?.launcher.close(); // a game keeps running; the next server picks it up
    voice?.close();
    void setup.stop();
    reminders?.stop();
    stream.close();
    void phoneApp?.close();
    // Never hang on shutdown: systemd would wait 90 s before killing us.
    setTimeout(() => process.exit(1), 5_000).unref();
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

await app.listen({ port: config.port, host: config.host });
voice?.listen();
// A game still on the TV from before a restart (a deploy, a crash) is watched again.
if (games) void games.launcher.recover();

// Keep caches warm so the display (and the health page) never wait on a cold fetch.
// get() only refetches when data is past its TTL; failures are already logged and cached.
const warm = () => {
  for (const source of [sources.weather, ...sources.events, sources.photos, ...yearAhead, ...(sources.lists ? [sources.lists] : [])]) {
    source.get().catch(() => {});
  }
};
warm();
setInterval(warm, MINUTE).unref();
