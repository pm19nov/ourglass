import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FaceStore, FACE_SIZE } from '../server/src/faces.js';
import { KEEP_DAYS, MAX_TICKS, TickLog } from '../server/src/ticks.js';
import { accentFromPixels } from '../shared/accent.js';
import { eventPerson, familyDay, LANE_TODOS } from '../shared/family.js';
import type { Names } from '../shared/people.js';
import type { CalendarEvent, TodoList } from '../shared/types.js';

const names: Names = { you: 'Sam', partner: 'Priya', kids: 'Maya', family: 'Family' };
const NY = 'America/New_York';
const NOW = new Date('2026-12-16T15:00:00Z'); // 10 AM in New York

const ev = (
  id: string,
  title: string,
  person: CalendarEvent['person'],
  startHour: number,
  extra: Partial<CalendarEvent> = {},
): CalendarEvent => ({
  id,
  title,
  person,
  allDay: false,
  start: `2026-12-16T${String(startHour + 5).padStart(2, '0')}:00:00Z`,
  end: `2026-12-16T${String(startHour + 6).padStart(2, '0')}:00:00Z`,
  ...extra,
});

describe('whose event it is', () => {
  it('follows the calendar’s person, and on shared calendars a name in the title', () => {
    expect(eventPerson(ev('a', 'Dentist', 'you', 9), names)).toBe('you');
    expect(eventPerson(ev('b', 'Maya’s 9-month checkup', 'family', 11), names)).toBe('kids');
    expect(eventPerson(ev('c', 'Priya: haircut', 'family', 12), names)).toBe('partner');
    expect(eventPerson(ev('d', 'Farmers market', 'family', 9), names)).toBeNull();
  });
});

describe('the Family screen', () => {
  const lists: TodoList[] = [
    {
      id: 'chores',
      name: 'Chores',
      items: [
        { id: 'c1', title: 'Laundry', for: 'partner' },
        { id: 'c2', title: 'Maya medicine pickup', for: 'you', kids: true },
        { id: 'c3', title: 'Maya laundry', kids: true },
        { id: 'c4', title: 'Recycling' },
      ],
      done: [
        { id: 'd1', title: 'Vacuum', for: 'partner', by: 'partner', at: '2026-12-16T14:00:00Z' },
        { id: 'd2', title: 'Maya bath', kids: true, by: 'you', at: '2026-12-16T15:00:00Z' },
        { id: 'd3', title: 'Maya bottles', kids: true, at: '2026-12-16T15:30:00Z' },
      ],
    },
    {
      id: 'grocery',
      name: 'Grocery',
      items: [
        { id: 'g1', title: 'Milk' },
        { id: 'g2', title: 'Eggs' },
      ],
    },
  ];
  const events = [
    ev('e1', 'Dentist', 'you', 13),
    ev('e2', 'Maya’s checkup', 'family', 11),
    ev('e3', 'Farmers market', 'family', 9),
    { ...ev('m1', 'Pav bhaji', 'family', 19), kind: 'meal' as const },
  ];

  it('gives each grown-up their events and list items, done ones last; the kids only their events', () => {
    const day = familyDay(events, lists, names, NOW, NY);
    expect(day.lanes.map((l) => l.person)).toEqual(['you', 'partner', 'kids']);
    const [sam, priya, maya] = day.lanes;
    expect(sam!.events.map((i) => i.event.title)).toEqual(['Dentist']);
    // A chore about Maya is the job of whoever has it, and of whoever did it once done.
    expect(sam!.todos.map((t) => [t.title, t.done])).toEqual([
      ['Maya medicine pickup', false],
      ['Maya bath', true],
    ]);
    expect(priya!.todos.map((t) => [t.title, t.done])).toEqual([
      ['Laundry', false],
      ['Vacuum', true],
    ]);
    expect(maya!.events.map((i) => i.event.title)).toEqual(['Maya’s checkup']);
    // A baby has no chores: nothing from the lists in the kids' lane.
    expect(maya!.todos).toEqual([]);
  });

  it('puts shared events, dinner and untaken items under Everyone', () => {
    const day = familyDay(events, lists, names, NOW, NY);
    expect(day.everyone.map((i) => i.event.title)).toEqual(['Farmers market']);
    expect(day.meals.map((m) => m.title)).toEqual(['Pav bhaji']);
    expect(day.open).toEqual([
      // Recycling, and Maya laundry that nobody has taken.
      { listId: 'chores', name: 'Chores', count: 2 },
      { listId: 'grocery', name: 'Grocery', count: 2 },
    ]);
  });

  it('keeps the grown-ups’ lanes when empty, and leaves out unnamed kids with nothing today', () => {
    const day = familyDay([], [], { ...names, kids: 'The kids' }, NOW, NY);
    expect(day.lanes.map((l) => [l.person, l.events.length, l.todos.length])).toEqual([
      ['you', 0, 0],
      ['partner', 0, 0],
    ]);
  });

  it('caps a lane’s items with a "+N more"', () => {
    const many: TodoList[] = [
      { id: 'l', name: 'L', items: Array.from({ length: 7 }, (_, i) => ({ id: `i${i}`, title: `Task ${i}`, for: 'you' as const })) },
    ];
    const sam = familyDay([], many, names, NOW, NY).lanes[0]!;
    expect(sam.todos).toHaveLength(LANE_TODOS);
    expect(sam.moreTodos).toBe(7 - LANE_TODOS);
  });
});

