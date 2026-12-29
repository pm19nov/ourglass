/**
 * The display's entry point: polls the API, builds the context the display draws from, and re-renders on
 * each minute. A failed request keeps the last good data on screen and shows the "Offline" badge.
 *
 *   ?view=week       pin one scene (today, week, month, ambient)
 *   ?at=07:40        pretend it is this time today (household zone); ?at=2026-11-26T07:40 for another day
 *   ?demo=1          add sample events, so a quiet calendar still shows what a busy day looks like
 */
import '@fontsource/inter/200.css';
import '@fontsource/inter/300.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import './styles.css';

import { type Agenda, buildAgenda } from '../../shared/agenda.js';
import { type Countdown, countdowns, type DayPhase, dayPhase, nextUp, type NextUp } from '../../shared/brief.js';
import { setupKey } from '../../shared/remote.js';
import { sampleEvents } from '../../shared/sample.js';
import { dateKey, zonedParts, zonedToInstant } from '../../shared/time.js';
import { setClockFormat } from '../../shared/format.js';
import {
  type CalendarEvent,
  type DisplayConfig,
  PEOPLE,
  type Person,
  type Photo,
  type Sourced,
  type SystemStats,
  type TodoList,
  type ViewName,
  type Weather,
} from '../../shared/types.js';
import { getJson } from './api.js';
import { DEMO } from './demo.js';
import { watchGamepads } from './gamepad.js';
import { createGames } from './games.js';
import { face } from './faces.js';
import { createDisplay } from './glass.js';
import { createJarvis } from './jarvis.js';
import type { JarvisState, VoiceStatus } from '../../shared/voice.js';

export interface Ctx {
  now: Date;
  tz: string;
  config: DisplayConfig;
  weather: Weather | null;
  events: CalendarEvent[];
  photos: Photo[];
  /** Household lists (Todoist): groceries, chores. Empty when none are set up. */
  lists: TodoList[];
  agenda: Agenda;
  phase: DayPhase;
  next: NextUp | null;
  countdowns: Countdown[];
  offline: boolean;
}

const MINUTE = 60_000;
const params = new URLSearchParams(location.search);
const demo = params.get('demo') === '1';
const atParam = params.get('at');

let config: DisplayConfig | null = null;
let weather: Sourced<Weather> | null = null;
let events: Sourced<CalendarEvent[]> | null = null;
let photos: Sourced<Photo[]> | null = null;
let lists: Sourced<TodoList[]> | null = null;
const failing = new Set<string>();
let offsetMs: number | null = null;

/** The display's notion of "now": real time, or the ?at= time, still ticking. */
function now(tz: string): Date {
  if (offsetMs === null) {
    offsetMs = 0;
    const m = atParam?.match(/^(?:(\d{4}-\d{2}-\d{2})T)?(\d{1,2}):(\d{2})$/);
    if (m) {
      const real = new Date();
      offsetMs = zonedToInstant(m[1] ?? dateKey(real, tz), Number(m[2]), Number(m[3]), tz).getTime() - real.getTime();
    }
  }
  return new Date(Date.now() + offsetMs);
}

const stage = document.getElementById('stage')!;
// The ⚙ on the device card opens the phone-setup QR code (no server in the live demo).
const display = createDisplay({
  onMic: DEMO ? null : () => void toggleMic(),
  onSettings: DEMO ? null : () => (config?.phoneApp ? void pairingRequest('start') : void setupRequest('start')),
});
// Jarvis (VOICE=on) sits above everything and takes the remote while it is on screen.
const jarvis = createJarvis((action) => {
  void fetch(`/api/voice/${action}`, { method: 'POST', signal: AbortSignal.timeout(8_000), cache: 'no-store' }).catch((err: unknown) =>
    console.warn('[voice]', err),
  );
});
stage.replaceChildren(display.element, jarvis.element);

/**
 * Draws everything from the latest data. Never throws: a bug in one render must not stop the polling loops or
 * the clock that call it. A failure is logged and counted (enough of them reload the page), and the heartbeat
 * stops once renders keep failing, so the watchdog restarts the browser.
 */
function render(): void {
  try {
    draw();
  } catch (err) {
    console.error('[render] failed', err);
    onPageError();
  }
}

