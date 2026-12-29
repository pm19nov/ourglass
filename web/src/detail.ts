/**
 * The full-screen cards that open from a selected pane (OK on the TV remote): weather, an event, a day, a list,
 * the device. Each fills one large glass pane; ◀ ▶ step to the neighbouring item and ▲ ▼ scroll (glass.ts).
 * Read-only: nothing here changes a calendar or a list (that happens on a phone).
 */
import { type AgendaItem, daysWithEvents, mealsOn, rangeLabel } from '../../shared/agenda.js';
import { daysBetween, formatIn } from '../../shared/brief.js';
import { eventEmoji } from '../../shared/emoji.js';
import { formatClock, formatTemp, formatTime } from '../../shared/format.js';
import { itemEmoji, listEmoji } from '../../shared/lists.js';
import { type FocusKey } from '../../shared/select.js';
import { formatDeviceTemp, systemLevels } from '../../shared/system.js';
import { zonedToInstant } from '../../shared/time.js';
import type { Person, SystemStats, TemperatureUnit } from '../../shared/types.js';
import type { VoiceStatus } from '../../shared/voice.js';
import { compareZones } from '../../shared/worldClock.js';
import { h } from './dom.js';
import { face } from './faces.js';
import { describeWeather, locationArrow, weatherIcon } from './icons.js';
import { shortTime, toneClass } from './fader.js';
import type { Ctx } from './main.js';

export interface DetailExtras {
  stats: SystemStats | null;
  unit: TemperatureUnit;
  /** What OK on the device card opens: the setup page, phone pairing (PHONE_APP=on), or nothing (the live demo). */
  settings: 'setup' | 'phone' | null;
  /** Jarvis (VOICE=on); null = not set up. */
  voice: VoiceStatus | null;
}

/** The card for a selected thing, or null when it's gone (an event that was removed): the card then closes. */
export function renderDetail(ctx: Ctx, key: FocusKey, extras: DetailExtras): Node[] | null {
  switch (key.kind) {
    case 'weather':
      return weatherCard(ctx);
    case 'event':
      return eventCard(ctx, key.id, key.day);
    case 'day':
      return dayCard(ctx, key.day);
    case 'list':
      return listCard(ctx, key.id);
    case 'system':
      return systemCard(extras);
    case 'pages':
    case 'month':
      return null; // controls, never opened
  }
}

/** A day's calendar events, meal-plan entries left out (they show as Dinner etc. instead). */
const eventsOf = (ctx: Ctx, day: string): AgendaItem[] => daysWithEvents(ctx.events, [day], ctx.tz, ctx.now)[0]?.items ?? [];

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Today", "Tomorrow", or "Saturday, December 12". */
function dayName(key: string, todayKey: string, style: 'long' | 'short' = 'long'): string {
  const diff = daysBetween(todayKey, key);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  const date = new Date(`${key}T12:00:00Z`);
  if (style === 'short') return WEEKDAYS[date.getUTCDay()]!;
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(date);
}

/** A local wall time from Open-Meteo ("2026-12-05T16:51") in the household's clock format. */
function wallTime(ctx: Ctx, wall: string, withMinutes = true): string {
  const [date, hm] = wall.split('T') as [string, string];
  const [hour, minute] = hm.split(':').map(Number) as [number, number];
  const { time, period } = formatClock(zonedToInstant(date, hour, minute, ctx.tz), ctx.tz);
  // "9 PM" reads well on a 12-hour clock; a 24-hour one keeps "21:00".
  const t = withMinutes || !period ? time : time.replace(/:00$/, '');
  return period ? `${t} ${period}` : t;
}

const rain = (chance: number | null) => (chance !== null && chance >= 20 ? h('span', { class: 'd-rain' }, `💧${chance}%`) : null);

function weatherCard(ctx: Ctx): Node[] {
  return [...weatherNodes(ctx), worldClocks(ctx)].filter((n): n is Node => n !== null);
}

/** WORLD_CLOCKS: the time where family lives, with "Tomorrow" when their date is ahead and how far ahead. */
function worldClocks(ctx: Ctx): HTMLElement | null {
  const clocks = ctx.config.worldClocks ?? [];
  if (!clocks.length) return null;
  return h(
    'div',
    { class: 'd-clocks' },
    ...clocks.map((c) => {
      const { time, period } = formatClock(ctx.now, c.timeZone);
      const { day, offset } = compareZones(ctx.now, ctx.tz, c.timeZone);
      return h(
        'div',
        { class: 'd-clock' },
        h('span', { class: 'd-k' }, c.label),
        h('span', { class: 'd-clock-time' }, time, period ? h('span', { class: 'd-clock-ampm' }, period) : null),
        h('span', { class: 'd-clock-note' }, day ? `${day} · ${offset}` : offset),
      );
    }),
  );
}

