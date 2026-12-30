import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent, TodoList } from '../shared/types.js';
import { pieces, speakable } from '../shared/speakable.js';
import { isUndo, jarvisKey, type JarvisState, stripWake, yesNo } from '../shared/voice.js';
import { loadConfig } from '../server/src/config.js';
import {
  ANSWER_SCHEMA,
  buildMessages,
  FINAL_SCHEMA,
  fixWeekdays,
  NEEDS,
  describe as describeHousehold,
  type Household,
  toCards,
  toPlan,
} from '../server/src/voice/brain.js';
import { CHUNK, level, toWav, Turn } from '../server/src/voice/detect.js';
import { Groq, VoiceError } from '../server/src/voice/groq.js';
import { Jarvis, look, SHOW_MS } from '../server/src/voice/jarvis.js';
import { Listener, type ListenerEvent } from '../server/src/voice/listener.js';
import { captureFixes, pickCaptureDevice } from '../server/src/voice/mic.js';
import { isQuiet, type Mouth, MouthProcess } from '../server/src/voice/mouth.js';
import { ensureModels, MODELS } from '../server/src/voice/models.js';
import { readScore, spotterProgram, WhisperSpotter } from '../server/src/voice/name.js';
import { glide, loadPhonemizer, pieceToIds, toIds } from '../server/src/voice/phonemes.js';
import { finish, levels, OUT_BYTES, silence, VOICE_RATE } from '../server/src/voice/sound.js';
import { type Hands, NOTE, perform, pickCalendar } from '../server/src/voice/perform.js';
import { registerVoiceRoutes, type VoiceControls } from '../server/src/voice/routes.js';
import { foundCard, MAX_FOUND, search, upcoming } from '../server/src/voice/search.js';
import { VoiceStore } from '../server/src/voice/usage.js';

// Low-entropy on purpose: a test key must never look like a real one to the secret scanners.
const KEY = 'x'.repeat(40);

const lists: TodoList[] = [
  {
    id: 'g',
    name: 'Grocery 🛒',
    projectId: 'p1',
    sectionId: 's1',
    items: [
      { id: 't1', title: 'Bread' },
      { id: 't2', title: 'Rice', for: 'partner' },
    ],
  },
  { id: 'c', name: 'Chores', projectId: 'p1', sectionId: 's2', items: [] },
];
const event = (over: Partial<CalendarEvent>): CalendarEvent => ({
  id: 'e',
  title: 'Dentist',
  person: 'you',
  allDay: false,
  start: '2026-12-30T15:00:00Z',
  end: '2026-12-30T16:00:00Z',
  ...over,
});
/** Tuesday, December 29, 4 PM in New York. */
const home: Household = {
  now: new Date('2026-12-29T21:00:00Z'),
  timezone: 'America/New_York',
  clock: '12h',
  names: { you: 'Sam', partner: 'Priya', kids: 'Maya', family: 'Family' },
  events: [],
  lists,
  weather: null,
  about: {
    place: 'Springfield',
    worldClocks: [{ label: 'Mumbai', timeZone: 'Asia/Kolkata' }],
    system: {
      cpuPercent: 12.4,
      memoryPercent: 61,
      memoryUsedMb: 1126,
      memoryTotalMb: 1845,
      temperatureC: 45.3,
      power: { underVoltage: false, throttled: false, everUnderVoltage: false },
      load1: 0.3,
      uptimeSeconds: 90_000,
      sampledAt: '2026-12-29T21:00:00Z',
    },
    disk: { freeGb: 18, totalGb: 29 },
    version: '1.2.3',
    view: 'ambient',
    views: { week: { from: 300, to: 600 }, rotation: [{ view: 'today', minutes: 5 }] },
    tv: { onAt: 390, offAt: 1350 },
    photos: 212,
    behind: ['weather'],
    games: ['Tetris'],
    phones: 2,
    voice: { usedToday: 3, dailyLimit: 90, speaks: true, quiet: { from: 1320, to: 420 } },
  },
  canAddEvents: true,
};
const answer = (over: Record<string, unknown> = {}) => ({
  for_me: true,
  needs: [],
  look_up: [],
  say: 'Add these?',
  asks: false,
  show: [],
  view: 'none',
  add_items: [],
  add_events: [],
  tick_off: [],
  ...over,
});
const swim = {
  title: 'Swim class',
  person: 'kids',
  date: '2027-01-05',
  time: '17:00',
  duration_minutes: 45,
  repeat: 'weekly',
  location: '',
};

describe('what was said', () => {
  it('drops the wake word however it was heard, only at the start', () => {
    expect(stripWake('Hey Jarvis, add milk.')).toBe('add milk.');
    expect(stripWake('Hey, Jarvis! Hey Jarvis. What’s on today?')).toBe('What’s on today?');
    expect(stripWake('Jarvis add milk')).toBe('add milk');
    expect(stripWake('Hey Jarvis.')).toBe('');
    expect(stripWake('Add a Jarvis poster')).toBe('Add a Jarvis poster');
    // Someone else's name stays, so the model can tell it wasn't for Jarvis.
    expect(stripWake('Hey Travis, pass the salt')).toBe('Hey Travis, pass the salt');
  });

  it('also drops what only sounds like the name, when the name is what woke it', () => {
    expect(stripWake('Service, add milk.', true)).toBe('add milk.');
    expect(stripWake('Davis, what’s on today?', true)).toBe('what’s on today?');
    expect(stripWake('Jarvis, Jarvis.', true)).toBe('');
    expect(stripWake('Add milk to the list.', true)).toBe('Add milk to the list.');
    expect(stripWake('Have we got milk?', true)).toBe('Have we got milk?');
    expect(stripWake('Service the car on Friday')).toBe('Service the car on Friday');
  });

  it('knows a plain yes or no, and leaves anything more to the model', () => {
    for (const t of ['Yes.', 'Yeah, do it!', 'Okay, thank you', 'haan', 'Hey Jarvis, yes please', "That's right"])
      expect([t, yesNo(t)]).toEqual([t, 'yes']);
    for (const t of ['No.', 'Nope, cancel that', 'Never mind', 'nahi', "Don't add it"]) expect([t, yesNo(t)]).toEqual([t, 'no']);
    for (const t of ['Yes but make it six', 'No, on Wednesday', 'Thank you.', 'Jarvis', '', 'Add yes to the list'])
      expect([t, yesNo(t)]).toEqual([t, null]);
  });

  it('knows undo', () => {
    expect(isUndo('Hey Jarvis, undo that please.')).toBe(true);
    expect(isUndo('take it back')).toBe(true);
    expect(isUndo('take the bins back')).toBe(false);
  });

  it('gives the remote to Jarvis only while it is on screen', () => {
    expect(jarvisKey('Enter', { phase: 'idle' })).toBeNull();
    expect(jarvisKey('Enter', { phase: 'confirm' })).toBe('yes');
    expect(jarvisKey('Escape', { phase: 'confirm' })).toBe('back');
    expect(jarvisKey('ArrowLeft', { phase: 'confirm' })).toBe('swallow');
    expect(jarvisKey('ArrowLeft', { phase: 'answer' })).toBeNull();
    // OK must never undo by accident: someone who pressed it twice would lose what they just added.
    expect(jarvisKey('Enter', { phase: 'done', canUndo: true })).toBe('swallow');
    expect(jarvisKey('a', { phase: 'confirm' })).toBeNull();
  });
});

