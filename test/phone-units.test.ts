import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import Fastify from 'fastify';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent } from '../shared/types.js';
import { type Answer, Assistant, toResult } from '../server/src/assistant.js';
import { CalDavAuthError, CalDavClient } from '../server/src/calendar/caldav.js';
import { expandCalendarData } from '../server/src/calendar/ics.js';
import { buildEventIcs, escapeText, EventWriter, fold, UnknownCalendarError } from '../server/src/calendar/write.js';
import { loadConfig } from '../server/src/config.js';
import { DisplayStream } from '../server/src/display-stream.js';
import { DeviceStore } from '../server/src/phone/devices.js';
import { dueReminders, EventReminders, PushService } from '../server/src/phone/push.js';
import { UploadStore } from '../server/src/phone/uploads.js';
import { processPhoto } from '../server/src/photos/process.js';
import { applyLive, LIVE_KEYS } from '../server/src/settings-store.js';
import { addTask, closeTask, deleteTask } from '../server/src/todoist.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'og-units-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const NY = 'America/New_York';

describe('writing events (ICS)', () => {
  const base = {
    uid: 'abc12345-uid',
    timezone: NY,
    now: new Date('2026-12-16T15:00:00Z'),
    title: 'Swim',
    location: '',
    repeat: 'none' as const,
  };

  it('escapes text and folds long lines without splitting a character', () => {
    expect(escapeText('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne');
    const folded = fold(`SUMMARY:${'é'.repeat(60)}`);
    for (const line of folded.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, '')).toBe(`SUMMARY:${'é'.repeat(60)}`);
  });

  it('a one-off timed event is stored in UTC and reads back at the same wall time', () => {
    const ics = buildEventIcs({ ...base, date: '2026-12-17', time: '17:30', durationMinutes: 45, note: 'Added by Riya, with Ourglass' });
    expect(ics).toContain('DTSTART:20261217T223000Z');
    expect(ics).toContain('DTEND:20261217T231500Z');
    expect(ics).toContain('DESCRIPTION:Added by Riya\\, with Ourglass');
    expect(ics.endsWith('\r\n')).toBe(true);
    const [e] = expandCalendarData([ics], {
      person: 'kids',
      rangeStart: new Date('2026-12-17T00:00:00Z'),
      rangeEnd: new Date('2026-12-19T00:00:00Z'),
      timezone: NY,
    });
    expect(e).toMatchObject({ title: 'Swim', allDay: false });
    expect(new Date(e!.start).toISOString()).toBe('2026-12-17T22:30:00.000Z');
  });

  it('all-day events span one date; weekly ones keep their wall time across a DST change', () => {
    const allDay = buildEventIcs({ ...base, title: 'Holiday', date: '2026-12-24', time: null, durationMinutes: 0 });
    expect(allDay).toContain('DTSTART;VALUE=DATE:20261224');
    expect(allDay).toContain('DTEND;VALUE=DATE:20261225');

    const weekly = buildEventIcs({ ...base, date: '2027-03-02', time: '17:00', durationMinutes: 60, repeat: 'weekly' });
    expect(weekly).toContain(`DTSTART;TZID=${NY}:20270302T170000`);
    expect(weekly).toContain('RRULE:FREQ=WEEKLY');
    const events = expandCalendarData([weekly], {
      person: 'you',
      rangeStart: new Date('2027-03-01T00:00:00Z'),
      rangeEnd: new Date('2027-03-20T00:00:00Z'),
      timezone: NY,
    });
    // 17:00 EST (22:00Z) before 14 March, 17:00 EDT (21:00Z) after.
    expect(events.map((e) => new Date(e.start).toISOString().slice(11, 16))).toEqual(['22:00', '22:00', '21:00']);
  });

  it('a title can’t inject properties', () => {
    const ics = buildEventIcs({ ...base, title: 'x\r\nATTENDEE:mailto:a@b.c', date: '2026-12-17', time: null, durationMinutes: 0 });
    expect(ics.split('\r\n').filter((l) => l.startsWith('ATTENDEE'))).toHaveLength(0);
  });

  it('refuses bad input', () => {
    expect(() => buildEventIcs({ ...base, date: '17/12/2026', time: null, durationMinutes: 0 })).toThrow();
    expect(() => buildEventIcs({ ...base, date: '2026-12-17', time: '25:00', durationMinutes: 60 })).toThrow();
    expect(() => buildEventIcs({ ...base, date: '2026-12-17', time: '10:00', durationMinutes: 2 })).toThrow();
  });
});