function weatherNodes(ctx: Ctx): (Node | null)[] {
  const w = ctx.weather;
  if (!w)
    return [
      h('div', { class: 'd-title' }, 'Weather'),
      h('div', { class: 'd-empty' }, 'No forecast yet. It will appear once the display is online.'),
    ];
  const today = w.daily[0];
  const look = describeWeather(w.current.code, w.current.isDay);
  return [
    h(
      'div',
      { class: 'd-wx-now' },
      weatherIcon(w.current.code, w.current.isDay, 132),
      h('div', { class: 'd-wx-temp' }, formatTemp(w.current.temp), h('span', { class: 'd-wx-unit' }, w.unit)),
      h(
        'div',
        { class: 'd-wx-text' },
        h('div', { class: 'd-wx-label' }, look.label),
        ctx.config.locationName ? h('div', { class: 'd-wx-place' }, locationArrow(), ctx.config.locationName) : null,
        today ? h('div', { class: 'd-wx-range' }, `High ${formatTemp(today.high)}  ·  Low ${formatTemp(today.low)}`) : null,
      ),
      today
        ? h(
            'div',
            { class: 'd-wx-sun' },
            h('div', null, h('span', { class: 'd-k' }, 'Sunrise'), wallTime(ctx, today.sunrise)),
            h('div', null, h('span', { class: 'd-k' }, 'Sunset'), wallTime(ctx, today.sunset)),
          )
        : null,
    ),
    w.hourly.length
      ? h(
          'div',
          { class: 'd-strip d-hours' },
          ...w.hourly.map((hr, i) =>
            h(
              'div',
              { class: 'd-cell' },
              h('span', { class: 'd-cell-k' }, i === 0 ? 'Now' : wallTime(ctx, hr.time, false)),
              weatherIcon(hr.code, isDaytime(hr.time, w.daily), 44),
              h('span', { class: 'd-cell-v' }, `${formatTemp(hr.temp)}`),
              rain(hr.precipChance),
            ),
          ),
        )
      : null,
    h(
      'div',
      { class: 'd-strip d-days' },
      ...w.daily.map((d) =>
        h(
          'div',
          { class: 'd-cell' },
          h('span', { class: 'd-cell-k' }, dayName(d.date, ctx.agenda.todayKey, 'short')),
          weatherIcon(d.code, true, 44),
          h('span', { class: 'd-cell-v' }, `${formatTemp(d.high)}`, h('span', { class: 'd-lo' }, `${formatTemp(d.low)}`)),
          rain(d.precipChance),
        ),
      ),
    ),
  ];
}

/** Between that day's sunrise and sunset (wall times compare as strings). */
function isDaytime(time: string, days: { date: string; sunrise: string; sunset: string }[]): boolean {
  const d = days.find((x) => x.date === time.slice(0, 10));
  return d ? time >= d.sunrise && time < d.sunset : true;
}

function bigBadge(item: AgendaItem): HTMLElement {
  const e = eventEmoji(item.event.title);
  return h('span', { class: `d-badge ${toneClass(item)}` }, e ?? h('span', { class: 'g-dot' }));
}

/** "in 49 min", "in 3 days", "Finished": how far away it is. Null for an all-day event today. */
function relative(ctx: Ctx, item: AgendaItem, day: string): string | null {
  if (item.ended) return 'Finished';
  const diff = daysBetween(ctx.agenda.todayKey, day);
  if (diff > 1) return `in ${diff} days`;
  if (item.event.allDay) return null;
  const minutes = Math.round((new Date(item.event.start).getTime() - ctx.now.getTime()) / 60_000);
  if (minutes < 0) return 'Now';
  return minutes < 24 * 60 ? formatIn(minutes) : null;
}

function eventCard(ctx: Ctx, id: string, day: string): Node[] | null {
  const item = eventsOf(ctx, day).find((i) => i.event.id === id);
  if (!item) return null;
  const rel = relative(ctx, item, day);
  const who = ctx.config.people[item.event.person]?.name;
  return [
    h(
      'div',
      { class: 'd-event-head' },
      bigBadge(item),
      h(
        'div',
        { class: 'd-event-text' },
        h('div', { class: 'd-title' }, item.event.title),
        h(
          'div',
          { class: 'd-when' },
          `${dayName(day, ctx.agenda.todayKey)}  ·  ${shortTime(rangeLabel(item, day, ctx.tz))}`,
          rel ? h('span', { class: `d-pill${rel.startsWith('in ') && !rel.includes('day') ? ' soon' : ''}` }, rel) : null,
        ),
      ),
    ),
    item.event.location ? h('div', { class: 'd-line' }, `📍 ${item.event.location}`) : null,
    item.event.notes ? h('div', { class: 'd-notes' }, item.event.notes) : null,
    who ? h('div', { class: `d-who ${toneClass(item)}` }, h('span', { class: 'g-dot' }), who) : null,
  ].filter((n) => n !== null) as Node[];
}

