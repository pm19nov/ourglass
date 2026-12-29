import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/src/app.js';
import { CachedSource } from '../server/src/cache.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig } from '../server/src/config.js';
import type { StoredPhoto } from '../server/src/photos/library.js';
import type { CalendarEvent, SystemStats, Weather } from '../shared/types.js';

const dataDir = mkdtempSync(path.join(tmpdir(), 'ourglass-app-'));
const config = loadConfig({ LATITUDE: '40.71', LONGITUDE: '-74.01', STATIC_DIR: '/nonexistent', DATA_DIR: dataDir });
const stored: StoredPhoto = {
  id: 'ABC-123',
  width: 1440,
  height: 1920,
  takenAt: '2026-11-20T21:43:19.000Z',
  caption: null,
  focusX: 0.5,
  focusY: 0.3,
};
const weather: Weather = {
  unit: 'F',
  current: { temp: 48, code: 2, isDay: true },
  daily: [{ date: '2026-11-24', code: 2, high: 56, low: 41, precipChance: 10, sunrise: '2026-11-24T06:58', sunset: '2026-11-24T16:51' }],
  hourly: [],
};

const ev = (id: string, person: CalendarEvent['person'] = 'you'): CalendarEvent => ({
  id,
  title: id,
  person,
  allDay: false,
  start: `2026-11-24T1${id.length}:00:00.000Z`,
  end: `2026-11-24T1${id.length}:30:00.000Z`,
});
const eventSource = (name: string, fetch: () => Promise<CalendarEvent[]>) =>
  new CachedSource<CalendarEvent[]>({ name, file: null, ttlMs: 1000, retryAfterMs: 1000, fetch, parse: (x) => x as CalendarEvent[] });

const sampleStats: SystemStats = {
  cpuPercent: 12,
  memoryPercent: 41,
  memoryUsedMb: 1600,
  memoryTotalMb: 3900,
  temperatureC: 52.1,
  power: { underVoltage: false, throttled: false, everUnderVoltage: false },
  load1: 0.4,
  uptimeSeconds: 99,
  sampledAt: '2026-11-28T10:00:00.000Z',
};

function make(weatherFetch: () => Promise<Weather>, eventSources = [eventSource('calendar', async () => [])], withSystem = false) {
  return buildApp({
    config,
    ...(withSystem ? { system: { current: async () => sampleStats } } : {}),
    sources: {
      weather: new CachedSource({
        name: 'weather',
        file: null,
        ttlMs: 1000,
        retryAfterMs: 1000,
        fetch: weatherFetch,
        parse: (x) => x as Weather,
      }),
      events: eventSources,
      photos: new CachedSource<StoredPhoto[]>({
        name: 'photos',
        file: null,
        ttlMs: 1000,
        retryAfterMs: 1000,
        fetch: async () => [stored],
        parse: (x) => x as StoredPhoto[],
      }),
    },
  });
}

describe('API', () => {
  it('serves weather wrapped with freshness info and no-store caching', async () => {
    const app = await make(async () => weather);
    const res = await app.inject('/api/weather');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ data: weather, stale: false, source: 'weather' });
  });

  it('returns 503 with a message when a source has never loaded', async () => {
    const app = await make(async () => {
      throw new Error('offline');
    });
    const res = await app.inject('/api/weather');
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toContain('offline');
  });

  it('exposes display config and a health summary', async () => {
    const app = await make(async () => weather);
    const { serverVersion, ...displayConfig } = (await app.inject('/api/config')).json();
    expect(serverVersion).toMatch(/^\d+$/);
    expect(displayConfig).toEqual({
      timezone: 'America/New_York',
      locationName: '',
      people: { you: { name: 'You' }, partner: { name: 'Partner' }, kids: { name: 'Kids' }, family: { name: 'Family' } },
      photoIntervalSeconds: 30,
      views: {
        week: null,
        rotation: [
          { view: 'today', minutes: 3 },
          { view: 'family', minutes: 1 },
          { view: 'week', minutes: 1 },
          { view: 'month', minutes: 1 },
          { view: 'ambient', minutes: 1 },
        ],
      },
      temperatureUnit: 'F',
      clock: '12h',
      voice: false,
      weekStart: 0,
      systemStats: 'on',
      worldClocks: [],
      night: { from: 1350, to: 390 },
      games: false,
      phoneApp: false,
    });
    await app.inject('/api/weather');
    const health = (await app.inject('/api/health')).json();
    expect(health.sources.find((s: { name: string }) => s.name === 'weather').fetchedAt).not.toBeNull();
  });
});