describe('from the model to a plan', () => {
  it('takes several things from one request, and shows them in words', () => {
    const plan = toPlan(
      answer({ add_items: [{ list: 'grocery', titles: ['Milk', ' Eggs ', ''] }], add_events: [swim], tick_off: ['[t1]'] }),
      home,
    );
    expect(plan.actions.map((a) => a.type)).toEqual(['items', 'event', 'tick']);
    expect(toCards(plan.actions, home)).toEqual([
      { kind: 'item', title: 'Milk', detail: 'Grocery 🛒' },
      { kind: 'item', title: 'Eggs', detail: 'Grocery 🛒' },
      { kind: 'event', title: 'Swim class', detail: expect.stringMatching(/^Tue, Jan 5 · 5:00\s?PM · every week$/i), person: 'kids' },
      { kind: 'tick', title: 'Bread', detail: 'Grocery 🛒' },
    ]);
  });

  it('never trusts dates, times, lists or ids', () => {
    expect(toPlan(answer({ add_events: [{ ...swim, date: '2026-02-30' }] }), home)).toMatchObject({
      actions: [],
      asks: true,
      say: 'Which day is Swim class?',
    });
    for (const date of ['2026-12-28', '2027-02-30', 'Tuesday'])
      expect(toPlan(answer({ add_events: [{ ...swim, date }] }), home).actions).toEqual([]);
    expect(toPlan(answer({ add_events: [{ ...swim, time: '25:00' }] }), home).actions).toMatchObject([
      { event: { time: null, durationMinutes: 0 } },
    ]);
    expect(toPlan(answer({ add_items: [{ list: 'Nonsense', titles: ['Milk'] }] }), home).actions).toMatchObject([{ list: { id: 'g' } }]);
    expect(toPlan(answer({ tick_off: ['nope'] }), home)).toMatchObject({ actions: [], say: 'I couldn’t find that on your lists.' });
    expect(toPlan(answer({ add_items: [{ list: 'x', titles: ['Milk'] }] }), { ...home, lists: [] })).toMatchObject({
      actions: [],
      asks: false,
    });
    expect(toPlan(answer({ add_events: [swim] }), { ...home, canAddEvents: false }).actions).toEqual([]);
    expect(toPlan({ hello: 1 }, home)).toMatchObject({ actions: [], forMe: true });
    expect(toPlan(answer({ for_me: false, add_items: [{ list: 'Chores', titles: ['Milk'] }] }), home)).toMatchObject({
      forMe: false,
      actions: [],
    });
  });

  it('tells the model what it needs, and nothing private it does not', () => {
    const all = new Set(NEEDS);
    const busy: Household = {
      ...home,
      events: [
        event({ notes: 'door code 1234' }),
        event({ id: 'old', title: 'Yesterday', start: '2026-12-28T15:00:00Z', end: '2026-12-28T16:00:00Z' }),
        event({ id: 'far', title: 'Far away', start: '2027-02-01T15:00:00Z', end: '2027-02-01T16:00:00Z' }),
        event({ id: 'trip', title: 'Trip', allDay: true, start: '2026-12-28', end: '2027-01-02' }),
      ],
    };
    const text = describeHousehold(busy, all, '', look([{ from: '2026-12-30', to: '2027-01-05', terms: [] }], busy));
    expect(text).toContain('Tuesday 2026-12-29 16:00');
    expect(text).toContain('E2 | Wed 2026-12-30 | 10:00-11:00 | Dentist | @you');
    expect(text).toContain('Trip');
    expect(text).toContain('[t2] Rice (@partner)');
    expect(text).not.toMatch(/door code|Yesterday|Far away|Priya|Sam|Maya/);
    // Until a request needs it: no events, items or weather, and only names that were just spoken.
    const first = buildMessages(busy, 'Swim class for Maya on Tuesday', [])[0]!.content;
    expect(first).toContain('Grocery');
    expect(first).toContain('called maya');
    expect(first).not.toMatch(/Dentist|Trip|Bread|Rice|Priya|Sam\b/);
  });

  it('knows Ourglass itself, when asked', () => {
    const before = buildMessages(home, 'how much RAM is free?', [])[0]!.content;
    expect(before).toContain('Ourglass: not loaded');
    expect(before).toContain('"Change settings"'); // how to use it needs no asking
    expect(before).not.toMatch(/Springfield|1\.8 GB/);
    const loaded = describeHousehold(home, new Set(['ourglass']));
    for (const fact of [
      'Location: Springfield',
      'Mumbai Wed 02:30',
      'CPU 12% busy, RAM 1.1 of 1.8 GB used (61%), 45°C (114°F), disk 18 of 29 GB free, running for 1 days 1 hours, power fine',
      'version: 1.2.3',
      'Screen now: Photo. Screens in turn: Home 5 min. Week from 05:00 to 10:00',
      'TV: on at 06:30, off at 22:30',
      'shown on the TV: 212',
      'Not up to date right now: weather',
      '1 games: Tetris',
      '2 paired',
      '3 of 90',
      'except from 22:00 to 07:00',
    ])
      expect(loaded).toContain(fact);
    // Nothing set up, nothing measured (a Mac): still true sentences.
    const bare = {
      ...home.about!,
      place: '',
      worldClocks: [],
      system: null,
      disk: null,
      view: null,
      tv: null,
      games: null,
      phones: null,
      behind: [],
    };
    const little = describeHousehold({ ...home, about: bare }, new Set(['ourglass']));
    expect(little).toMatch(/Location: not set.*\nThe Pi: no readings/);
    expect(little).not.toMatch(/undefined|null|NaN/);
    expect(describeHousehold({ ...home, about: null }, new Set(['ourglass']))).toContain('Ourglass: not loaded');
  });

  it('knows who added and ticked off what, the hours ahead and the sun', () => {
    const at = '2026-12-29T20:00:00Z';
    const list: TodoList = {
      ...lists[0]!,
      items: [{ id: 't1', title: 'Bread', by: 'partner' }],
      done: [{ id: 'd', title: 'Milk', by: 'you', at }],
    };
    const weather = {
      unit: 'F' as const,
      current: { temp: 40, code: 0, isDay: true },
      daily: [
        { date: '2026-12-29', code: 3, high: 44, low: 30, precipChance: 10, sunrise: '2026-12-29T07:19', sunset: '2026-12-29T16:36' },
      ],
      hourly: [{ time: '2026-12-29T17:00', temp: 38, code: 61, precipChance: 60 }],
    };
    const text = describeHousehold({ ...home, lists: [list], weather }, new Set(['list_items', 'weather']));
    expect(text).toContain('[t1] Bread (added by @partner). Ticked off today: Milk (by @you)');
    expect(text).toContain('by the hour (chance of rain): 17:00 38° rain (60%)');
    expect(text).toContain('sun 07:19-16:36');
  });

  it('puts the names in on this device', () => {
    expect(toPlan(answer({ say: '@Partner has the dentist, @kids swims.' }), home)).toMatchObject({
      say: 'Priya has the dentist, Maya swims.',
      raw: '@Partner has the dentist, @kids swims.',
    });
  });

  it('stays well inside the free plan’s tokens per minute, even in a busy house', () => {
    const many = Array.from({ length: 300 }, (_, i) =>
      event({ id: `${i}`, title: `Something with quite a long title number ${i}`, location: 'Somewhere on Main Street' }),
    );
    const long = { ...lists[0]!, items: Array.from({ length: 200 }, (_, i) => ({ id: `t${i}`, title: `Item number ${i}` })) };
    const [system] = buildMessages(
      { ...home, events: many, lists: [long, long] },
      'hello',
      [],
      new Set(NEEDS),
      look([{ from: '2026-12-29', to: '2027-12-29', terms: [] }], { ...home, events: many }),
      true,
    );
    expect(system!.content.length / 4).toBeLessThan(4_500);
  });

  it('has a schema strict mode accepts: every field required, nothing extra', () => {
    const check = (s: Record<string, unknown>) => {
      if (s.type === 'object') {
        expect(s.additionalProperties).toBe(false);
        expect(s.required).toEqual(Object.keys(s.properties as object));
        Object.values(s.properties as Record<string, Record<string, unknown>>).forEach(check);
      } else if (s.type === 'array') check(s.items as Record<string, unknown>);
    };
    check(ANSWER_SCHEMA);
    check(FINAL_SCHEMA);
    expect(Object.keys(FINAL_SCHEMA.properties as object)).not.toContain('look_up');
  });
});