function dayCard(ctx: Ctx, day: string): Node[] {
  const items = eventsOf(ctx, day);
  const meals = mealsOn(ctx.events, day, ctx.tz, ctx.now);
  const wx = ctx.weather?.daily.find((d) => d.date === day);
  const longDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(
    new Date(`${day}T12:00:00Z`),
  );
  const near = Math.abs(daysBetween(ctx.agenda.todayKey, day)) <= 1;
  return [
    h(
      'div',
      { class: 'd-day-head' },
      h(
        'div',
        null,
        h('div', { class: 'd-title' }, near ? dayName(day, ctx.agenda.todayKey) : longDate),
        near ? h('div', { class: 'd-sub' }, longDate) : null,
      ),
      wx
        ? h(
            'div',
            { class: 'd-day-wx' },
            weatherIcon(wx.code, true, 56),
            `${formatTemp(wx.high)}`,
            h('span', { class: 'd-lo' }, `${formatTemp(wx.low)}`),
            rain(wx.precipChance),
          )
        : null,
    ),
    ...(items.length || meals.length
      ? [
          ...items.map((i) =>
            h(
              'div',
              { class: `d-row ${toneClass(i)}${i.ended ? ' ended' : ''}` },
              bigBadge(i),
              h(
                'div',
                { class: 'd-row-main' },
                h('div', { class: 'd-row-title' }, i.event.title),
                i.event.location ? h('div', { class: 'd-row-sub' }, `📍 ${i.event.location}`) : null,
              ),
              h('span', { class: 'd-row-when' }, shortTime(rangeLabel(i, day, ctx.tz))),
            ),
          ),
          ...meals.map((m) =>
            h(
              'div',
              { class: 'd-row tone-family' },
              h('span', { class: 'd-badge tone-family' }, '🍽️'),
              h('div', { class: 'd-row-main' }, h('div', { class: 'd-row-title' }, m.title)),
              h('span', { class: 'd-row-when' }, m.label),
            ),
          ),
        ]
      : [h('div', { class: 'd-empty' }, 'Nothing planned ✨')]),
  ];
}

function listCard(ctx: Ctx, id: string): Node[] | null {
  const list = ctx.lists.find((l) => l.id === id);
  if (!list) return null;
  const done = list.done ?? [];
  const week = list.doneThisWeek ?? 0;
  const people = ctx.config.people;
  const head = h(
    'div',
    { class: 'd-list-head' },
    h('span', { class: 'd-list-emoji' }, listEmoji(list.name)),
    h('span', { class: 'd-title' }, list.name),
    list.items.length ? h('span', { class: 'd-count' }, `${list.items.length} left`) : null,
  );
  const foot = h(
    'div',
    { class: 'd-foot' },
    week ? h('span', { class: 'd-together' }, `✨ ${week} done together this week`) : 'Tick things off on your phone.',
  );

  /** "added by Priya · 2h ago" / "done by Sam · 9:12 AM": small, for up close. */
  const meta = (text: string, who: Person | undefined, when: string | undefined, isDone: boolean): HTMLElement | null => {
    const name = who ? people[who].name : '';
    const time = when ? (isDone ? formatTime(new Date(when), ctx.tz) : ago(when, ctx.now)) : '';
    const parts = [name ? `${text} ${name}` : '', time].filter(Boolean);
    return parts.length ? h('span', { class: 'd-item-meta' }, parts.join(' · ')) : null;
  };
  const row = (title: string, opts: { done: boolean; kids?: boolean; inKidsColumn: boolean; meta: HTMLElement | null }) => {
    const e = itemEmoji(title);
    return h(
      'div',
      { class: `d-item${opts.done ? ' done' : ''}` },
      opts.done
        ? h('span', { class: 'd-item-emoji d-check' }, '✓')
        : e
          ? h('span', { class: 'd-item-emoji' }, e)
          : h('span', { class: 'g-item-dot' }),
      h('span', { class: 'd-item-text' }, h('span', null, title), opts.meta),
      opts.kids && !opts.inKidsColumn ? face(people, 'kids', 'xs') : null,
    );
  };

  const owned = [...list.items, ...done].some((i) => i.for || i.kids);
  if (!owned) {
    return [
      head,
      list.items.length || done.length
        ? h(
            'div',
            { class: 'd-items' },
            ...list.items.map((i) => row(i.title, { done: false, inKidsColumn: false, meta: meta('added by', i.by, i.addedAt, false) })),
            ...done.map((d) => row(d.title, { done: true, inKidsColumn: false, meta: meta('done by', d.by, d.at, true) })),
          )
        : h('div', { class: 'd-empty' }, 'All done ✨'),
      foot,
    ];
  }

  // A column per person who has something here, then "Anyone" for the rest.
  const column = (i: { for?: Person; kids?: boolean }): Person | 'anyone' => i.for ?? (i.kids ? 'kids' : 'anyone');
  const order: (Person | 'anyone')[] = ['you', 'partner', 'kids', 'anyone'];
  const columns = order
    .map((c) => ({
      c,
      open: list.items.filter((i) => column(i) === c),
      done: done.filter((d) => column(d) === c),
    }))
    .filter((col) => col.open.length || col.done.length);
  return [
    head,
    h(
      'div',
      { class: 'd-people' },
      ...columns.map(({ c, open, done: finished }) =>
        h(
          'div',
          { class: 'd-person' },
          h(
            'div',
            { class: 'd-person-head' },
            c === 'anyone' ? h('span', { class: 'g-face face-md tone-family' }, '🏡') : face(people, c, 'md'),
            h('span', null, c === 'anyone' ? 'Anyone' : people[c].name),
          ),
          ...open.map((i) =>
            row(i.title, { done: false, kids: i.kids, inKidsColumn: c === 'kids', meta: meta('added by', i.by, i.addedAt, false) }),
          ),
          ...finished.map((d) =>
            row(d.title, { done: true, kids: d.kids, inKidsColumn: c === 'kids', meta: meta('done by', d.by, d.at, true) }),
          ),
        ),
      ),
    ),
    foot,
  ];
}

