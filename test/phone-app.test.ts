import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '../shared/phone.js';
import type { TodoList, Weather } from '../shared/types.js';
import { buildApp, type Sources } from '../server/src/app.js';
import { CachedSource } from '../server/src/cache.js';
import { type Config, loadConfig } from '../server/src/config.js';
import { DisplayStream, type DisplayEvent } from '../server/src/display-stream.js';
import { buildPhoneApp, COOKIE, isPushService } from '../server/src/phone/app.js';
import { DeviceStore, PairingCodes } from '../server/src/phone/devices.js';
import { UploadStore } from '../server/src/phone/uploads.js';
import type { StoredPhoto } from '../server/src/photos/library.js';
import { processPhoto } from '../server/src/photos/process.js';
import { SettingsStore } from '../server/src/settings-store.js';
import { FaceStore } from '../server/src/faces.js';
import { TickLog } from '../server/src/ticks.js';

// Low-entropy on purpose: a test token must never look like a real secret to the secret scanners.
const TOKEN = 'x'.repeat(40);
const ORIGIN = 'https://home.example.dev';

const weather: Weather = {
  unit: 'F',
  current: { temp: 48, code: 2, isDay: true },
  daily: [{ date: '2026-12-16', code: 2, high: 56, low: 41, precipChance: 10, sunrise: '2026-12-16T07:10', sunset: '2026-12-16T16:30' }],
  hourly: [],
};
const groceries: TodoList = { id: 'groceries', name: 'Groceries', projectId: 'p1', sectionId: null, items: [{ id: 't1', title: 'Milk' }] };

const source = <T>(name: string, fetch: () => Promise<T>) =>
  new CachedSource<T>({ name, file: null, ttlMs: 60_000, retryAfterMs: 1000, fetch, parse: (x) => x as T });

let dir: string;
let faces: FaceStore;
let ticks: TickLog;
let config: Config;
let devices: DeviceStore;
let pairing: PairingCodes;
let uploads: UploadStore;
let stream: DisplayStream;
let sent: DisplayEvent[];
let sources: Sources;
let app: FastifyInstance;
let restarts: number;
let todoist: ReturnType<typeof vi.fn>;
const albumPhoto: StoredPhoto = { id: 'ALBUM-1', width: 1920, height: 1080, takenAt: null, caption: null, focusX: 0.5, focusY: 0.5 };

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'og-phone-'));
  const env = {
    LATITUDE: '40.71',
    LONGITUDE: '-74.01',
    STATIC_DIR: '/nonexistent',
    DATA_DIR: dir,
    PHONE_APP: 'on',
    PHONE_URL: ORIGIN,
    TODOIST_API_TOKEN: TOKEN,
  };
  await writeFile(
    path.join(dir, '.env'),
    Object.entries(env)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
  );
  config = loadConfig(env);
  devices = new DeviceStore(path.join(dir, 'phone', 'devices.json'));
  await devices.load();
  pairing = new PairingCodes();
  uploads = new UploadStore({ photosDir: config.photos.dir, stateFile: path.join(dir, 'phone', 'uploads.json'), process: processPhoto });
  await uploads.load();
  stream = new DisplayStream();
  sent = [];
  vi.spyOn(stream, 'send').mockImplementation((e) => void sent.push(e));
  restarts = 0;
  sources = {
    weather: source('weather', async () => weather),
    events: [source('calendar', async () => [])],
    photos: source('photos', async () => [albumPhoto]),
    lists: source('lists', async () => [groceries]),
  };
  await sources.photos.get();

  todoist = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (!u.startsWith('https://api.todoist.com/')) throw new Error(`unexpected fetch ${u}`);
    expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    if (init?.method === 'POST' && u.endsWith('/tasks')) return new Response(JSON.stringify({ id: `new-${todoist.mock.calls.length}` }));
    return new Response('{}', { status: 200 });
  });
  vi.stubGlobal('fetch', todoist);

  faces = new FaceStore(path.join(dir, 'faces'));
  await faces.load();
  ticks = new TickLog(path.join(dir, 'phone', 'ticks.json'));
  app = await buildPhoneApp({
    config,
    devices,
    faces,
    ticks,
    pairing,
    access: null,
    stream,
    sources,
    settings: new SettingsStore({
      envFile: path.join(dir, '.env'),
      config,
      onLive: () => {},
      onRestart: () => void restarts++,
      baseEnv: {},
    }),
    uploads,
    events: null,
    assistant: null,
    push: null,
    tv: null,
    display: () => ({ view: 'today', lastSeenSecondsAgo: 3 }),
    staticDir: path.join(dir, 'no-build'),
    thumbsDir: path.join(dir, 'thumbs'),
    baseUrl: () => ORIGIN,
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await app.close();
  await devices.settled();
  await rm(dir, { recursive: true, force: true });
});