function draw(): void {
  if (!config) return;
  const tz = config.timezone;
  const t = now(tz);
  const all = [...(events?.data ?? []), ...(demo ? sampleEvents(t, tz) : [])];
  const agenda = buildAgenda(all, t, tz);
  const phase = dayPhase(t, tz, config.night);
  stage.className = `stage phase-${phase}`;
  display.update({
    now: t,
    tz,
    config,
    weather: weather?.data ?? null,
    events: all,
    photos: photos?.data ?? [],
    lists: lists?.data ?? [],
    agenda,
    phase,
    next: nextUp(agenda, t),
    countdowns: countdowns(all, t, tz),
    offline: failing.size > 0 || !!weather?.stale || !!events?.stale,
  });
  lastRenderOk = Date.now();
}
let lastRenderOk = 0;

let seenVersion: string | null = null;

/** Polls one endpoint forever, retrying sooner while it fails (but never in a tight loop). */
function poll<T>(
  key: string,
  path: string,
  every: number,
  set: (v: T) => void,
  { timeoutMs, redraw = true }: { timeoutMs?: number; redraw?: boolean } = {},
): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  const tick = async () => {
    if (running) {
      again = true; // a kick during a fetch: fetch once more right after
      return;
    }
    running = true;
    clearTimeout(timer);
    let ok = false;
    try {
      set(await getJson<T>(path, timeoutMs));
      ok = true;
    } catch (err) {
      console.warn(`[poll] ${path} failed`, err);
    }
    running = false;
    // Scheduled first, so nothing below can ever end this loop.
    timer = setTimeout(tick, again ? 0 : ok ? every : Math.min(every, 30_000));
    again = false;
    if (!redraw) return;
    if (ok) failing.delete(key);
    else failing.add(key);
    render();
  };
  // The live stream (a phone added something) can ask for a fetch now rather than at the next poll.
  kicks.set(key, () => void tick());
  void tick();
}
const kicks = new Map<string, () => void>();

/** Re-render on each minute boundary: the clock, "ended" events and the scene schedule all change on the minute. */
function tickClock(): void {
  setTimeout(tickClock, MINUTE - (Date.now() % MINUTE) + 50);
  render();
  nightlyReload();
}

// ---------- Self-healing ----------
// The watchdog (deploy/) restarts the browser if these heartbeats stop: a frozen page, a crashed tab or an
// error page never sends one. The page also repairs itself where it can.

const loadedAt = Date.now();