/** "just now", "5 min ago", "2h ago", "yesterday", "Monday": when something was added, roughly. */
export function ago(iso: string, now: Date): string {
  const minutes = Math.round((now.getTime() - Date.parse(iso)) / 60_000);
  if (Number.isNaN(minutes)) return '';
  if (minutes < 2) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)}h ago`;
  if (minutes < 48 * 60) return 'yesterday';
  if (minutes < 7 * 24 * 60) return new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(new Date(iso));
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(new Date(iso));
}

function duration(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const hr = Math.floor((seconds % 86_400) / 3_600);
  const m = Math.floor((seconds % 3_600) / 60);
  return d ? `${d} d ${hr} h` : hr ? `${hr} h ${m} min` : `${m} min`;
}

/** Jarvis's microphone in a word or two; a fault in full, since that is what someone opens this card for. */
function micText(voice: VoiceStatus): string {
  if (voice.muted) return 'Off';
  return voice.mic === 'ok' ? 'Listening for “Jarvis”' : voice.mic === 'starting' ? 'Starting…' : voice.mic;
}

function systemCard({ stats: st, settings, voice }: DetailExtras): Node[] {
  const levels = st ? systemLevels(st) : null;
  const stat = (k: string, v: string, level = 'ok') =>
    h('div', { class: `d-stat lvl-${level}` }, h('span', { class: 'd-k' }, k), h('span', { class: 'd-stat-v' }, v));
  return [
    h('div', { class: 'd-title' }, 'This display'),
    st && levels
      ? h(
          'div',
          { class: 'd-stats' },
          st.cpuPercent !== null ? stat('Processor', `${st.cpuPercent}%`, levels.cpu) : null,
          st.memoryPercent !== null
            ? stat(
                'Memory',
                st.memoryUsedMb !== null && st.memoryTotalMb !== null
                  ? `${(st.memoryUsedMb / 1024).toFixed(1)} of ${(st.memoryTotalMb / 1024).toFixed(1)} GB`
                  : `${st.memoryPercent}%`,
                levels.memory,
              )
            : null,
          st.temperatureC !== null ? stat('Chip', formatDeviceTemp(st.temperatureC), levels.temperature) : null,
          st.power ? stat('Power', st.power.underVoltage ? 'Low' : st.power.throttled ? 'Throttled' : 'Good', levels.power) : null,
          stat('Running for', duration(st.uptimeSeconds)),
        )
      : null,
    voice ? h('div', { class: 'd-stats' }, stat('Microphone', micText(voice), voice.muted || voice.mic === 'ok' ? 'ok' : 'warn')) : null,
    settings
      ? h(
          'div',
          { class: 'd-action' },
          h('span', { class: 'd-action-btn' }, settings === 'phone' ? '📱  Pair a phone' : '⚙  Change settings'),
          h('span', { class: 'd-action-hint' }, 'Press OK'),
        )
      : null,
  ].filter((n) => n !== null) as Node[];
}