describe('CalDAV writes', () => {
  it('creates without overwriting, never follows redirects, and undoes', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let status = 201;
    const fetchImpl = (async (url: string | URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(null, { status });
    }) as typeof fetch;
    const client = new CalDavClient('a@example.com', 'x'.repeat(19), undefined, fetchImpl);
    const url = await client.putEvent('https://p42-caldav.icloud.com/1/calendars/home', 'abc12345-uid', 'BEGIN:VCALENDAR');
    expect(url).toBe('https://p42-caldav.icloud.com/1/calendars/home/abc12345-uid.ics');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers['if-none-match']).toBe('*');
    expect(calls[0]!.init.redirect).toBe('error');
    await expect(client.putEvent('https://x/cal/', '../../evil', '')).rejects.toThrow(/invalid/);

    status = 404;
    await client.deleteEvent(url);
    expect(calls.at(-1)!.init.method).toBe('DELETE');
    status = 401;
    await expect(client.deleteEvent(url)).rejects.toBeInstanceOf(CalDavAuthError);
    status = 412;
    await expect(client.putEvent('https://x/cal/', 'abc12345-uid', '')).rejects.toThrow(/412/);
  });

  it('EventWriter offers visible calendars only, writes to the chosen one, and undoes only its own', async () => {
    const put = vi.fn(async (cal: string, uid: string) => `${cal}${uid}.ics`);
    const del = vi.fn(async () => {});
    const client = {
      listCalendars: async () => [
        { url: 'https://c/home/', name: 'Home', color: '#f00' },
        { url: 'https://c/meals/', name: 'Meals', color: null },
      ],
      putEvent: put,
      deleteEvent: del,
    } as unknown as CalDavClient;
    const writer = new EventWriter({ accounts: [{ person: 'you', client }], skip: ['meals'], timezone: () => NY });
    const cals = await writer.list();
    expect(cals.map((c) => c.name)).toEqual(['Home']);
    expect(cals[0]!.id).toMatch(/^[A-Za-z0-9_-]{16}$/);

    const uid = await writer.create(
      { title: 'Dentist', calendarId: cals[0]!.id, date: '2026-12-18', time: '09:00', durationMinutes: 30, repeat: 'none' },
      'Added by Asha with Ourglass',
    );
    expect(put).toHaveBeenCalledWith('https://c/home/', uid, expect.stringContaining('SUMMARY:Dentist'));
    await expect(
      writer.create({ title: 'x', calendarId: 'nope-nope-nope', date: '2026-12-18', time: null, durationMinutes: 0, repeat: 'none' }, ''),
    ).rejects.toBeInstanceOf(UnknownCalendarError);
    expect(await writer.undo('someone-elses')).toBe(false);
    expect(await writer.undo(uid)).toBe(true);
    expect(del).toHaveBeenCalledWith(`https://c/home/${uid}.ics`);
  });
});