describe('looking things up', () => {
  const day = (id: string, title: string, start: string, end: string, over: Partial<CalendarEvent> = {}) =>
    event({ id, title, allDay: true, start, end, person: 'family', ...over });
  const events = [
    day('m', 'Memorial Day', '2027-05-31', '2027-06-01'),
    day('l', 'Lakshmi Pujan', '2027-10-29', '2027-10-30'),
    day('b', 'Asha’s Birthday', '2027-03-14', '2027-03-15'),
    day('t', 'Trip', '2027-01-30', '2027-02-03'),
    event({ id: 's1', title: 'Swim', person: 'kids', start: '2027-01-05T22:00:00Z', end: '2027-01-05T23:00:00Z' }),
    event({ id: 's2', title: 'Swim', person: 'kids', start: '2027-01-12T22:00:00Z', end: '2027-01-12T23:00:00Z' }),
    event({ id: 'n', title: 'Late film', start: '2027-02-01T03:00:00Z', end: '2027-02-01T05:00:00Z' }), // Jan 31 in New York
    day('d', 'Tacos', '2027-01-06', '2027-01-07', { kind: 'meal' }),
  ];
  const h = { ...home, events };
  const find = (from: string, to: string, ...terms: string[]) =>
    search(events, { from, to, terms }, home.timezone).found.map((f) => f.event.title);
  const year = ['2026-12-29', '2027-12-29'] as const;

  it('finds a whole month, by the family’s own days, with repeats as one and without every dinner', () => {
    expect(find('2027-01-01', '2027-01-31')).toEqual(['Swim', 'Trip', 'Late film']);
    expect(find('2027-01-04', '2027-01-10')).toEqual(['Swim', 'Tacos']);
    expect(find('2027-02-01', '2027-02-28')).toEqual(['Trip']); // still going on
    const { found } = search(events, { from: '2027-01-01', to: '2027-01-31', terms: [] }, home.timezone);
    expect(foundCard(found[0]!, home.now, home.timezone, '12h')).toMatchObject({
      title: 'Swim',
      detail: expect.stringMatching(/^Jan 5, Jan 12 · 5:00\s?PM$/i),
      person: 'kids',
    });
  });

  it('finds one thing by any of its names', () => {
    expect(find(...year, 'diwali', 'lakshmi puja')).toEqual(['Lakshmi Pujan']);
    expect(find(...year, "asha's birthday")).toEqual(['Asha’s Birthday']);
    expect(find(...year, 'rohan birthday')).toEqual([]);
    expect(find('2027-02-01', '2027-02-31')).toEqual(['Trip']); // the model needn't know how long February is
    expect(find('soon', '2027-03-30')).toEqual([]);
  });

  it('looks for the main day of Diwali too, not only the day with Diwali in its name', () => {
    const days = [...events, day('p', 'Diwali Padwa', '2027-10-30', '2027-10-31')];
    const [r] = look([{ from: '2027-01-01', to: '2027-12-31', terms: ['diwali'] }], { ...home, events: days });
    expect(r!.found.map((f) => f.event.title)).toEqual(['Lakshmi Pujan', 'Diwali Padwa']);
  });

  it('corrects a weekday that doesn’t belong to its date', () => {
    const fix = (t: string) => fixWeekdays(t, '2026-12-29');
    expect(fix('Diwali is on Saturday, October 29, 2027.')).toBe('Diwali is on Friday, October 29, 2027.');
    expect(fix('Memorial Day is on Sunday, May 31.')).toBe('Memorial Day is on Monday, May 31.');
    expect(fix('Swim on Mon, Jan 5 and Thu Jan 14th at 10 AM.')).toBe('Swim on Tue, Jan 5 and Thu Jan 14th at 10 AM.');
    expect(fix('Tomorrow is Tuesday, December 30.')).toBe('Tomorrow is Wednesday, December 30.');
    for (const t of ['Brunch on Sunday at 11.', 'Friday, February 30', 'Sunday, March 14, 2027']) expect(fix(t)).toBe(t);
  });

  it('keeps to a limit and says how many are left', () => {
    const many = Array.from({ length: MAX_FOUND + 5 }, (_, i) => day(`${i}`, `Thing ${i}`, '2027-01-05', '2027-01-06'));
    const r = search(many, { from: '2027-01-01', to: '2027-01-31', terms: [] }, home.timezone);
    expect([r.found.length, r.more]).toEqual([MAX_FOUND, 5]);
  });

  it('takes a month that is long over as the next one, but leaves last week alone', () => {
    const at = (from: string, to: string) => upcoming({ from, to, terms: [] }, '2026-12-29');
    expect(at('2026-05-01', '2026-05-31')).toMatchObject({ from: '2027-05-01', to: '2027-05-31' });
    expect(at('2024-02-29', '2024-02-29')).toMatchObject({ from: '2027-02-28', to: '2027-02-28' });
    expect(at('2026-12-21', '2026-12-27')).toMatchObject({ from: '2026-12-21' });
    expect(at('2027-05-01', '2027-05-31')).toMatchObject({ from: '2027-05-01' });
  });

  it('always has an answer, and shows what it found even if the model forgets', () => {
    const plan = (from: string, to: string, terms: string[], over: Record<string, unknown>, fresh = true) =>
      toPlan(answer(over), h, look([{ from, to, terms }], h), fresh);
    const diwali = plan(...year, ['diwali', 'lakshmi pujan'], { say: 'Friday, October 29.' });
    expect(diwali.found.map((f) => f.event.title)).toEqual(['Lakshmi Pujan']);
    // Not again on whatever is said next.
    expect(plan(...year, ['lakshmi pujan'], { say: 'You’re welcome.' }, false).found).toEqual([]);
    expect(plan('2027-01-01', '2027-01-31', [], { say: 'Three things.', show: ['E1', 'E9'] }).found).toHaveLength(1);
    expect(plan(...year, ['rohan birthday'], { say: '' }).say).toBe('That isn’t on the calendar.');
    expect(plan(...year, ['rohan birthday'], { say: 'I’m checking the calendar…' }).say).toBe('That isn’t on the calendar.');
    expect(plan('2026-12-20', '2026-12-26', [], { say: '' }).say).toContain('not back');
    expect(plan('2030-01-01', '2030-12-31', ['diwali'], { say: '' }).say).toContain('further ahead');
    expect(describeHousehold(h, new Set(), '', look([{ from: '2030-01-01', to: '2030-12-31', terms: [] }], h))).toContain('too far ahead');
  });

  it('sends history in the shape of the schema it goes with', () => {
    const history = [{ heard: 'hi', reply: JSON.stringify(answer()) }];
    const keys = (final: boolean) => Object.keys(JSON.parse(buildMessages(h, 'x', history, new Set(), [], final)[2]!.content) as object);
    expect(keys(false).sort()).toEqual([...(ANSWER_SCHEMA.required as string[])].sort());
    expect(keys(true).sort()).toEqual([...(FINAL_SCHEMA.required as string[])].sort());
  });
});