describe('the photo’s accent colour', () => {
  const pixels = (rgb: [number, number, number][], n = 64) =>
    Uint8ClampedArray.from(Array.from({ length: n }, (_, i) => [...rgb[i % rgb.length]!, 255]).flat());

  it('takes the hue of the colourful pixels, as a light pastel', () => {
    const hue = (css: string | null) => Number(/hsl\((\d+)/.exec(css ?? '')?.[1]);
    expect(hue(accentFromPixels(pixels([[230, 110, 40]])))).toBeGreaterThan(15); // sunset orange
    expect(hue(accentFromPixels(pixels([[230, 110, 40]])))).toBeLessThan(35);
    expect(hue(accentFromPixels(pixels([[30, 90, 200]])))).toBeGreaterThan(205); // sea blue
    expect(accentFromPixels(pixels([[30, 90, 200]]))).toMatch(/75% 80%\)$/);
    // Grey pixels don't pull the hue: a sunset with grey clouds is still orange.
    expect(
      hue(
        accentFromPixels(
          pixels([
            [230, 110, 40],
            [120, 120, 120],
          ]),
        ),
      ),
    ).toBeLessThan(35);
  });

  it('keeps the neutral accent for grey or black photos', () => {
    expect(accentFromPixels(pixels([[128, 128, 130]]))).toBeNull();
    expect(accentFromPixels(pixels([[5, 5, 5]]))).toBeNull();
    expect(accentFromPixels(new Uint8ClampedArray())).toBeNull();
  });
});

describe('the tick log', () => {
  let dir: string;
  beforeEach(async () => (dir = await mkdtemp(path.join(tmpdir(), 'ourglass-ticks-'))));
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('remembers who ticked what off, across restarts, and forgets on Undo', async () => {
    const file = path.join(dir, 'ticks.json');
    const log = new TickLog(file);
    await log.record('a', 'partner');
    await log.record('b', 'you');
    await log.forget('b');
    const again = new TickLog(file);
    await again.load();
    expect([...again.map()]).toEqual([['a', 'partner']]);
  });

  it('keeps at most a fortnight and a few hundred entries', async () => {
    let now = 0;
    const log = new TickLog(path.join(dir, 'ticks.json'), () => now);
    await log.record('old', 'you');
    now = (KEEP_DAYS + 1) * 86_400_000;
    for (let i = 0; i < MAX_TICKS + 5; i++) await log.record(`t${i}`, 'kids');
    const map = log.map();
    expect(map.has('old')).toBe(false);
    expect(map.size).toBe(MAX_TICKS);
    expect(map.has(`t${MAX_TICKS + 4}`)).toBe(true);
  });

  it('starts empty from a damaged file', async () => {
    const file = path.join(dir, 'ticks.json');
    await writeFile(file, '{not json');
    const log = new TickLog(file);
    await log.load();
    expect(log.map().size).toBe(0);
  });
});

describe('faces', () => {
  let dir: string;
  beforeEach(async () => (dir = await mkdtemp(path.join(tmpdir(), 'ourglass-faces-'))));
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const photo = () =>
    sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 200, g: 150, b: 120 } } })
      .withMetadata({ exif: { IFD0: { Artist: 'someone' } } })
      .jpeg()
      .toBuffer();

  it('crops a square, strips metadata, and gives a versioned URL', async () => {
    const faces = new FaceStore(dir);
    await faces.load();
    expect(faces.url('partner')).toBeUndefined();
    await faces.set('partner', await photo());
    expect(faces.url('partner')).toMatch(/^\/faces\/partner\.jpg\?v=\d+$/);
    const meta = await sharp(await readFile(path.join(dir, 'partner.jpg'))).metadata();
    expect([meta.width, meta.height]).toEqual([FACE_SIZE, FACE_SIZE]);
    expect(meta.exif).toBeUndefined();
    // Found again after a restart; removed for good.
    const again = new FaceStore(dir);
    await again.load();
    expect(again.url('partner')).toBeDefined();
    await again.remove('partner');
    expect(again.url('partner')).toBeUndefined();
  });

  it('refuses what isn’t a photo, and the household as a whole', async () => {
    const faces = new FaceStore(dir);
    await faces.load();
    await expect(faces.set('you', Buffer.from('not an image at all, just some text'))).rejects.toThrow();
    await expect(faces.set('family', await photo())).rejects.toThrow();
    expect(faces.url('you')).toBeUndefined();
  });
});