describe('assistant', () => {
  const blank: Answer = {
    kind: 'unclear',
    title: '',
    person: 'none',
    date: '',
    time: '',
    all_day: false,
    duration_minutes: 0,
    repeat: 'none',
    location: '',
    list: '',
    items: [],
    message: '',
  };
  const lists = [{ id: 'g', name: 'Groceries' }];

  it('checks everything the model says before the phone sees it', () => {
    expect(toResult({ ...blank, kind: 'items', items: [' Milk ', '', 'Eggs'], list: 'groceries' }, { lists })).toEqual({
      kind: 'items',
      listId: 'g',
      items: ['Milk', 'Eggs'],
    });
    expect(toResult({ ...blank, kind: 'items', items: ['x'], list: 'Hardware' }, { lists })).toMatchObject({ listId: null });
    expect(toResult({ ...blank, kind: 'items' }, { lists }).kind).toBe('unclear');
    expect(toResult({ ...blank, kind: 'event', title: 'Swim', date: 'Tuesday' }, { lists }).kind).toBe('unclear');
    expect(
      toResult(
        { ...blank, kind: 'event', title: 'Swim', date: '2026-12-22', time: '29:00', duration_minutes: 9999, person: 'kids' },
        { lists },
      ),
    ).toEqual({
      kind: 'event',
      event: { title: 'Swim', date: '2026-12-22', time: null, durationMinutes: 0, repeat: 'none', person: 'kids' },
    });
    expect(
      toResult(
        { ...blank, kind: 'event', title: 'Swim', date: '2026-12-22', time: '17:00', duration_minutes: 9999, repeat: 'weekly' },
        { lists },
      ),
    ).toMatchObject({ event: { time: '17:00', durationMinutes: 60, repeat: 'weekly', person: null } });
    expect(toResult({ ...blank, message: '' }, { lists })).toMatchObject({ kind: 'unclear', message: expect.any(String) });
  });

  it('asks Claude with structured output and fallbacks, and turns a refusal into a gentle "unclear"', async () => {
    const parse = vi.fn(async () => ({ stop_reason: 'end_turn', parsed_output: { ...blank, kind: 'items', items: ['Milk'] } }));
    const client = { beta: { messages: { parse } } } as unknown as Anthropic;
    const assistant = new Assistant('unused', 'claude-opus-5-5', client);
    const ctx = {
      text: 'milk',
      today: '2026-12-16',
      weekday: 'Wednesday',
      timezone: NY,
      people: { you: 'Asha', partner: 'Ravi', kids: 'Riya', family: 'Everyone' },
      lists,
    };
    expect(await assistant.understand(ctx)).toEqual({ kind: 'items', listId: null, items: ['Milk'] });
    const req = (parse.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(req).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default', betas: ['server-side-fallback-2026-07-01'] });
    expect(JSON.stringify(req.messages)).toContain('<sentence>milk</sentence>');

    parse.mockResolvedValueOnce({ stop_reason: 'refusal', parsed_output: null } as never);
    expect((await assistant.understand(ctx)).kind).toBe('unclear');
  });
});

describe('notifications', () => {
  const at = Date.parse('2026-12-16T15:00:00Z');
  const ev = (id: string, minutes: number, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
    id,
    title: id,
    person: 'kids',
    allDay: false,
    start: new Date(at + minutes * 60_000).toISOString(),
    end: new Date(at + (minutes + 30) * 60_000).toISOString(),
    ...extra,
  });

  it('reminds about timed events about an hour away, once', () => {
    const events = [ev('soon', 60), ev('early', 50), ev('late', 70), ev('allday', 60, { allDay: true }), ev('meal', 60, { kind: 'meal' })];
    expect(dueReminders(events, at, new Set()).map((e) => e.id)).toEqual(['soon']);
    expect(dueReminders(events, at, new Set([`soon@${events[0]!.start}`]))).toEqual([]);
  });

  it('makes its keys once (owner-only), sends to those who want it, and drops gone subscriptions', async () => {
    const devices = new DeviceStore(path.join(dir, 'devices.json'));
    await devices.load();
    const sub = (n: string) => ({ endpoint: `https://web.push.apple.com/${n}`, keys: { p256dh: 'p', auth: 'a' } });
    const a = await devices.create({ name: 'a', person: 'you', role: 'grown-up' });
    const b = await devices.create({ name: 'b', person: 'kids', role: 'kid' });
    const c = await devices.create({ name: 'c', person: 'partner', role: 'grown-up' });
    await devices.update(a.device.id, { push: sub('a') });
    await devices.update(b.device.id, { push: sub('b'), notify: { events: true, lists: false, tv: false } });
    await devices.update(c.device.id, { push: sub('gone') });

    const send = vi.fn(async (s: { endpoint: string }, _body?: string) => {
      if (s.endpoint.endsWith('gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
      return {} as never;
    });
    const file = path.join(dir, 'vapid.json');
    const push = new PushService({ file, subject: 'https://home.example.dev', devices, send: send as never });
    await push.init();
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const key = push.publicKey();
    const again = new PushService({ file, subject: 'x', devices });
    await again.init();
    expect(again.publicKey()).toBe(key);

    expect(await push.notify('lists', { title: 'Groceries', body: 'Milk', tag: 't' }, a.device.id)).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(devices.get(c.device.id)?.push).toBeNull();
    expect(await push.notify('events', { title: 'Swim', body: 'In an hour', tag: 't' })).toBe(2);

    const reminders = new EventReminders({
      push,
      events: async () => [ev('swim', 60)],
      people: () => ({ kids: 'Riya' }),
      formatTime: () => '4 PM',
      now: () => at,
    });
    send.mockClear();
    await reminders.tick();
    await reminders.tick();
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(send.mock.calls[0]![1]))).toMatchObject({ title: 'Riya: swim', body: 'In an hour, at 4 PM' });
    await devices.settled();
  });
});