describe('Groq', () => {
  const groq = (fetchImpl: typeof fetch) =>
    new Groq({ apiKey: KEY, model: 'openai/gpt-oss-120b', speechModel: 'whisper-large-v3-turbo', fetchImpl });
  const reply = (body: unknown, status = 200) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

  it('sends the recording, and drops what Whisper makes up from noise', async () => {
    const f = reply({ text: ' Add milk. ', segments: [{ no_speech_prob: 0.01, avg_logprob: -0.2 }] });
    expect(await groq(f).transcribe(toWav([new Int16Array(CHUNK)]), 'Sam')).toBe('Add milk.');
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect((init!.body as FormData).get('model')).toBe('whisper-large-v3-turbo');
    const noise = reply({ text: 'Thank you.', segments: [{ no_speech_prob: 0.9, avg_logprob: -1 }] });
    expect(await groq(noise).transcribe(Buffer.alloc(0), '')).toBe('');
  });

  it('asks for exactly the schema and parses it', async () => {
    const f = reply({ choices: [{ message: { content: '{"a":1}' } }] });
    expect(await groq(f).think([{ role: 'user', content: 'hi' }], ANSWER_SCHEMA)).toEqual({ a: 1 });
    expect(JSON.parse(f.mock.calls[0]![1]!.body as string)).toMatchObject({
      response_format: { type: 'json_schema', json_schema: { strict: true } },
    });
  });

  it('turns to the smaller model when the main one is busy, but not when the key is wrong', async () => {
    const f = vi.fn<typeof fetch>(async (_url, init) =>
      JSON.parse(init!.body as string).model === 'openai/gpt-oss-20b'
        ? new Response(JSON.stringify({ choices: [{ message: { content: '{"small":true}' } }] }))
        : new Response('{}', { status: 429 }),
    );
    expect(await groq(f).think([], {})).toEqual({ small: true });
    const wrong = reply({}, 401);
    await expect(groq(wrong).think([], {})).rejects.toMatchObject({ kind: 'key' });
    expect(wrong).toHaveBeenCalledOnce();
  });

  it('turns failures into a kind, without the key or the request', async () => {
    const kind = async (f: typeof fetch) => {
      const err = await groq(f)
        .think([{ role: 'user', content: 'private words' }], {})
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(err).toBeInstanceOf(VoiceError);
      expect(String(err)).not.toMatch(/xxxx|private/);
      return (err as VoiceError).kind;
    };
    expect(await kind(reply({}, 429))).toBe('busy');
    expect(await kind(reply({}, 401))).toBe('key');
    expect(await kind(reply({}, 500))).toBe('failed');
    expect(await kind(reply({ nope: 1 }))).toBe('failed');
    expect(await kind(reply({ choices: [{ message: { content: 'not json' } }] }))).toBe('failed');
    expect(await kind(async () => Promise.reject(new TypeError('fetch failed')))).toBe('offline');
  });
});

describe('a conversation', () => {
  let shown: JarvisState[];
  let said: string;
  let thought: unknown;
  let ear: Record<'wait' | 'reply' | 'pause', ReturnType<typeof vi.fn<() => void>>>;
  let hands: { [K in keyof Hands]: ReturnType<typeof vi.fn> };
  let think: ReturnType<typeof vi.fn>;
  let allowed: boolean;
  let views: string[];
  let jarvis: Jarvis;
  const wav = Buffer.from('RIFF');
  const phase = () => jarvis.state().phase;
  const speak = async (text: string, a?: unknown) => {
    said = text;
    if (a !== undefined) thought = a;
    await jarvis.heard(wav);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    shown = [];
    views = [];
    allowed = true;
    ear = { wait: vi.fn(), reply: vi.fn(), pause: vi.fn() };
    let n = 0;
    hands = {
      addTask: vi.fn(async () => `new${++n}`),
      closeTask: vi.fn(async () => {}),
      reopenTask: vi.fn(async () => {}),
      deleteTask: vi.fn(async () => {}),
      calendars: vi.fn(async () => [{ id: 'cal', name: 'Family', color: null, owner: 'you' }]),
      createEvent: vi.fn(async () => 'uid1'),
      undoEvent: vi.fn(async () => true),
      refresh: vi.fn(),
    };
    think = vi.fn(async () => thought);
    jarvis = new Jarvis({
      ear,
      groq: { transcribe: async () => said, think: think as never },
      household: async () => home,
      hands: hands as unknown as Hands,
      take: () => allowed,
      show: (s) => shown.push(s),
      view: (v) => views.push(v),
      log: () => {},
    });
  });
  afterEach(() => vi.useRealTimers());

  const milk = answer({ add_items: [{ list: 'Grocery', titles: ['Milk', 'Eggs'] }], add_events: [swim] });

  it('hears, shows, waits for a yes, writes, and can undo', async () => {
    jarvis.wake();
    expect(phase()).toBe('listening');
    await speak('Hey Jarvis, add milk and eggs, and swim class every Tuesday at five.', milk);
    expect(jarvis.state()).toMatchObject({
      phase: 'confirm',
      replying: true,
      heard: 'add milk and eggs, and swim class every Tuesday at five.',
    });
    expect(jarvis.state().cards).toHaveLength(3);
    expect(ear.reply).toHaveBeenCalledOnce();
    expect(hands.addTask).not.toHaveBeenCalled();

    await speak('Yes!');
    expect(think).toHaveBeenCalledOnce(); // a plain yes doesn't cost a second thought
    expect(hands.addTask).toHaveBeenCalledWith({ content: 'Milk', projectId: 'p1', sectionId: 's1', description: NOTE });
    expect(hands.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Swim class', calendarId: 'cal', repeat: 'weekly' }),
      NOTE,
    );
    expect(jarvis.state()).toMatchObject({ phase: 'done', canUndo: true });

    await jarvis.back();
    expect(hands.deleteTask.mock.calls).toEqual([['new1'], ['new2']]);
    expect(hands.undoEvent).toHaveBeenCalledWith('uid1');
    expect(jarvis.state()).toMatchObject({ phase: 'done', canUndo: false });
  });

  it('waits for the request when only the name was said, once', async () => {
    jarvis.wake();
    await speak('Jarvis.');
    expect(jarvis.state()).toMatchObject({ phase: 'listening', replying: true });
    expect(ear.reply).toHaveBeenCalledOnce();
    expect(think).not.toHaveBeenCalled();
    await speak('');
    expect(phase()).toBe('idle');

    jarvis.wake();
    await speak('Jarvis.');
    await speak('Add milk and eggs, and swim class.', milk);
    expect(phase()).toBe('confirm');
  });

  it('writes nothing on no, Back, silence or being walked away from', async () => {
    await speak('add milk', milk);
    await speak('No, cancel.');
    expect(phase()).toBe('idle');
    await speak('add milk', milk);
    await jarvis.back();
    expect(phase()).toBe('idle');
    await speak('add milk', milk);
    jarvis.nothing();
    expect(phase()).toBe('confirm'); // still there for OK on the remote
    vi.advanceTimersByTime(60_000);
    expect(phase()).toBe('idle');
    await jarvis.yes(); // an OK that comes too late
    expect(hands.addTask).not.toHaveBeenCalled();
    expect(hands.createEvent).not.toHaveBeenCalled();
  });

  it('takes a correction instead of a yes', async () => {
    await speak('swim class Tuesday at five', answer({ add_events: [swim] }));
    await speak('Make it six', answer({ add_events: [{ ...swim, time: '18:00' }] }));
    const messages = think.mock.calls[1]![0] as { role: string; content: string }[];
    expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    // In exactly the shape it must answer in, or it copies the wrong one.
    expect(Object.keys(JSON.parse(messages[2]!.content) as object).sort()).toEqual([...(ANSWER_SCHEMA.required as string[])].sort());
    expect(messages[2]!.content).toContain('Swim class');
    await jarvis.yes();
    expect(hands.createEvent).toHaveBeenCalledOnce();
    expect(hands.createEvent.mock.calls[0]![0]).toMatchObject({ time: '18:00' });
  });

  it('keeps the cards when someone in the room says something else', async () => {
    await speak('add milk', milk);
    await speak('Maya, shoes on please', answer({ for_me: false }));
    expect(jarvis.state()).toMatchObject({ phase: 'confirm', say: 'Shall I add these?' });
    await jarvis.yes();
    expect(hands.addTask).toHaveBeenCalledTimes(2);
  });

  it('answers, asks back, and shows screens', async () => {
    await speak('what’s on tomorrow?', answer({ say: 'The dentist at ten.' }));
    expect(jarvis.state()).toMatchObject({ phase: 'answer', say: 'The dentist at ten.' });
    expect(ear.wait).toHaveBeenCalled();
    await speak('add swim class', answer({ say: 'Which day?', asks: true }));
    expect(jarvis.state()).toMatchObject({ phase: 'answer', replying: true });
    expect(ear.reply).toHaveBeenCalledOnce();
    await speak('show the week', answer({ say: '', view: 'week' }));
    expect(views).toEqual(['week']);
    expect(phase()).toBe('idle');
  });

  it('is shown the calendar only when a question needs it', async () => {
    const tomorrow = { from: '2026-12-30', to: '2026-12-30', terms: [] };
    think.mockResolvedValueOnce(answer({ say: '', look_up: [tomorrow] }));
    await speak('what’s on tomorrow?', answer({ say: 'Nothing.' }));
    const sent = think.mock.calls.map((c) => (c[0] as { content: string }[])[0]!.content);
    expect(sent.map((t) => t.includes('Calendar: nothing looked up yet'))).toEqual([true, false]);
    expect(sent[1]).toContain('Weather: not loaded');
    expect(think.mock.calls.map((c) => c[1] as unknown)).toEqual([ANSWER_SCHEMA, FINAL_SCHEMA]);
    expect(jarvis.state()).toMatchObject({ phase: 'answer', say: 'Nothing.' });
    // A model that keeps asking doesn't go round in circles.
    think.mockClear();
    await jarvis.back();
    await speak('and then?', answer({ say: '', needs: ['weather'] }));
    expect(think).toHaveBeenCalledTimes(2);
    expect(phase()).toBe('problem');
  });

  it('is shown Ourglass when it says it has to check, instead of leaving it at that', async () => {
    think.mockResolvedValueOnce(answer({ say: 'I need to check the number of photos.' }));
    await speak('how many photos do you have?', answer({ say: 'There are 212 photos.' }));
    expect(think).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(think.mock.calls[1]![0])).toContain('shown on the TV: 212');
    expect(JSON.stringify(think.mock.calls[1]![0])).toContain('Answer the family now');
    expect(jarvis.state()).toMatchObject({ phase: 'answer', say: 'There are 212 photos.' });
    // An answer that only mentions checking is an answer.
    await speak('is it open?', answer({ say: 'I can’t look that up; check their website.' }));
    expect(think).toHaveBeenCalledTimes(3);
  });

  it('slips away when nobody was talking to it', async () => {
    jarvis.wake();
    jarvis.nothing();
    expect(phase()).toBe('idle');
    await speak('Hey Travis, pass the salt', answer({ for_me: false }));
    expect(phase()).toBe('idle');
    await speak('Hey Jarvis.');
    expect(phase()).toBe('idle');
  });

  it('says what went wrong, then goes back to waiting', async () => {
    think.mockRejectedValueOnce(new VoiceError('offline', 'x'));
    await speak('add milk');
    expect(jarvis.state()).toMatchObject({ phase: 'problem', say: expect.stringContaining('internet') });
    vi.advanceTimersByTime(SHOW_MS.problem);
    expect(phase()).toBe('idle');
    allowed = false;
    think.mockClear();
    await speak('add milk');
    expect(jarvis.state()).toMatchObject({ phase: 'problem', say: expect.stringContaining('today') });
    expect(think).not.toHaveBeenCalled();
  });

  it('is honest when only some of it was saved, and undoes only that', async () => {
    await speak('add milk', milk);
    hands.addTask.mockRejectedValueOnce(new Error('503'));
    await jarvis.yes();
    expect(jarvis.state()).toMatchObject({ phase: 'done', say: expect.stringContaining('2 of 3') });
    expect(jarvis.state().cards!.map((c) => !!c.failed)).toEqual([true, false, false]);
    await jarvis.back();
    expect(hands.deleteTask).toHaveBeenCalledOnce();

    await speak('add milk', answer({ add_items: [{ list: 'Grocery', titles: ['Milk'] }] }));
    hands.addTask.mockRejectedValueOnce(new Error('503'));
    await jarvis.yes();
    expect(jarvis.state()).toMatchObject({ phase: 'problem', say: expect.stringContaining('Nothing was added') });
  });

  it('drops an answer to something already cancelled', async () => {
    let finish!: (v: unknown) => void;
    think.mockReturnValueOnce(new Promise((r) => (finish = r)));
    said = 'add milk';
    const hearing = jarvis.heard(wav);
    await vi.advanceTimersByTimeAsync(0);
    await jarvis.back();
    finish(milk);
    await hearing;
    expect(phase()).toBe('idle');
    await jarvis.yes();
    expect(hands.addTask).not.toHaveBeenCalled();
  });

  it('a double OK writes once', async () => {
    await speak('add milk', milk);
    await Promise.all([jarvis.yes(), jarvis.yes()]);
    expect(hands.addTask).toHaveBeenCalledTimes(2); // milk, eggs
  });

  it('undoes by voice, once, and only for a while', async () => {
    await speak('add milk', milk);
    await jarvis.yes();
    vi.advanceTimersByTime(60_000);
    await speak('Hey Jarvis, undo that');
    expect(hands.deleteTask).toHaveBeenCalledTimes(2);
    await speak('undo');
    expect(jarvis.state()).toMatchObject({ phase: 'problem', say: 'There’s nothing to undo.' });
  });
});