/** "Alive and drawing": sent every 30 s, but only while renders are succeeding (one runs every minute). */
async function heartbeat(): Promise<void> {
  if (DEMO) return; // no server, no watchdog
  if (Date.now() - lastRenderOk > 2 * MINUTE) return;
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  const heapMb = memory ? Math.round(memory.usedJSHeapSize / 1024 / 1024) : null;
  // A slow leak shouldn't grow forever: start fresh well before it could matter.
  if (heapMb !== null && heapMb > HEAP_RELOAD_MB) void safeReload('memory');
  try {
    await fetch('/api/heartbeat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ view: display.current() ?? 'none', heapMb, uptimeSeconds: Math.round((Date.now() - loadedAt) / 1000) }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // The server is down; the watchdog deals with that.
  }
}
const HEAP_RELOAD_MB = 250;

/** A fresh start every night at 3:30 AM (household time), so nothing can build up over weeks. */
function nightlyReload(): void {
  if (!config || Date.now() - loadedAt < 60 * MINUTE) return;
  const { hour, minute } = zonedParts(new Date(), config.timezone);
  if (hour === 3 && minute === 30) void safeReload('nightly');
}

/** Errors piling up means something is wrong that a reload may fix (at most one reload per 10 minutes). */
const errorTimes: number[] = [];
function onPageError(): void {
  const t = Date.now();
  errorTimes.push(t);
  while (errorTimes.length && t - errorTimes[0]! > 10 * MINUTE) errorTimes.shift();
  if (errorTimes.length >= 20 && t - loadedAt > 10 * MINUTE) void safeReload('errors');
}

/**
 * Reloads only while the server answers: reloading while it is down would swap a working (if imperfect) screen
 * for Chromium's "can't connect" page. If it is down, the next trigger tries again.
 */
let reloading = false;
async function safeReload(reason: string): Promise<void> {
  if (reloading || DEMO) return;
  try {
    const res = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return;
  } catch {
    return;
  }
  reloading = true;
  console.warn(`[self-heal] reloading (${reason})`);
  location.reload();
}
window.addEventListener('error', onPageError);
window.addEventListener('unhandledrejection', onPageError);
setInterval(() => void heartbeat(), 30_000);

/** Scale the fixed 1920×1080 stage to fit the window (a no-op on the TV itself). */
function fitStage(): void {
  const scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
  stage.style.transform = scale === 1 ? '' : `scale(${scale})`;
}

window.addEventListener('resize', fitStage);
fitStage();

if (DEMO) setUpDemo();

/** The public demo: a visible pointer, tap the left or right half to switch screens (phones have no arrow keys). */
function setUpDemo(): void {
  document.body.classList.add('demo');
  if (params.get('clean') === '1') return; // for recordings: no badge
  stage.addEventListener('click', (e) => {
    display.flick(e.clientX < window.innerWidth / 2 ? -1 : 1);
  });
  const badge = document.createElement('a');
  badge.className = 'demo-badge';
  badge.href = 'https://github.com/pm19nov/ourglass';
  badge.textContent = 'Ourglass live demo · tap to switch screens · arrows and Enter to explore · GitHub ↗';
  document.body.append(badge);
}

// A game controller (Xbox, PlayStation 4 or 5) works like the remote: D-pad or left stick, A for OK, B for Back.
const pad = watchGamepads();
// Games mode (GAMES=on): the Xbox / PS button opens the games shelf. While a game is on the TV, the page behind it
// rests: the photo holds still and the controller is the game's.
const games = createGames({
  stage,
  hint: (text, ms) => showRemoteHint(text, ms),
  onPlaying: (playing) => {
    display.pause(playing);
    pad.suspend(playing);
  },
});

let statsStarted = false;
let voiceStarted = false;
let voiceStatus: VoiceStatus | null = null;
function showVoice(status: VoiceStatus): void {
  voiceStatus = status;
  display.voice(status);
}

/** The microphone switch on the device card. */
async function toggleMic(): Promise<void> {
  if (!voiceStatus) return;
  try {
    const res = await fetch('/api/voice/mute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ muted: !voiceStatus.muted }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`mute responded ${res.status}`);
    showVoice((await res.json()) as VoiceStatus);
  } catch (err) {
    console.warn('[voice]', err);
    showRemoteHint('Couldn’t switch the microphone. Try again in a moment.', 6_000);
  }
}

poll<DisplayConfig>('config', '/api/config', MINUTE, (c) => {
  // A restarted server may bring new code or settings: reload to pick them up.
  // Until the reload happens (it waits for the server to answer), keep the old version so the next poll retries.
  if (seenVersion !== null && c.serverVersion !== seenVersion) {
    void safeReload('server restarted');
    return;
  }
  seenVersion = c.serverVersion;
  setClockFormat(c.clock);
  config = c;
  games.enable(c.games === true && !DEMO);
  if (c.voice && !voiceStarted && !DEMO) {
    voiceStarted = true;
    poll<VoiceStatus>('voice', '/api/voice', 30_000, showVoice, { timeoutMs: 5_000, redraw: false });
  }
  if (c.systemStats !== 'off' && !statsStarted) {
    statsStarted = true;
    // Device stats (CPU, memory, temperature) update in place without a full render: a render replays the
    // panes' entrance motion, and stats change too often for that. A failed fetch doesn't count as "offline".
    poll<SystemStats>('system', '/api/system', 20_000, (st) => config && display.system(st, config.systemStats, config.temperatureUnit), {
      timeoutMs: 5_000,
      redraw: false,
    });
  }
});
// ---------- Phone setup: a QR code on the screen while setup is active ----------

interface SetupStatus {
  active: boolean;
  reason: 'first-run' | 'requested' | null;
  url: string | null;
}

let setupCard: HTMLElement | null = null;
let setupStatus: SetupStatus = { active: false, reason: null, url: null };
function showSetup(status: SetupStatus): void {
  setupStatus = status;
  if (!status.active || !status.url) {
    setupCard?.remove();
    setupCard = null;
    return;
  }
  // On first run nothing else can render: showing the QR code counts as drawing (keeps the heartbeat going).
  if (!config) lastRenderOk = Date.now();
  const src = `/api/setup/qr.svg?s=${encodeURIComponent(status.url.slice(-8))}`;
  if (setupCard?.dataset.src === src) return;
  setupCard?.remove();
  const firstRun = status.reason === 'first-run';
  const qr = document.createElement('img');
  qr.className = 'setup-qr';
  qr.alt = 'QR code to open the setup page on your phone';
  qr.src = src;
  const text = document.createElement('div');
  text.className = 'setup-text';
  const title = document.createElement('div');
  title.className = 'setup-title';
  title.textContent = firstRun ? 'Welcome to Ourglass' : 'Change settings';
  const steps = document.createElement('div');
  steps.className = 'setup-steps';
  steps.textContent = 'Scan with your phone’s camera to set things up. Your phone needs to be on the same Wi-Fi.';
  const url = document.createElement('div');
  url.className = 'setup-url';
  url.textContent = status.url.replace(/\?t=.*/, '');
  text.append(title, steps, url);
  if (!firstRun) {
    const close = document.createElement('div');
    close.className = 'setup-close';
    close.textContent = 'Press Back on the remote to close.';
    text.append(close);
  }
  setupCard = document.createElement('div');
  setupCard.className = 'setup-layer';
  setupCard.dataset.src = src;
  const card = document.createElement('div');
  card.className = 'setup-card';
  card.append(qr, text);
  setupCard.append(card);
  stage.append(setupCard);
}
if (!DEMO) poll<SetupStatus>('setup', '/api/setup', 10_000, showSetup, { timeoutMs: 5_000, redraw: false });

// ---------- Settings from the TV remote: ⚙ on the device card opens them (glass.ts); Back closes ----------

let remoteHint: HTMLElement | null = null;
let remoteHintTimer: number | undefined;

/** A small pill at the bottom of the screen for a few seconds. */
function showRemoteHint(text: string, ms: number, person?: Person): void {
  if (!remoteHint) {
    remoteHint = document.createElement('div');
    remoteHint.className = 'remote-hint';
    stage.append(remoteHint);
  }
  const hint = remoteHint;
  // "Priya added Avocado" comes with her face.
  hint.replaceChildren(...(person && config ? [face(config.people, person, 'sm')] : []), text);
  hint.classList.toggle('with-face', !!(person && config));
  // Next frame, so a new pill fades in rather than appearing at full opacity.
  requestAnimationFrame(() => hint.classList.add('shown'));
  clearTimeout(remoteHintTimer);
  remoteHintTimer = window.setTimeout(() => hint.classList.remove('shown'), ms);
}

async function setupRequest(action: 'start' | 'stop'): Promise<void> {
  try {
    const res = await fetch(`/api/setup/${action}`, { method: 'POST', signal: AbortSignal.timeout(8_000), cache: 'no-store' });
    if (!res.ok) throw new Error(`setup ${action} responded ${res.status}`);
    showSetup((await res.json()) as SetupStatus);
  } catch (err) {
    console.warn('[setup]', err);
    if (action === 'start') showRemoteHint('Couldn’t open settings. Try again in a moment.', 6_000);
  }
}

if (!DEMO) {
  // Capture phase: while the QR code shows, it gets the keys before the display does (glass.ts listens later).
  window.addEventListener(
    'keydown',
    (e) => {
      // "Add a phone" works like the setup code: Back closes it, nothing behind it moves.
      if (pairingStatus.active) {
        e.preventDefault();
        e.stopPropagation();
        if (setupKey(e.key, { active: true, reason: 'requested' }) === 'close') void pairingRequest('stop');
        return;
      }
      const action = setupKey(e.key, setupStatus);
      if (!action) return;
      // The remote's Back is the browser's Back key: there's no page to go back to.
      e.preventDefault();
      e.stopPropagation();
      if (action === 'close') void setupRequest('stop');
    },
    true,
  );
}

poll<Sourced<Weather>>('weather', '/api/weather', 5 * MINUTE, (w) => (weather = w));
poll<Sourced<CalendarEvent[]>>('events', '/api/events', 2 * MINUTE, (e) => (events = e));
// The server refreshes Todoist every 2 minutes; asking each minute shows a change within about 3.
poll<Sourced<TodoList[]>>('lists', '/api/lists', MINUTE, (l) => (lists = l));
// The very first album sync downloads every photo, which can take a minute or two on the Pi.
poll<Sourced<Photo[]>>('photos', '/api/photos', 5 * MINUTE, (p) => (photos = p), { timeoutMs: 3 * MINUTE });
tickClock();

// ---------- The phone app: "Add a phone" on the TV, and the live stream from the server ----------

interface PairingStatus {
  active: boolean;
  url: string | null;
}
let pairingStatus: PairingStatus = { active: false, url: null };
let pairingCard: HTMLElement | null = null;

function showPairing(status: PairingStatus): void {
  pairingStatus = status;
  if (!status.active || !status.url) {
    pairingCard?.remove();
    pairingCard = null;
    return;
  }
  const src = `/api/phone-pairing/qr.svg?s=${encodeURIComponent(status.url.slice(-8))}`;
  if (pairingCard?.dataset.src === src) return;
  pairingCard?.remove();
  const qr = document.createElement('img');
  qr.className = 'setup-qr';
  qr.alt = 'QR code to add a phone';
  qr.src = src;
  const text = document.createElement('div');
  text.className = 'setup-text';
  const title = document.createElement('div');
  title.className = 'setup-title';
  title.textContent = 'Add a phone';
  const steps = document.createElement('div');
  steps.className = 'setup-steps';
  steps.textContent = 'Scan with your phone’s camera. Ourglass opens on your phone: the remote, lists, photos and settings.';
  const close = document.createElement('div');
  close.className = 'setup-close';
  close.textContent = 'Press Back on the remote to close.';
  text.append(title, steps, close);
  pairingCard = document.createElement('div');
  pairingCard.className = 'setup-layer';
  pairingCard.dataset.src = src;
  const card = document.createElement('div');
  card.className = 'setup-card';
  card.append(qr, text);
  pairingCard.append(card);
  stage.append(pairingCard);
}

async function pairingRequest(action: 'start' | 'stop'): Promise<void> {
  try {
    const res = await fetch(`/api/phone-pairing/${action}`, { method: 'POST', signal: AbortSignal.timeout(8_000), cache: 'no-store' });
    if (!res.ok) throw new Error(`pairing ${action} responded ${res.status}`);
    showPairing((await res.json()) as PairingStatus);
  } catch (err) {
    console.warn('[pairing]', err);
    if (action === 'start') showRemoteHint('Couldn’t show the code. Try again in a moment.', 6_000);
  }
}

if (!DEMO) {
  // A paired phone pairs its first family member's phone within seconds; the code expires after 10 minutes.
  setInterval(() => {
    if (!pairingStatus.active) return;
    void getJson<PairingStatus>('/api/phone-pairing', 5_000).then(showPairing, () => {});
  }, 5_000);
  connectStream();
}

/**
 * The live channel (GET /api/display/stream): a phone's remote keys, "show this", and "fetch that again now".
 * EventSource reconnects by itself; while it is down, polling carries on as before.
 */
function connectStream(): void {
  if (typeof EventSource === 'undefined') return;
  const es = new EventSource('/api/display/stream');
  const on = <T>(type: string, handle: (data: T) => void) =>
    es.addEventListener(type, (e) => {
      try {
        handle(JSON.parse((e as MessageEvent<string>).data) as T);
      } catch (err) {
        console.warn('[stream]', type, err);
      }
    });
  on<{ key: string }>('key', ({ key }) => {
    // Exactly what a TV remote or a game pad does (from the focused element, so capture listeners see it too).
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  on<{ view: ViewName }>('view', ({ view }) => display.show(view));
  on<{ source: string }>('refresh', ({ source }) => kicks.get(source)?.());
  on<Record<string, never>>('config', () => kicks.get('config')?.());
  on<{ text: string; person?: Person }>('toast', ({ text, person }) =>
    showRemoteHint(String(text).slice(0, 120), 5_000, person && PEOPLE.includes(person) ? person : undefined),
  );
  on<JarvisState>('jarvis', (state) => jarvis.show(state, config?.people ?? null));
  on<{ level: number }>('voice-level', ({ level }) => jarvis.level(level));
  on<{ id: string }>('photo', ({ id }) => {
    // "Show on the TV now": the photo screen, with this photo, so the whole family sees it.
    const reveal = () => {
      if (!display.showPhoto(id)) return false;
      display.show('ambient');
      return true;
    };
    if (reveal()) return;
    // Just uploaded: fetch the photo list, then show it.
    kicks.get('photos')?.();
    let tries = 0;
    const retry = setInterval(() => {
      if (reveal() || ++tries > 10) clearInterval(retry);
    }, 1_000);
  });
}