const H = { 'x-ourglass': '1', origin: ORIGIN };

async function pairAs(role: Role, person: 'you' | 'kids' | 'family' = 'you'): Promise<string> {
  const { code } = pairing.issue({ from: 'tv', role }, 60_000);
  const res = await app.inject({ method: 'POST', url: '/api/phone/pair', headers: H, payload: { code, name: `${role} phone`, person } });
  expect(res.statusCode).toBe(200);
  const cookie = String(res.headers['set-cookie']);
  expect(cookie).toMatch(/HttpOnly/);
  expect(cookie).toMatch(/SameSite=Strict/);
  expect(cookie).toMatch(/Secure/);
  return `${COOKIE}=${/og_device=([^;]+)/.exec(cookie)![1]}`;
}

const as = (cookie: string, extra: Record<string, string> = {}) => ({ ...H, cookie, ...extra });

describe('phone listener', () => {
  it('serves only the phone app: the display’s and setup’s routes don’t exist here', async () => {
    for (const url of [
      '/api/weather',
      '/api/config',
      '/api/photos',
      '/api/display/stream',
      '/api/phone-pairing',
      '/photos/x.jpg',
      '/setup',
    ]) {
      expect((await app.inject({ url })).statusCode, url).toBe(404);
    }
    expect((await app.inject({ url: '/' })).headers.location).toBe('/app/');
  });

  it('sets strict security headers', async () => {
    const res = await app.inject({ url: '/api/phone/me' });
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  it('pairs a phone with a one-time code, then knows it', async () => {
    const { code } = pairing.issue({ from: 'tv', role: 'grown-up' }, 60_000);
    const peek = await app.inject({ method: 'POST', url: '/api/phone/pair/peek', headers: H, payload: { code } });
    expect(peek.json()).toMatchObject({ role: 'grown-up', people: { you: expect.any(String) } });

    const res = await app.inject({
      method: 'POST',
      url: '/api/phone/pair',
      headers: H,
      payload: { code, name: 'My phone', person: 'you' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'My phone', role: 'grown-up', features: { lists: true, events: false } });
    expect(sent).toContainEqual(expect.objectContaining({ type: 'toast' }));

    const again = await app.inject({ method: 'POST', url: '/api/phone/pair', headers: H, payload: { code, name: 'Thief', person: 'you' } });
    expect(again.statusCode).toBe(400);

    const cookie = `${COOKIE}=${/og_device=([^;]+)/.exec(String(res.headers['set-cookie']))![1]}`;
    expect((await app.inject({ url: '/api/phone/me', headers: { cookie } })).json().name).toBe('My phone');
    expect((await app.inject({ url: '/api/phone/me' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/phone/me', headers: { cookie: `${COOKIE}=${'A'.repeat(43)}` } })).statusCode).toBe(401);
  });

  it('limits pairing attempts', async () => {
    const codes = [];
    for (let i = 0; i < 12; i++) {
      codes.push((await app.inject({ method: 'POST', url: '/api/phone/pair/peek', headers: H, payload: { code: 'nope' } })).statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 400)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });

  it('refuses changes without the app’s header or from another site', async () => {
    const cookie = await pairAs('grown-up');
    const key = { method: 'POST' as const, url: '/api/phone/remote/key', payload: { key: 'ok' } };
    expect((await app.inject({ ...key, headers: { cookie } })).statusCode).toBe(403);
    expect((await app.inject({ ...key, headers: as(cookie, { origin: 'https://evil.example' }) })).statusCode).toBe(403);
    expect((await app.inject({ ...key, headers: as(cookie) })).statusCode).toBe(200);
    expect(sent).toContainEqual({ type: 'key', key: 'Enter' });
  });

  it('checks the role on every route', async () => {
    const grown = await pairAs('grown-up');
    const kid = await pairAs('kid', 'kids');
    const guest = await pairAs('guest', 'family');

    const settings = { url: '/api/phone/settings' };
    expect((await app.inject({ ...settings, headers: { cookie: grown } })).statusCode).toBe(200);
    expect((await app.inject({ ...settings, headers: { cookie: kid } })).statusCode).toBe(403);
    expect((await app.inject({ ...settings, headers: { cookie: guest } })).statusCode).toBe(403);

    expect((await app.inject({ url: '/api/phone/devices', headers: { cookie: kid } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/phone/lists', headers: { cookie: guest } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/phone/lists', headers: { cookie: kid } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/phone/home', headers: { cookie: guest } })).statusCode).toBe(200);
    const remote = { method: 'POST' as const, url: '/api/phone/remote/view', payload: { view: 'week' } };
    expect((await app.inject({ ...remote, headers: as(guest) })).statusCode).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: '/api/phone/invites', headers: as(kid), payload: { role: 'grown-up' } })).statusCode,
    ).toBe(403);
  });

  it('a Siri shortcut key adds to a list with a Bearer header, and can do nothing else', async () => {
    const grown = await pairAs('grown-up');
    const made = await app.inject({ method: 'POST', url: '/api/phone/shortcut-keys', headers: as(grown), payload: { name: 'Siri' } });
    const { key } = made.json() as { key: string };
    const bearer = { ...H, authorization: `Bearer ${key}` };
    const add = await app.inject({ method: 'POST', url: '/api/phone/lists/default/items', headers: bearer, payload: { titles: ['eggs'] } });
    expect(add.statusCode).toBe(200);
    expect(add.json()).toMatchObject({ list: 'Groceries' });
    expect((await app.inject({ url: '/api/phone/lists', headers: bearer })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/phone/settings', headers: bearer })).statusCode).toBe(403);
  });

  it('adds items to Todoist once per action id, and tells the TV', async () => {
    const cookie = await pairAs('kid', 'kids');
    const req = {
      method: 'POST' as const,
      url: '/api/phone/lists/groceries/items',
      headers: as(cookie),
      payload: { titles: ['eggs', 'bread'], actionId: 'abcd1234-retry' },
    };
    const first = await app.inject(req);
    expect(first.statusCode).toBe(200);
    const posts = () => todoist.mock.calls.filter(([u, i]) => String(u).endsWith('/tasks') && i?.method === 'POST');
    expect(posts()).toHaveLength(2);
    expect(JSON.parse(String(posts()[0]![1]!.body))).toMatchObject({ content: 'eggs', project_id: 'p1' });
    const retry = await app.inject(req);
    expect(retry.json()).toEqual(first.json());
    expect(posts()).toHaveLength(2);
    expect(sent).toContainEqual({ type: 'refresh', source: 'lists' });

    const done = await app.inject({ method: 'POST', url: '/api/phone/items/t1/done', headers: as(cookie), payload: {} });
    expect(done.statusCode).toBe(200);
    expect(todoist.mock.calls.some(([u]) => String(u).endsWith('/tasks/t1/close'))).toBe(true);

    expect(
      (await app.inject({ method: 'POST', url: '/api/phone/lists/elsewhere/items', headers: as(cookie), payload: { titles: ['x'] } }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'POST', url: '/api/phone/items/..%2Fprojects/done', headers: as(cookie), payload: {} })).statusCode,
    ).toBe(400);
  });

  it('validates bodies', async () => {
    const cookie = await pairAs('grown-up');
    const bad = [
      { url: '/api/phone/lists/groceries/items', payload: { titles: [] } },
      { url: '/api/phone/lists/groceries/items', payload: { titles: ['x'.repeat(201)] } },
      { url: '/api/phone/remote/key', payload: { key: 'reboot' } },
      { url: '/api/phone/remote/view', payload: { view: '../setup' } },
      { url: '/api/phone/invites', payload: { role: 'shortcut' } },
    ];
    for (const b of bad) expect((await app.inject({ method: 'POST', headers: as(cookie), ...b })).statusCode, b.url).toBe(400);
  });

  it('takes a photo from a phone, makes a thumbnail, hides and deletes it', async () => {
    const cookie = await pairAs('grown-up');
    const jpeg = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#4a7' } })
      .withMetadata({ exif: { IFD0: { Artist: 'Someone' } } })
      .jpeg()
      .toBuffer();
    const up = await app.inject({
      method: 'POST',
      url: '/api/phone/photos?show=1',
      headers: as(cookie, { 'content-type': 'image/jpeg' }),
      payload: jpeg,
    });
    expect(up.statusCode).toBe(200);
    const { id } = up.json() as { id: string };
    expect(id).toMatch(/^u-[a-f0-9]{24}$/);
    expect(sent).toContainEqual({ type: 'photo', id });
    const stored = await readFile(path.join(config.photos.dir, `${id}.jpg`));
    expect((await sharp(stored).metadata()).exif).toBeUndefined();

    const list = (await app.inject({ url: '/api/phone/photos', headers: { cookie } })).json() as { id: string; fromPhone: boolean }[];
    expect(list.map((p) => p.id)).toEqual([id, 'ALBUM-1']);
    const thumb = await app.inject({ url: `/api/phone/photos/${id}/thumb.jpg`, headers: { cookie } });
    expect(thumb.statusCode).toBe(200);
    expect((await sharp(thumb.rawPayload).metadata()).width).toBe(400);
    expect((await app.inject({ url: '/api/phone/photos/..%2F..%2Fetc/thumb.jpg', headers: { cookie } })).statusCode).toBe(404);

    expect(
      (await app.inject({ method: 'POST', url: '/api/phone/photos/ALBUM-1/hidden', headers: as(cookie), payload: { hidden: true } }))
        .statusCode,
    ).toBe(200);
    expect(uploads.isHidden('ALBUM-1')).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: '/api/phone/photos/ALBUM-1', headers: as(cookie) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/phone/photos/${id}`, headers: as(cookie) })).statusCode).toBe(200);
    expect(uploads.list()).toHaveLength(0);
  });

  it('refuses things that aren’t photos', async () => {
    const cookie = await pairAs('kid', 'kids');
    const res = await app.inject({
      method: 'POST',
      url: '/api/phone/photos',
      headers: as(cookie, { 'content-type': 'image/jpeg' }),
      payload: Buffer.alloc(5000, 7),
    });
    expect(res.statusCode).toBe(415);
    const text = await app.inject({
      method: 'POST',
      url: '/api/phone/photos',
      headers: as(cookie, { 'content-type': 'text/html' }),
      payload: '<script>',
    });
    expect(text.statusCode).toBe(415);
  });

  it('kids may delete only the photos they sent', async () => {
    const grown = await pairAs('grown-up');
    const kid = await pairAs('kid', 'kids');
    const jpeg = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#a47' } })
      .jpeg()
      .toBuffer();
    const up = await app.inject({
      method: 'POST',
      url: '/api/phone/photos',
      headers: as(grown, { 'content-type': 'image/jpeg' }),
      payload: jpeg,
    });
    const { id } = up.json() as { id: string };
    expect((await app.inject({ method: 'DELETE', url: `/api/phone/photos/${id}`, headers: as(kid) })).statusCode).toBe(403);
  });

  it('applies display settings live, restarts for the rest, and never returns secrets', async () => {
    const cookie = await pairAs('grown-up');
    const read = await app.inject({ url: '/api/phone/settings', headers: { cookie } });
    expect(read.statusCode).toBe(200);
    expect(read.body).not.toContain(TOKEN);

    const live = await app.inject({
      method: 'PATCH',
      url: '/api/phone/settings',
      headers: as(cookie),
      payload: { changes: { NAME_YOU: 'Asha' } },
    });
    expect(live.json()).toMatchObject({ applied: 'live' });
    expect(config.names.you).toBe('Asha');
    expect(restarts).toBe(0);

    const restart = await app.inject({
      method: 'PATCH',
      url: '/api/phone/settings',
      headers: as(cookie),
      payload: { changes: { TEMPERATURE_UNIT: 'celsius' } },
    });
    expect(restart.json()).toMatchObject({ applied: 'restart' });
    expect(restarts).toBe(1);

    const bad = await app.inject({
      method: 'PATCH',
      url: '/api/phone/settings',
      headers: as(cookie),
      payload: { changes: { LATITUDE: 'north' } },
    });
    expect(bad.statusCode).toBe(400);
    const sneaky = await app.inject({
      method: 'PATCH',
      url: '/api/phone/settings',
      headers: as(cookie),
      payload: { changes: { NAME_YOU: 'x\nPHONE_HOST=0.0.0.0' } },
    });
    expect(sneaky.statusCode).toBe(400);
    expect(await readFile(path.join(dir, '.env'), 'utf8')).not.toContain('PHONE_HOST=0.0.0.0');
  });

  it('invites another phone with a single-use link and QR code', async () => {
    const cookie = await pairAs('grown-up');
    const res = await app.inject({ method: 'POST', url: '/api/phone/invites', headers: as(cookie), payload: { role: 'guest' } });
    const invite = res.json() as { url: string; qr: string; code: string };
    expect(invite.url).toBe(`${ORIGIN}/app/#pair=${invite.code}`);
    expect(invite.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(pairing.peek(invite.code)?.role).toBe('guest');
  });

  it('a grown-up can unpair any phone; anyone can unpair their own', async () => {
    const grown = await pairAs('grown-up');
    const kid = await pairAs('kid', 'kids');
    const list = (await app.inject({ url: '/api/phone/devices', headers: { cookie: grown } })).json() as { id: string; isYou: boolean }[];
    expect(list).toHaveLength(2);
    const kidId = list.find((d) => !d.isYou)!.id;
    expect((await app.inject({ method: 'DELETE', url: `/api/phone/devices/${kidId}`, headers: as(grown) })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/phone/me', headers: { cookie: kid } })).statusCode).toBe(401);
    const leave = await app.inject({ method: 'DELETE', url: '/api/phone/me', headers: as(grown) });
    expect(String(leave.headers['set-cookie'])).toContain('Max-Age=0');
    expect((await app.inject({ url: '/api/phone/me', headers: { cookie: grown } })).statusCode).toBe(401);
  });

  it('only accepts push subscriptions from the browsers’ push services', () => {
    expect(isPushService('https://web.push.apple.com/QWxhZGRpbjpvcGVu')).toBe(true);
    expect(isPushService('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isPushService('https://wns2-par02p.notify.windows.com/w/?token=1')).toBe(true);
    expect(isPushService('http://web.push.apple.com/x')).toBe(false);
    expect(isPushService('https://web.push.apple.com:8443/x')).toBe(false);
    expect(isPushService('https://web.push.apple.com.evil.example/x')).toBe(false);
    expect(isPushService('https://192.168.1.1/x')).toBe(false);
    expect(isPushService('not a url')).toBe(false);
  });
});

describe('logs', () => {
  it('never contain device keys, invite codes or the Todoist token', async () => {
    const lines: string[] = [];
    await app.close();
    app = await buildPhoneApp({
      config,
      devices,
      pairing,
      access: null,
      stream,
      sources,
      settings: new SettingsStore({ envFile: path.join(dir, '.env'), config, onLive: () => {}, onRestart: () => {}, baseEnv: {} }),
      uploads,
      events: null,
      assistant: null,
      push: null,
      tv: null,
      display: () => null,
      staticDir: path.join(dir, 'no-build'),
      thumbsDir: path.join(dir, 'thumbs'),
      baseUrl: () => ORIGIN,
      logger: { level: 'debug', stream: { write: (l: string) => void lines.push(l) } },
    });
    const { code } = pairing.issue({ from: 'tv', role: 'grown-up' }, 60_000);
    const paired = await app.inject({ method: 'POST', url: '/api/phone/pair', headers: H, payload: { code, name: 'p', person: 'you' } });
    const key = /og_device=([^;]+)/.exec(String(paired.headers['set-cookie']))![1]!;
    const cookie = `${COOKIE}=${key}`;
    await app.inject({ method: 'POST', url: '/api/phone/lists/groceries/items', headers: as(cookie), payload: { titles: ['eggs'] } });
    const invite = (await app.inject({ method: 'POST', url: '/api/phone/invites', headers: as(cookie), payload: { role: 'kid' } })).json();
    await app.inject({ method: 'PATCH', url: '/api/phone/settings', headers: as(cookie), payload: { changes: { NAME_YOU: 'Asha' } } });
    todoist.mockImplementationOnce(async () => new Response('', { status: 401 }));
    await app.inject({ method: 'POST', url: '/api/phone/items/t1/done', headers: as(cookie), payload: {} });

    const log = lines.join('');
    expect(log).toContain('phone: paired');
    for (const secret of [key, code, (invite as { code: string }).code, TOKEN]) expect(log).not.toContain(secret);
  });
});

describe('main listener', () => {
  it('refuses anything that came through a tunnel', async () => {
    const main = await buildApp({ config, sources });
    for (const h of ['cf-ray', 'cf-connecting-ip', 'cf-access-jwt-assertion', 'cdn-loop']) {
      const res = await main.inject({ url: '/api/weather', headers: { [h]: '1' } });
      expect(res.statusCode, h).toBe(403);
    }
    expect((await main.inject({ url: '/api/weather' })).statusCode).toBe(200);
    await main.close();
  });

  it('merges phone photos in and leaves hidden ones out', async () => {
    const jpeg = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#47a' } })
      .jpeg()
      .toBuffer();
    const up = await uploads.add(jpeg, 'Asha');
    await uploads.setHidden('ALBUM-1', true);
    const main = await buildApp({ config, sources, stream, phone: { uploads, pairing, baseUrl: () => ORIGIN } });
    const photos = (await main.inject({ url: '/api/photos' })).json() as { data: { id: string }[] };
    expect(photos.data.map((p) => p.id)).toEqual([up.id]);
    await main.close();
  });
});

describe('faces and who ticked what', () => {
  const photo = () =>
    sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 180, g: 140, b: 120 } } })
      .jpeg()
      .toBuffer();

  it('lets a grown-up set and remove a face; the TV hears at once', async () => {
    const cookie = await pairAs('grown-up');
    const res = await app.inject({
      method: 'POST',
      url: '/api/phone/faces/partner',
      headers: as(cookie, { 'content-type': 'image/jpeg' }),
      payload: await photo(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().faces.partner).toMatch(/^\/api\/phone\/faces\/partner\.jpg\?v=\d+$/);
    expect(faces.url('partner')).toBeDefined();
    expect(sent).toContainEqual({ type: 'config' });

    const img = await app.inject({ method: 'GET', url: '/api/phone/faces/partner.jpg', headers: as(cookie) });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');

    const removed = await app.inject({ method: 'DELETE', url: '/api/phone/faces/partner', headers: as(cookie) });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().faces).toEqual({});
  });

  it('refuses kids’ phones, unknown people and things that aren’t photos', async () => {
    const kid = await pairAs('kid', 'kids');
    const body = { headers: as(kid, { 'content-type': 'image/jpeg' }), payload: await photo() };
    expect((await app.inject({ method: 'POST', url: '/api/phone/faces/kids', ...body })).statusCode).toBe(403);
    const grown = await pairAs('grown-up');
    const g = (url: string, payload: Buffer) =>
      app.inject({ method: 'POST', url, headers: as(grown, { 'content-type': 'image/jpeg' }), payload });
    expect((await g('/api/phone/faces/family', await photo())).statusCode).toBe(404);
    expect((await g('/api/phone/faces/..%2Fdevices', await photo())).statusCode).toBe(404);
    expect((await g('/api/phone/faces/you', Buffer.alloc(500, 7))).statusCode).toBe(415);
    expect(faces.url('you')).toBeUndefined();
  });

  it('notes which person ticked an item off, and forgets it on Undo', async () => {
    const cookie = await pairAs('kid', 'kids');
    await app.inject({ method: 'POST', url: '/api/phone/items/t1/done', headers: as(cookie), payload: {} });
    expect(ticks.map().get('t1')).toBe('kids');
    await app.inject({ method: 'POST', url: '/api/phone/items/t1/undo-done', headers: as(cookie), payload: {} });
    expect(ticks.map().has('t1')).toBe(false);
  });
});