describe('a conversation out loud', () => {
  let ear: Record<'wait' | 'reply' | 'pause', ReturnType<typeof vi.fn<() => void>>>;
  let able: boolean;
  let spoken: string[];
  let finished: (() => void) | null;
  let mouth: Mouth;
  let thought: unknown;
  let said: string;
  let addTask: ReturnType<typeof vi.fn>;
  let jarvis: Jarvis;
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const hear = async (text: string, a?: unknown) => {
    [said, thought] = [text, a ?? thought];
    await jarvis.heard(Buffer.from('RIFF'));
  };
  const finishSpeaking = async () => {
    finished!();
    await settle();
  };
  /** What the ear was last told to do. */
  const earIs = () => {
    const last = (['wait', 'reply', 'pause'] as const).map((k) => [k, ear[k].mock.invocationCallOrder.at(-1) ?? 0] as const);
    return last.sort((x, y) => y[1] - x[1])[0]![0];
  };

  beforeEach(() => {
    vi.useFakeTimers();
    able = true;
    spoken = [];
    finished = null;
    ear = { wait: vi.fn(), reply: vi.fn(), pause: vi.fn() };
    addTask = vi.fn(async () => 'new1');
    mouth = {
      able: () => able,
      say: (text) => {
        spoken.push(text);
        return new Promise((resolve) => (finished = resolve));
      },
      stop: () => {
        finished?.();
        finished = null;
      },
    };
    jarvis = new Jarvis({
      ear,
      mouth,
      groq: { transcribe: async () => said, think: (async () => thought) as never },
      household: async () => home,
      hands: { addTask, deleteTask: async () => {}, refresh: () => {} } as unknown as Hands,
      take: () => true,
      show: () => {},
      view: () => {},
      log: () => {},
    });
  });
  afterEach(() => vi.useRealTimers());
  const milk = answer({ add_items: [{ list: 'Grocery', titles: ['Milk'] }] });

  it('says the question, and only then listens for the yes', async () => {
    await hear('add milk', milk);
    expect(spoken).toEqual(['Shall I add this?']);
    expect(jarvis.state()).toMatchObject({ phase: 'confirm', speaking: true });
    expect(jarvis.state().replying).toBeUndefined();
    expect(earIs()).toBe('pause');
    await finishSpeaking();
    expect(jarvis.state()).toMatchObject({ phase: 'confirm', replying: true });
    expect(jarvis.state().speaking).toBeUndefined();
    expect(earIs()).toBe('reply');

    await hear('yes');
    expect(spoken.at(-1)).toBe('Done.');
    expect(earIs()).toBe('pause');
    await finishSpeaking();
    expect(jarvis.state()).toMatchObject({ phase: 'done', canUndo: true });
    expect(earIs()).toBe('wait');
    await vi.advanceTimersByTimeAsync(SHOW_MS.done);
    expect(jarvis.state().phase).toBe('idle');
  });

  it('stops talking at once on OK or Back, and never reopens the ear for what it was saying', async () => {
    await hear('add milk', milk);
    await jarvis.back();
    await settle();
    expect(jarvis.state().phase).toBe('idle');
    expect(ear.reply).not.toHaveBeenCalled();
    expect(addTask).not.toHaveBeenCalled();

    await hear('add milk', milk);
    await jarvis.yes();
    await settle();
    expect(addTask).toHaveBeenCalledOnce();
    expect(ear.reply).not.toHaveBeenCalled();
    expect(jarvis.state()).toMatchObject({ phase: 'done', speaking: true });
  });

  it('asks once: cards nobody answers stay without being read out again', async () => {
    await hear('add milk', milk);
    await finishSpeaking();
    jarvis.nothing();
    expect(spoken).toHaveLength(1);
    expect(jarvis.state().phase).toBe('confirm');
  });

  it('says answers and problems, and does without a voice at night', async () => {
    await hear('what’s on?', answer({ say: 'Nothing today.' }));
    expect(jarvis.state()).toMatchObject({ phase: 'answer', speaking: true });
    await finishSpeaking();
    expect(earIs()).toBe('wait');
    await jarvis.back();
    await hear('undo');
    expect(spoken).toEqual(['Nothing today.', 'There’s nothing to undo.']);

    able = false;
    await hear('add milk', milk);
    expect(spoken).toHaveLength(2);
    expect(jarvis.state()).toMatchObject({ phase: 'confirm', replying: true });
    expect(earIs()).toBe('reply');
  });

  it('never gets stuck on a voice that doesn’t come back', async () => {
    await hear('add milk', milk);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(jarvis.state().phase).toBe('idle');
    expect(earIs()).toBe('wait');
  });
});