describe('display stream', () => {
  it('is for this device only', async () => {
    const app = Fastify();
    const stream = new DisplayStream();
    stream.register(app);
    const res = await app.inject({ url: '/api/display/stream', remoteAddress: '192.168.1.20' });
    expect(res.statusCode).toBe(403);
    expect(stream.listeners()).toBe(0);
    stream.send({ type: 'toast', text: 'nobody listening' });
    await app.close();
  });

  it('streams events to the display', async () => {
    const app = Fastify();
    const stream = new DisplayStream();
    stream.register(app);
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const res = await fetch(`${address}/api/display/stream`);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    await vi.waitFor(() => expect(stream.listeners()).toBe(1));
    stream.send({ type: 'key', key: 'Enter' });
    let text = '';
    while (!text.includes('event: key')) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain('data: {"key":"Enter"}');
    await reader.cancel();
    stream.close();
    await app.close();
  });
});

describe('photos from phones', () => {
  it('stores a cleaned copy with an id the album sync never touches, and deletes it fully', async () => {
    const photosDir = path.join(dir, 'photos');
    const store = new UploadStore({ photosDir, stateFile: path.join(dir, 'uploads.json'), process: processPhoto });
    await store.load();
    const jpeg = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#357' } })
      .jpeg()
      .toBuffer();
    const up = await store.add(jpeg, 'Asha');
    expect(up.id.startsWith('u-')).toBe(true);
    expect((await readdir(photosDir)).sort()).toEqual([`${up.id}.blur.jpg`, `${up.id}.jpg`].sort());
    await expect(store.add(Buffer.from('not an image'), 'Asha')).rejects.toThrow();

    const reloaded = new UploadStore({ photosDir, stateFile: path.join(dir, 'uploads.json'), process: processPhoto });
    await reloaded.load();
    expect(reloaded.list().map((u) => u.id)).toEqual([up.id]);
    expect(await reloaded.remove(up.id)).toBe(true);
    expect(await readdir(photosDir)).toEqual([]);
  });
});

describe('settings applied live', () => {
  it('copies only display settings into the running config', async () => {
    const base = { LATITUDE: '1', LONGITUDE: '2', DATA_DIR: dir };
    const running = loadConfig(base);
    const next = loadConfig({ ...base, NAME_YOU: 'Asha', CLOCK_FORMAT: '24h', TEMPERATURE_UNIT: 'celsius', PORT: '9999' });
    applyLive(running, next);
    expect(running.names.you).toBe('Asha');
    expect(running.display.clock).toBe('24h');
    expect(running.display.temperatureUnit).toBe(loadConfig(base).display.temperatureUnit);
    expect(running.port).toBe(8787);
    expect(LIVE_KEYS.has('TEMPERATURE_UNIT')).toBe(false);
    expect(LIVE_KEYS.has('PHONE_URL')).toBe(false);
  });
});

describe('Todoist writes', () => {
  it('sends the token only in the header and never puts bad ids in a URL', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const token = 'x'.repeat(40);
    const fetchImpl = (async (url: string | URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ id: '99' }));
    }) as typeof fetch;
    expect(await addTask(token, { content: ' Milk ', projectId: 'p1', sectionId: 's1' }, fetchImpl)).toBe('99');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ content: 'Milk', project_id: 'p1', section_id: 's1' });
    expect(calls[0]!.url).not.toContain(token);
    await closeTask(token, 'abc', fetchImpl);
    expect(calls.at(-1)!.url).toBe('https://api.todoist.com/api/v1/tasks/abc/close');
    await expect(closeTask(token, '../projects', fetchImpl)).rejects.toThrow(/invalid/);
    await expect(deleteTask(token, 'a/b', fetchImpl)).rejects.toThrow(/invalid/);
    await expect(addTask(token, { content: 'x', projectId: 'p?1', sectionId: null }, fetchImpl)).rejects.toThrow(/invalid/);

    const rejected = (async () => new Response('', { status: 401 })) as unknown as typeof fetch;
    const err = await closeTask(token, 'abc', rejected).catch((e: Error) => e);
    expect((err as Error).message).not.toContain(token);
  });
});