describe('display heartbeat', () => {
  it('records the display checking in and reports it in /api/health', async () => {
    const app = await make(async () => weather);
    let health = (await app.inject('/api/health')).json();
    expect(health.display).toBeNull();

    const res = await app.inject({ method: 'POST', url: '/api/heartbeat', payload: { view: 'today', heapMb: 42, uptimeSeconds: 90 } });
    expect(res.statusCode).toBe(204);
    health = (await app.inject('/api/health')).json();
    expect(health.display).toEqual({ lastSeenSecondsAgo: 0, view: 'today', heapMb: 42, uptimeSeconds: 90 });
  });

  it('rejects malformed or oversized heartbeats', async () => {
    const app = await make(async () => weather);
    expect((await app.inject({ method: 'POST', url: '/api/heartbeat', payload: { view: 7 } })).statusCode).toBe(400);
    const big = { view: 'today', heapMb: 1, uptimeSeconds: 1, pad: 'x'.repeat(5000) };
    expect((await app.inject({ method: 'POST', url: '/api/heartbeat', payload: big })).statusCode).toBe(413);
  });
});

describe('events', () => {
  it('merges every calendar source and removes duplicates', async () => {
    const app = await make(
      async () => weather,
      [
        eventSource('iCloud', async () => [ev('a'), ev('shared', 'you')]),
        eventSource('Daycare', async () => [ev('bb', 'family'), ev('shared', 'partner')]),
      ],
    );
    const res = (await app.inject('/api/events')).json();
    expect(res.data.map((e: CalendarEvent) => [e.id, e.person])).toEqual([
      ['a', 'you'],
      ['bb', 'family'],
      ['shared', 'family'],
    ]);
    expect(res.stale).toBe(false);
  });

  it('keeps showing the other calendars, flagged stale, when one link is down', async () => {
    const app = await make(
      async () => weather,
      [
        eventSource('iCloud', async () => [ev('a')]),
        eventSource('Daycare', async () => {
          throw new Error('down');
        }),
      ],
    );
    const res = await app.inject('/api/events');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ stale: true, data: [{ id: 'a' }] });
  });

  it('returns 503 only when every calendar source is unavailable', async () => {
    const app = await make(
      async () => weather,
      [
        eventSource('iCloud', async () => {
          throw new Error('offline');
        }),
      ],
    );
    expect((await app.inject('/api/events')).statusCode).toBe(503);
  });
});

describe('photos', () => {
  it('lists photos with URLs served from the local cache', async () => {
    const app = await make(async () => weather);
    const res = (await app.inject('/api/photos')).json();
    expect(res.data).toEqual([{ ...stored, url: '/photos/ABC-123.jpg', blurUrl: '/photos/ABC-123.blur.jpg' }]);
  });

  it('serves photo files with long caching, and nothing else from the data folder', async () => {
    writeFileSync(path.join(config.photos.dir, 'ABC-123.jpg'), 'jpeg-bytes');
    writeFileSync(path.join(config.photos.dir, 'manifest.json'), '{}');
    const app = await make(async () => weather);
    const ok = await app.inject('/photos/ABC-123.jpg');
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toContain('immutable');
    writeFileSync(path.join(config.photos.dir, 'ABC-123.blur.jpg'), 'blurred');
    expect((await app.inject('/photos/ABC-123.blur.jpg')).statusCode).toBe(200);
    expect((await app.inject('/photos/manifest.json')).statusCode).toBe(404);
    expect((await app.inject('/photos/..%2f..%2f.env')).statusCode).toBe(404);
  });

  it('reports the photo interval to the display', async () => {
    const app = await make(async () => weather);
    expect((await app.inject('/api/config')).json().photoIntervalSeconds).toBe(30);
  });
});

describe('system stats', () => {
  it('serves device stats and includes them in the health check', async () => {
    const app = await make(async () => weather, undefined, true);
    expect((await app.inject('/api/system')).json()).toEqual(sampleStats);
    expect((await app.inject('/api/health')).json().system).toEqual(sampleStats);
  });

  it('answers 404 when no monitor is running', async () => {
    const app = await make(async () => weather);
    expect((await app.inject('/api/system')).statusCode).toBe(404);
  });

  it('tells the display how to format things', async () => {
    const app = await make(async () => weather);
    expect((await app.inject('/api/config')).json()).toMatchObject({ temperatureUnit: 'F', clock: '12h', weekStart: 0, systemStats: 'on' });
  });
});