describe('the mouth', () => {
  it('reads times, dates and symbols as a person would', () => {
    const cases: [string, string][] = [
      ['Priya has the dentist at 10:05 AM on Tue, Jan 5.', 'Priya has the dentist at 10 oh 5 A M on Tuesday, January the 5th.'],
      ['Diwali is on Friday, October 29, 2027.', 'Diwali is on Friday, October the 29th, 2027.'],
      ['From 5:00 PM – 6:30 PM · every week', 'From 5 P M to 6 30 P M, every week'],
      ['At 17:00, then 8:00.', "At 17 hundred, then 8 o'clock."],
      ['Nothing on January 1–3.', 'Nothing on January the 1st to the 3rd.'],
      ['It’s -3°F – windy, 20% rain.', "It's minus 3 degrees, windy, 20 percent rain."],
      ['Check GROQ_API_KEY in the settings.', 'Check groq A P I key in the settings.'],
      ['🎉 “Milk & eggs” added!', 'Milk and eggs added!'],
      ['It may be 5 or 6. You may 3 times.', 'It may be 5 or 6. You may 3 times.'],
      ['1,200 steps, 3.5 km', '1200 steps, 3.5 km'],
      ['दूध 🥛', ''],
      ['', ''],
    ];
    for (const [text, spoken] of cases) expect(speakable(text)).toBe(spoken);
  });

  it('starts on a long answer before all of it is ready, and keeps its melody', () => {
    expect(pieces('Shall I add this?')).toEqual([[{ words: 'Shall I add this', end: '?' }]]);
    expect(pieces('Done. Really?').map((p) => p[0]!.end)).toEqual(['.', '?']);
    expect(pieces('It is 3.5 km')).toEqual([[{ words: 'It is 3.5 km', end: '.' }]]);
    const long = pieces('You have three things this weekend: swimming at 9 30, brunch with friends, and a birthday party in the park.');
    expect(long.length).toBeGreaterThan(1);
    expect(long.flat().map((c) => c.end)).toEqual([':', ',', ',', '.']);
    // The first words soon, then longer pieces.
    expect(pieces('Diwali is on Friday, October the 29th, 2027.').map((p) => p.map((c) => c.words).join('|'))).toEqual([
      'Diwali is on Friday',
      'October the 29th|2027',
    ]);
    expect(pieces('')).toEqual([]);
  });

  it('turns words into the numbers the voice was trained on', async () => {
    // From Piper itself: "Shall I add these?" and "Done."
    expect(toIds('dˈʌn.')).toEqual([1, 0, 17, 0, 120, 0, 102, 0, 26, 0, 10, 0, 2]);
    expect(toIds('aɪ☃b')).toEqual([1, 0, 161, 0, 15, 0, 2]);
    expect(glide('aɪ ˈæd kwˈaɪət ðɪ ɐ dˈeɪ ɪz θˈɜːtɪ ænd')).toBe('aɪʲ ˈæd kwˈaɪət ðɪʲ ɐ dˈeɪ ɪz θˈɜːtɪ ænd');
    const phonemize = await loadPhonemizer();
    expect(await pieceToIds(pieces('Done.')[0]!, phonemize)).toEqual(toIds('dˈʌn.'));
    expect(await pieceToIds(pieces('Shall I add these?')[0]!, phonemize)).toEqual(toIds('ʃˌæl aɪʲ ˈæd ðˈiːz?'));
  });

  it('finishes the sound: even loudness, no clipping, twice the rate, silence stays silent', () => {
    const tone = (amp: number) => Float32Array.from({ length: VOICE_RATE }, (_, i) => amp * Math.sin((2 * Math.PI * 440 * i) / VOICE_RATE));
    const loudness = (b: Buffer) => {
      let sum = 0;
      for (let i = 0; i < b.length; i += 2) sum += b.readInt16LE(i) ** 2;
      return Math.sqrt(sum / (b.length / 2)) / 32768;
    };
    const quiet = finish(tone(0.05));
    expect(quiet).toHaveLength(OUT_BYTES);
    expect(loudness(quiet)).toBeCloseTo(loudness(finish(tone(0.9))), 2);
    expect(loudness(quiet)).toBeGreaterThan(0.09);
    // A click ten times louder than the speech around it bends instead of wrapping round.
    const click = tone(0.05);
    click[5000] = 1;
    const out = finish(click);
    let top = 0;
    for (let i = 0; i < out.length; i += 2) top = Math.max(top, Math.abs(out.readInt16LE(i)));
    expect(top).toBeLessThanOrEqual(32767);
    expect(finish(new Float32Array(100)).every((b) => b === 0)).toBe(true);
    expect(finish(new Float32Array(0))).toHaveLength(0);
    expect(levels(Buffer.concat([silence(320), quiet]), 160).slice(0, 4)).toEqual([0, 0, expect.any(Number), expect.any(Number)]);
    expect(levels(quiet, 160)[1]).toBeGreaterThan(0.3);
  });

  describe('its process', () => {
    let dir: string;
    let mouth: MouthProcess;
    let log: string[];
    let quiet: boolean;
    const start = async (body: string) => {
      const file = path.join(dir, 'fake.mjs');
      await writeFile(file, body);
      mouth = new MouthProcess({
        modelsDir: dir,
        device: null,
        often: [],
        quiet: () => quiet,
        onLevel: () => {},
        log: (m) => log.push(m),
        file,
      });
      mouth.start();
    };
    beforeEach(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'og-mouth-'));
      log = [];
      quiet = false;
    });
    afterEach(async () => {
      mouth.close();
      await rm(dir, { recursive: true, force: true });
    });
    const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true), { timeout: 5_000 });

    it('says one thing at a time, and resolves when it is said, stopped, or not possible', async () => {
      await start(`process.send({type:'ready'});
        process.on('message', (m) => { if (m.type==='say' && m.text!=='long') process.send({type:'done', id:m.id, ...(m.text==='bad'?{problem:'no TV'}:{})}) })`);
      await mouth.say('too early'); // not ready: silent, and never waits
      await until(() => mouth.able());
      expect(mouth.status()).toBe('ok');
      await mouth.say('hello');
      const long = mouth.say('long');
      mouth.stop();
      await long;
      const replaced = mouth.say('long');
      await mouth.say('bad');
      await replaced;
      expect(mouth.status()).toBe('Couldn’t speak: no TV');
      await mouth.say('hello');
      expect(mouth.status()).toBe('ok');
      quiet = true;
      expect([mouth.able(), mouth.status()]).toEqual([false, 'quiet']);
      await mouth.say('long');
    });

    it('goes on in writing when it dies, and says why', async () => {
      await start(
        `process.send({type:'ready'}); process.on('message', () => { process.send({type:'broken', why:'out of memory'}); setTimeout(() => process.exit(1), 50) })`,
      );
      await until(() => mouth.able());
      await mouth.say('hello');
      await until(() => !mouth.able());
      expect(mouth.status()).toBe('Can’t speak: out of memory');
      expect(log.at(-1)).toContain('Trying again in 10 s');
    });
  });
});

describe('writing', () => {
  it('picks the calendar named after the person, else the family’s, else the first', () => {
    const cal = (name: string) => ({ id: name, name, color: null, owner: 'you' as const });
    const all = [cal('Work'), cal('Maya school'), cal('Family')];
    expect(pickCalendar(all, 'kids', home.names)?.id).toBe('Maya school');
    expect(pickCalendar(all, 'partner', home.names)?.id).toBe('Family');
    expect(pickCalendar(all.slice(0, 1), null, home.names)?.id).toBe('Work');
    expect(pickCalendar([], null, home.names)).toBeNull();
  });

  it('ticks off and reopens', async () => {
    const hands = { closeTask: vi.fn(async () => {}), reopenTask: vi.fn(async () => {}), refresh: vi.fn() };
    const done = await perform(
      [{ type: 'tick', items: [{ id: 't1', title: 'Bread', list: 'Grocery' }] }],
      home.names,
      hands as unknown as Hands,
      () => {},
    );
    expect(await done.undo()).toBe(true);
    expect(hands.reopenTask).toHaveBeenCalledWith('t1');
    expect(hands.refresh).toHaveBeenCalledWith({ lists: true, events: false });
  });
});

describe('the ear', () => {
  const limits = { startMs: 800, pauseMs: 240, maxMs: 1600 };
  const run = (t: Turn, scores: number[]) => scores.map((s) => t.push(s)).find((v) => v !== 'more') ?? 'more';

  it('knows when a request is over', () => {
    expect(run(new Turn(limits), Array(10).fill(0))).toBe('nothing');
    expect(run(new Turn(limits), [0, 1, 1, 0, 0, 0])).toBe('end');
    expect(run(new Turn(limits), [0, 1, 1, 0, 0, 1, 0, 0])).toBe('more'); // a breath isn't the end
    expect(run(new Turn(limits), [0, 1, 0, 0, 0, 0, 0, 0, 0, 0])).toBe('nothing'); // a cupboard door
    expect(run(new Turn(limits), Array(20).fill(1))).toBe('end'); // never longer than the limit
    expect(run(new Turn(limits, true), [0, 0, 0])).toBe('end'); // it was all said before the name was recognised
  });

  const loud = () => new Int16Array(CHUNK).fill(8000);
  const quiet = () => new Int16Array(CHUNK).fill(20);
  function ear(start: { score?: number; speech?: number } = {}) {
    const scores = { score: -20, speech: 1, ...start };
    const events: ListenerEvent[] = [];
    const name = { score: vi.fn(async (_sound: Int16Array[]) => scores.score) };
    const speech = { reset: vi.fn(), push: vi.fn(async () => scores.speech) };
    const listener = new Listener(
      { name, speech },
      {
        limit: -9,
        emit: (e) => events.push(e),
        onError: (err) => {
          throw err;
        },
      },
    );
    const hear = async (chunk: () => Int16Array, times: number) => {
      for (let i = 0; i < times; i++) {
        listener.push(chunk());
        await listener.settled();
      }
    };
    return { listener, events, hear, name, speech, scores, types: () => events.map((e) => e.type).filter((t) => t !== 'level') };
  }

  it('does no work in a quiet room, and asks once per phrase, with the moments before it', async () => {
    const e = ear();
    await e.hear(quiet, 30);
    expect(e.speech.push).not.toHaveBeenCalled();
    await e.hear(loud, 40);
    expect(e.name.score).toHaveBeenCalledOnce();
    expect(e.name.score.mock.calls[0]![0]).toHaveLength(4 + 16); // 320 ms before, 1.28 s of the phrase
    // A pause, and the next phrase may begin with the name again.
    await e.hear(quiet, 5);
    await e.hear(loud, 5);
    await e.hear(quiet, 5);
    expect(e.name.score).toHaveBeenCalledTimes(2);
    expect(e.events).toEqual([]);
  });

  it('asks about neither a knock nor noise that isn’t speech', async () => {
    const knock = ear({ score: 0 });
    await knock.hear(quiet, 30);
    await knock.hear(loud, 2);
    await knock.hear(quiet, 10);
    const vacuum = ear({ score: 0, speech: 0.1 });
    await vacuum.hear(quiet, 30);
    await vacuum.hear(loud, 30);
    expect([knock.name.score.mock.calls.length, vacuum.name.score.mock.calls.length]).toEqual([0, 0]);
  });

  it('keeps a request said in one breath whole, then waits to be told', async () => {
    const e = ear({ score: -8.9 });
    await e.hear(quiet, 30);
    await e.hear(loud, 25);
    expect(e.events[0]).toEqual({ type: 'wake', score: -8.9 });
    e.scores.speech = 0;
    await e.hear(quiet, 20);
    const heard = e.events.find((x) => x.type === 'heard');
    expect(heard && 'wav' in heard && heard.wav.length).toBeGreaterThan(44 + (4 + 25) * CHUNK * 2);
    // Paused now: nothing more until the server says so.
    e.scores.speech = 1;
    await e.hear(loud, 30);
    expect(e.types()).toEqual(['wake', 'heard']);
    e.listener.wait();
    await e.hear(quiet, 5);
    await e.hear(loud, 20);
    expect(e.types()).toEqual(['wake', 'heard', 'wake']);
  });

  it('gives someone who said only the name time to think', async () => {
    const e = ear({ score: -1 });
    await e.hear(quiet, 30);
    await e.hear(loud, 6);
    e.scores.speech = 0;
    await e.hear(quiet, 40); // 3 s
    expect(e.types()).toEqual(['wake']);
    await e.hear(quiet, 50);
    expect(e.types()).toEqual(['wake', 'nothing']);
  });

  it('drops an answer that comes after it was muted', async () => {
    const e = ear();
    e.name.score.mockImplementation(async () => {
      e.listener.wait();
      return 0;
    });
    await e.hear(quiet, 30);
    await e.hear(loud, 20);
    expect(e.events).toEqual([]);
  });

  it('takes "Jarvis" or "Hey Jarvis", but not any other "Hey"', () => {
    expect(readScore('-0.12 -7.90 |Jarvis')).toBe(-0.12);
    expect(readScore('-12.50 -0.80 |Hey')).toBeCloseTo(-4.8);
    expect(readScore('-13.86 -5.45 |Hey')).toBeLessThan(-9); // "Hey, Charlie is here"
    expect(() => readScore('oops')).toThrow('no score');
  });

  // A stand-in for the native program, speaking its protocol.
  const stand = async (body: string) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'og-spotter-'));
    const file = path.join(dir, 'name-spotter');
    await writeFile(file, `#!${process.execPath}\n${body}`, { mode: 0o755 });
    return { file, clean: () => rm(dir, { recursive: true, force: true }) };
  };

  it('asks the native program, one phrase at a time', async () => {
    const { file, clean } = await stand(`console.log('ready');
let got = Buffer.alloc(0);
process.stdin.on('data', (d) => {
  got = Buffer.concat([got, d]);
  while (got.length >= 4 && got.length >= 4 + 2 * got.readInt32LE(0)) {
    const n = got.readInt32LE(0);
    console.log('-' + n + ' ' + got.readInt16LE(4 + 2 * (n - 1)) + ' |x');
    got = got.subarray(4 + 2 * n);
  }
});`);
    const spotter = await WhisperSpotter.start('model', file);
    expect(await spotter.score([Int16Array.of(1, 2), Int16Array.of(-300)])).toBe(-3);
    const first = spotter.score([Int16Array.of(-300)]);
    await expect(spotter.score([Int16Array.of(-300)])).rejects.toThrow('one thing');
    expect(await first).toBe(-1);
    spotter.stop();
    await expect(spotter.score([Int16Array.of(1)])).rejects.toThrow('was stopped');
    await clean();
  });

  it('says so when the native program dies or is missing', async () => {
    const { file, clean } = await stand('process.exit(1)');
    await expect(WhisperSpotter.start('model', file)).rejects.toThrow('stopped (1)');
    await expect(WhisperSpotter.start('model', null)).rejects.toThrow('no name spotter');
    expect(spotterProgram('/')).toBeNull();
    await clean();
  });

  it('measures loudness and writes a WAV', () => {
    expect(level(quiet())).toBeLessThan(level(loud()));
    const wav = toWav([Int16Array.of(1, -2), Int16Array.of(3)]);
    expect(wav.toString('latin1', 0, 4)).toBe('RIFF');
    expect(wav.length).toBe(50);
    expect([wav.readUInt32LE(24), wav.readInt16LE(46)]).toEqual([16_000, -2]);
  });

  it('finds the webcam’s microphone by name', () => {
    const listing = `**** List of CAPTURE Hardware Devices ****
card 1: Capture [HDMI Grabber], device 0: HDMI [HDMI]
  Subdevices: 1/1
card 3: USB [HDA Webcam USB], device 0: USB Audio [USB Audio]
  Subdevices: 1/1`;
    expect(pickCaptureDevice(listing)).toBe('plughw:CARD=USB,DEV=0');
    expect(pickCaptureDevice('**** List of CAPTURE Hardware Devices ****')).toBeNull();
  });
});