describe('loadConfig', () => {
  it('rejects an album link that is not an iCloud shared album', () => {
    expect(() => loadConfig({ LATITUDE: '1', LONGITUDE: '1', PHOTOS_ALBUM_URL: 'https://evil.example/#x' })).toThrow(/PHOTOS_ALBUM_URL/);
  });

  it('explains a link truncated at # (an unquoted value in .env)', () => {
    expect(() => loadConfig({ LATITUDE: '1', LONGITUDE: '1', PHOTOS_ALBUM_URL: 'https://www.icloud.com/sharedalbum/' })).toThrow(
      /double quotes/,
    );
  });

  it('accepts app-specific passwords only, and needs both email and password', () => {
    const base = { LATITUDE: '1', LONGITUDE: '1' };
    expect(() => loadConfig({ ...base, ICLOUD_YOU_USER: 'a@b.com', ICLOUD_YOU_APP_PASSWORD: 'MyRealPassword1!' })).toThrow(/app-specific/);
    expect(() => loadConfig({ ...base, ICLOUD_YOU_USER: 'a@b.com' })).toThrow(/ICLOUD_YOU_APP_PASSWORD/);
    const c = loadConfig({
      ...base,
      ICLOUD_YOU_USER: 'a@b.com',
      ICLOUD_YOU_APP_PASSWORD: 'abcd-efgh-ijkl-mnop',
      CALENDARS_HIDE: 'Work, Holidays ,',
    });
    expect(c.calendar.accounts).toEqual([{ person: 'you', username: 'a@b.com', password: 'abcd-efgh-ijkl-mnop' }]);
    expect(c.calendar.hidden).toEqual(['Work', 'Holidays']);
  });

  it('reads the view schedule and rejects impossible ones', () => {
    const base = { LATITUDE: '1', LONGITUDE: '1' };
    expect(loadConfig({ ...base, VIEW_WEEK_HOURS: '06:30-09:00', VIEW_ROTATION: 'today:4, ambient:1' }).views).toEqual({
      week: { from: 390, to: 540 },
      rotation: [
        { view: 'today', minutes: 4 },
        { view: 'ambient', minutes: 1 },
      ],
    });
    expect(loadConfig(base).views.week).toBeNull();
    expect(() => loadConfig({ ...base, VIEW_WEEK_HOURS: 'mornings' })).toThrow(/VIEW_WEEK_HOURS/);
    expect(() => loadConfig({ ...base, VIEW_ROTATION: 'today:3, agenda:1' })).toThrow(/VIEW_ROTATION/);
  });

  it('treats an empty album link as not configured', () => {
    expect(loadConfig({ LATITUDE: '1', LONGITUDE: '1', PHOTOS_ALBUM_URL: '' }).photos.albumUrl).toBeNull();
  });

  it('lists every problem at once', () => {
    expect(() => loadConfig({ LATITUDE: '200', TIMEZONE: 'Mars/Olympus' })).toThrow(/LATITUDE[\s\S]*LONGITUDE[\s\S]*TIMEZONE/);
  });
});

describe('/api/lists', () => {
  it('answers with no lists (not an error) when Todoist is not set up', async () => {
    const app = await make(async () => weather);
    const res = await app.inject({ url: '/api/lists' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ data: [], stale: false, source: 'lists' });
    const health = (await app.inject({ url: '/api/health' })).json();
    expect(health.sources.map((s: { name: string }) => s.name)).not.toContain('lists: Todoist');
  });
});

describe('faces on the display', () => {
  it('serves each face and puts its versioned URL in the config', async () => {
    const { FaceStore } = await import('../server/src/faces.js');
    const sharp = (await import('sharp')).default;
    const faces = new FaceStore(path.join(dataDir, 'faces'));
    await faces.load();
    await faces.set(
      'kids',
      await sharp({ create: { width: 400, height: 300, channels: 3, background: '#c89' } })
        .jpeg()
        .toBuffer(),
    );
    const app = await buildApp({
      config,
      faces,
      sources: {
        weather: new CachedSource({
          name: 'weather',
          file: null,
          ttlMs: 1000,
          retryAfterMs: 1000,
          fetch: async () => weather,
          parse: (x) => x as Weather,
        }),
        events: [],
        photos: new CachedSource<StoredPhoto[]>({
          name: 'photos',
          file: null,
          ttlMs: 1000,
          retryAfterMs: 1000,
          fetch: async () => [],
          parse: (x) => x as StoredPhoto[],
        }),
      },
    });
    const people = (await app.inject('/api/config')).json().people;
    expect(people.kids.face).toMatch(/^\/faces\/kids\.jpg\?v=\d+$/);
    expect(people.you.face).toBeUndefined();
    const img = await app.inject(people.kids.face);
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect((await app.inject('/faces/devices.json')).statusCode).toBe(404);
    expect((await app.inject('/faces/..%2Fphone%2Fdevices.json')).statusCode).toBe(404);
    await app.close();
  });
});