describe('a microphone that is switched off', () => {
  it('is switched on, and nothing else on the card is touched', () => {
    const contents = `Simple mixer control 'Mic',0
  Capabilities: cvolume cswitch
  Capture channels: Front Left - Front Right
  Front Left: Capture 94 [37%] [-58.00dB] [off]
Simple mixer control 'Speaker',0
  Capabilities: pvolume pswitch
  Front Left: Playback 10 [10%] [on]
Simple mixer control 'Auto Gain Control',0
  Capabilities: pswitch pswitch-joined
`;
    expect(captureFixes(contents)).toEqual([['sset', "'Mic',0", '100%', 'cap']]);
    expect(captureFixes('')).toEqual([]);
  });
});

describe('files and settings', () => {
  let dir: string;
  beforeEach(async () => (dir = await mkdtemp(path.join(tmpdir(), 'og-voice-'))));
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('downloads the models once, and refuses a file that isn’t the right one', async () => {
    const sha256 = createHash('sha256').update('model').digest('hex');
    const models = Object.fromEntries(Object.entries(MODELS).map(([k, m]) => [k, { ...m, sha256 }])) as never;
    const good = vi.fn<typeof fetch>(async () => new Response('model'));
    const paths = await ensureModels(dir, good, models);
    expect(good).toHaveBeenCalledTimes(2);
    await writeFile(paths.name, 'damaged');
    await ensureModels(dir, good, models);
    expect(good).toHaveBeenCalledTimes(3);
    await rm(paths.name);
    await expect(ensureModels(dir, async () => new Response('other'), models)).rejects.toThrow('checksum');
    await expect(readFile(paths.name)).rejects.toThrow();
  });

  it('speaks unless told not to, and is quiet at night', () => {
    const env = { LATITUDE: '40.71', LONGITUDE: '-74.01', VOICE: 'on', GROQ_API_KEY: KEY };
    expect(loadConfig(env).voice).toMatchObject({ speak: true, output: null, quiet: { from: 22 * 60, to: 7 * 60 } });
    expect(loadConfig({ ...env, VOICE_SPEAK: 'off', VOICE_QUIET: 'off' }).voice).toMatchObject({ speak: false, quiet: null });
    expect(loadConfig({ ...env, VOICE_QUIET: '13:00 - 15:30' }).voice!.quiet).toEqual({ from: 780, to: 930 });
    for (const bad of ['late', '22:00', '25:00-07:00', '1:00-2:00-3:00'])
      expect(() => loadConfig({ ...env, VOICE_QUIET: bad })).toThrow('VOICE_QUIET');
    expect(() => loadConfig({ ...env, VOICE_OUTPUT: 'x; reboot' })).toThrow('VOICE_OUTPUT');
    const night = { from: 22 * 60, to: 7 * 60 };
    expect([1319, 1320, 0, 419, 420].map((m) => isQuiet(night, m))).toEqual([false, true, true, true, false]);
    expect([779, 780, 929, 930].map((m) => isQuiet({ from: 780, to: 930 }, m))).toEqual([false, true, true, false]);
    expect(isQuiet(null, 0)).toBe(false);
  });

  it('counts requests per day and remembers the microphone being off', async () => {
    const file = path.join(dir, 'state.json');
    let day = '2026-12-29';
    const store = new VoiceStore(file, () => day, 2);
    await store.load();
    expect([store.take(), store.take(), store.take()]).toEqual([true, true, false]);
    day = '2026-12-30';
    expect([store.used(), store.take()]).toEqual([0, true]);
    await store.mute(true);
    const again = new VoiceStore(file, () => day, 2);
    await again.load();
    expect([again.muted, again.used()]).toEqual([true, 1]);
    await writeFile(file, '{broken');
    const damaged = new VoiceStore(file, () => day, 2);
    await damaged.load();
    expect(damaged.muted).toBe(true);
  });

  it('is off by default, and needs a key to be on', () => {
    const env = { LATITUDE: '40.71', LONGITUDE: '-74.01' };
    expect(loadConfig(env).voice).toBeNull();
    expect(() => loadConfig({ ...env, VOICE: 'on' })).toThrow('GROQ_API_KEY');
    expect(loadConfig({ ...env, VOICE: 'on', GROQ_API_KEY: KEY }).voice).toMatchObject({ mic: null, sensitivity: 9, dailyLimit: 90 });
    expect(() => loadConfig({ ...env, VOICE_MIC: 'x; rm -rf' })).toThrow('VOICE_MIC');
  });

  it('only listens to the display on this device', async () => {
    const voice = {
      status: vi.fn(() => ({ phase: 'idle', muted: false, mic: 'ok', speech: 'ok', usedToday: 0, dailyLimit: 90 })),
      yes: vi.fn(async () => {}),
      back: vi.fn(async () => {}),
      say: vi.fn(async () => {}),
      mute: vi.fn(async () => {}),
    };
    const app = Fastify();
    registerVoiceRoutes(app, voice as unknown as VoiceControls);
    const post = (url: string, over: object = {}) => app.inject({ method: 'POST', url, headers: { host: '127.0.0.1:8787' }, ...over });
    expect((await post('/api/voice/yes')).statusCode).toBe(200);
    expect((await post('/api/voice/yes', { remoteAddress: '192.168.1.9' })).statusCode).toBe(403);
    expect((await post('/api/voice/yes', { headers: { host: '127.0.0.1:8787', origin: 'https://evil.example' } })).statusCode).toBe(403);
    expect((await post('/api/voice/yes', { headers: { host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' } })).statusCode).toBe(200);
    expect(voice.yes).toHaveBeenCalledTimes(2);
    expect((await app.inject({ url: '/api/voice', remoteAddress: '192.168.1.9' })).statusCode).toBe(403);
    expect((await post('/api/voice/mute', { payload: { muted: true } })).json()).toMatchObject({ phase: 'idle' });
    expect(voice.mute).toHaveBeenCalledWith(true);
    expect((await post('/api/voice/say', { payload: { text: '' } })).statusCode).toBe(400);
    await app.close();
  });
});
