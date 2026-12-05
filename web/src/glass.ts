/**
 * The display ("Glass"): the photo fills the screen and panes of dark glass float on it. No sentences, no captions.
 *
 * Four scenes, rotating on the household's VIEW_ROTATION schedule (← → on the remote steps through them,
 * Esc returns to the schedule, ?view= pins one):
 *   today   — time + place, up next (or a countdown), the week as dots, the household lists (Todoist)
 *   week    — the next seven days on one large pane
 *   month   — the month grid on one large pane
 *   ambient — just the photo and a small clock
 *
 * Photos are never cut badly: near-widescreen photos fill the screen; portrait and 4:3 ones show whole over
 * their own blur. The glass is faked for the Pi (no backdrop-filter): each pane shows the matching region of
 * the photo's pre-blurred copy plus a light rim.
 */
import { type AgendaItem, daysWithEvents, keepUpcoming, mealsOn, rangeLabel } from '../../shared/agenda.js';
import { eventEmoji, isCelebration, shortTitle } from '../../shared/emoji.js';
import { formatIn, isFestival, weekGlance } from '../../shared/brief.js';
import { MONTHS_AHEAD, monthGrid, rollingDays, shiftMonth, weekdayOrder } from '../../shared/calendarGrid.js';
import { formatClock, formatTemp } from '../../shared/format.js';
import { shownLists } from '../../shared/lists.js';
import { addDays } from '../../shared/time.js';
import { formatDeviceTemp, type Level, systemLevels } from '../../shared/system.js';
import type { Photo, SystemStats, SystemStatsMode, TemperatureUnit, ViewName } from '../../shared/types.js';
import { currentView, MANUAL_HOLD_MS, type ManualChoice, monthOffsetOf, stepMonth, stepView, VIEW_ORDER } from '../../shared/views.js';
import { h } from './dom.js';
import { describeWeather, locationArrow, weatherIcon } from './icons.js';
import { type Backdrop, backdropFor, Fader, shortTime, toneClass } from './fader.js';
import type { Ctx } from './main.js';

const LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SCENE_FADE_MS = 700;

/** The photo currently behind the glass, so panes created later can pick it up. */
let backdrop: Backdrop | null = null;
const allPanes = new Set<Pane>();

/** A pane of glass: rim, tint, and two crossfading sheets of the blurred photo aligned with the screen. */
class Pane {
  readonly element: HTMLDivElement;
  readonly content: HTMLDivElement;
  private readonly sheets: [HTMLDivElement, HTMLDivElement];
  private active = 0;

  constructor(cls: string) {
    this.sheets = [h('div', { class: 'g-sheet' }), h('div', { class: 'g-sheet' })];
    this.content = h('div', { class: 'g-content' });
    this.element = h(
      'div',
      { class: `g-pane ${cls}` },
      h('div', { class: 'g-glass' }, ...this.sheets, h('div', { class: 'g-tint' })),
      this.content,
    );
    allPanes.add(this);
    if (backdrop) this.backdrop(backdrop);
  }

  private geometry: [Backdrop | null, Backdrop | null] = [null, null];

  /**
   * Show the photo's blurred copy behind the pane. Each sheet is only as big as the pane, with the image placed
   * where it lies on screen; so the glass costs a pane-sized layer, not a full-screen one (GPU memory on the Pi).
   */
  backdrop(b: Backdrop): void {
    const i = 1 - this.active;
    const next = this.sheets[i]!;
    this.geometry[i] = b;
    next.style.backgroundImage = `url("${b.url}")`;
    next.style.backgroundSize = `${b.width}px ${b.height}px`;
    next.classList.add('on');
    this.sheets[this.active]!.classList.remove('on');
    this.active = i;
    this.align();
  }

  /** Line the image up with the screen (the pane's scene layer is full-screen, so offsets are screen coordinates). */
  align(): void {
    const x = this.element.offsetLeft;
    const y = this.element.offsetTop;
    this.sheets.forEach((sheet, i) => {
      const b = this.geometry[i];
      if (b) sheet.style.backgroundPosition = `${b.left - x}px ${b.top - y}px`;
    });
  }

  show(visible: boolean): void {
    this.element.classList.toggle('hidden', !visible);
  }
}

interface Scene {
  element: HTMLDivElement;
  panes: Pane[];
  render(ctx: Ctx): void;
  clear(): void;
}

function scene(panes: Pane[], render: (ctx: Ctx) => void): Scene {
  return {
    element: h('div', { class: 'g-scene' }, ...panes.map((p) => p.element)),
    panes,
    render,
    clear: () => panes.forEach((p) => p.content.replaceChildren()),
  };
}

export interface Display {
  element: HTMLElement;
  update(ctx: Ctx): void;
  /** The scene on screen (for the heartbeat). */
  current(): ViewName | null;
  /** New device stats for the stats pill (updated in place; no re-render). */
  system(stats: SystemStats, mode: SystemStatsMode, unit: TemperatureUnit): void;
}

export function createDisplay(): Display {
  const fader = new Fader();

  const clock = new Pane('g-clock');
  const next = new Pane('g-next');
  const dots = new Pane('g-week');
  const lists = new Pane('g-lists');
  const weekMini = new Pane('g-mini g-mini-top');
  const week = new Pane('g-big g-weekview');
  const monthMini = new Pane('g-mini g-mini-top');
  const month = new Pane('g-big g-monthview');
  const ambientMini = new Pane('g-mini g-mini-bottom');
  // Device stats: outside the scenes, so it stays put through scene changes; CSS moves it to a free corner.
  const stats = new Pane('g-sys');
  stats.show(false);

  const scenes: Record<ViewName, Scene> = {
    today: scene([clock, next, dots, lists], (ctx) => {
      clock.content.replaceChildren(...renderClock(ctx));
      const nextNodes = ctx.phase === 'night' ? [] : renderNext(ctx);
      next.content.replaceChildren(...nextNodes);
      next.show(nextNodes.length > 0);
      dots.content.replaceChildren(...renderDots(ctx));
      dots.show(ctx.phase !== 'night');
      const listNodes = ctx.phase === 'night' ? [] : renderLists(ctx);
      lists.content.replaceChildren(...listNodes);
      lists.show(listNodes.length > 0);
    }),
    week: scene([weekMini, week], (ctx) => {
      weekMini.content.replaceChildren(...renderMini(ctx));
      week.content.replaceChildren(...renderWeek(ctx));
    }),
    month: scene([monthMini, month], (ctx) => {
      monthMini.content.replaceChildren(...renderMini(ctx));
      month.content.replaceChildren(...renderMonth(ctx, monthOffsetOf(manual, ctx.now.getTime())));
    }),
    ambient: scene([ambientMini], (ctx) => ambientMini.content.replaceChildren(...renderMini(ctx))),
  };

  // Warm sparkles drifting up on festival days and birthdays (transform/opacity only; 18 small dots).
  const sparkles = h(
    'div',
    { class: 'd-sparkles' },
    ...Array.from({ length: 16 }, (_, i) =>
      h('span', { style: `--x:${(i * 53) % 100}%; --d:${(i * 5) % 16}s; --t:${14 + (i % 5) * 3}s; --s:${0.6 + (i % 4) * 0.25}` }),
    ),
  );
  const element = h(
    'div',
    { class: 'd-root' },
    fader.element,
    h('div', { class: 'd-vignette' }),
    h('div', { class: 'd-dim' }),
    sparkles,
    ...VIEW_ORDER.map((v) => scenes[v].element),
    stats.element,
  );

  fader.onChange = (photo: Photo) => {
    backdrop = backdropFor(photo);
    for (const p of allPanes) p.backdrop(backdrop);
  };

  const pinned = new URLSearchParams(location.search).get('view') as ViewName | null;
  let manual: ManualChoice | null = pinned && VIEW_ORDER.includes(pinned) ? { view: pinned, until: Number.POSITIVE_INFINITY } : null;
  let shown: ViewName | null = null;
  let last: Ctx | null = null;
  const clearTimers = new Map<ViewName, ReturnType<typeof setTimeout>>();

  function update(ctx: Ctx): void {
    last = ctx;
    fader.setPhotos(ctx.photos, ctx.config.photoIntervalSeconds);
    const celebrate = ctx.phase !== 'night' && ctx.agenda.today.some((i) => isCelebration(i.event.title));
    element.classList.toggle('celebrate', celebrate);
    // At night, only the quiet home scene.
    const view = ctx.phase === 'night' && !manual ? 'today' : currentView(ctx.now, ctx.tz, ctx.config.views, manual);

    if (view !== shown) {
      // Festival sparkles: one ~40 s burst each time Home appears, then still (nothing animating nonstop).
      sparkles.classList.remove('burst');
      if (view === 'today' && celebrate) {
        void sparkles.offsetWidth; // restart the animation
        sparkles.classList.add('burst');
      }
      const old = shown;
      shown = view;
      for (const v of VIEW_ORDER) element.classList.toggle(`view-${v}`, v === view);
      clearTimeout(clearTimers.get(view));
      scenes[view].element.classList.add('active');
      if (old) {
        scenes[old].element.classList.remove('active');
        // Empty the scene once it has faded out: less for the Pi to keep laid out.
        clearTimers.set(
          old,
          setTimeout(() => scenes[old].clear(), SCENE_FADE_MS),
        );
      }
    }
    scenes[view].render(ctx);
    refreshStats();
    requestAnimationFrame(() => [...scenes[view].panes, stats].forEach((p) => p.align()));
  }

  let lastStats: { stats: SystemStats; mode: SystemStatsMode; unit: TemperatureUnit } | null = null;

  /** Shown always ('on'; at night only when something is wrong), or only when something is wrong ('alerts'). */
  function refreshStats(): void {
    if (!lastStats || !last) return stats.show(false);
    const { stats: st, mode, unit } = lastStats;
    const levels = systemLevels(st);
    const alerting = levels.overall !== 'ok';
    const visible = mode === 'on' ? alerting || last.phase !== 'night' : mode === 'alerts' && alerting;
    stats.show(visible);
    stats.element.classList.toggle('alerting', alerting);
    if (visible) stats.content.replaceChildren(...renderStats(st, levels, unit));
  }

  function system(st: SystemStats, mode: SystemStatsMode, unit: TemperatureUnit): void {
    lastStats = { stats: st, mode, unit };
    refreshStats();
  }

  // ◀ ▶ (the TV remote sends the same keys) step through the scenes; ▲ ▼ page the month screen through the coming
  // months; Esc returns to the schedule.
  window.addEventListener('keydown', (e) => {
    if (!last) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      manual = { view: stepView(shown ?? 'today', e.key === 'ArrowRight' ? 1 : -1), until: last.now.getTime() + MANUAL_HOLD_MS };
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      manual = stepMonth(shown ?? 'today', manual, e.key === 'ArrowDown' ? 1 : -1, last.now.getTime());
    } else if (e.key === 'Escape') {
      manual = null;
    } else {
      return;
    }
    update({ ...last, now: new Date(last.now.getTime()) });
  });

  return { element, update, current: () => shown, system };
}

// ---------- today ----------

function placeLine(ctx: Ctx, iconSize: number): HTMLElement {
  const w = ctx.weather;
  return h(
    'div',
    { class: 'g-place' },
    ctx.config.locationName ? h('span', { class: 'g-loc' }, locationArrow(), ctx.config.locationName) : null,
    // The unit is said once, on the temperature now; the week's highs and lows stay plain degrees.
    w
      ? h(
          'span',
          { class: 'g-wx' },
          liveIcon(w.current.code, w.current.isDay, iconSize),
          h('span', null, formatTemp(w.current.temp), h('span', { class: 'g-unit' }, w.unit)),
        )
      : null,
    ctx.offline ? h('span', { class: 'g-offline' }, 'Offline') : null,
  );
}

function renderClock(ctx: Ctx): Node[] {
  const { time, period } = formatClock(ctx.now, ctx.tz);
  const date = new Intl.DateTimeFormat('en-US', { timeZone: ctx.tz, weekday: 'long', month: 'short', day: 'numeric' }).format(ctx.now);
  return [
    h('div', { class: 'g-hello' }, greeting(ctx)),
    h('div', { class: 'g-time' }, time, h('span', { class: 'g-period' }, period)),
    h('div', { class: 'g-meta' }, date),
    placeLine(ctx, 34),
  ];
}

/**
 * Up to three things still to come today (tomorrow, once today is done in the evening), plus the planned meal
 * from the meal-plan calendar; with nothing at all, one countdown.
 */
function renderNext(ctx: Ctx): Node[] {
  const left = ctx.agenda.today.filter((i) => !i.ended);
  const timedLeft = left.filter((i) => !i.event.allDay);
  const useTomorrow = ctx.phase === 'evening' && timedLeft.length === 0 && ctx.agenda.tomorrow.length > 0;
  const dayKey = useTomorrow ? addDays(ctx.agenda.todayKey, 1) : ctx.agenda.todayKey;
  const meal = mealsOn(ctx.events, dayKey, ctx.tz, ctx.now).find((m) => !m.ended);
  const items = (useTomorrow ? ctx.agenda.tomorrow : left).slice(0, meal ? 2 : 3);

  if (items.length || meal) {
    // One row gets the details (end time, place, notes): the event coming up, else the first timed one.
    const isSoon = (i: AgendaItem) => !useTomorrow && ctx.next?.item.event.id === i.event.id;
    const lead = items.find(isSoon) ?? items.find((i) => !i.event.allDay) ?? items[0];
    return [
      h('div', { class: 'g-label' }, useTomorrow ? 'Tomorrow' : ctx.phase === 'evening' ? 'Tonight' : 'Today'),
      ...items.map((i) => {
        const soon = isSoon(i);
        const detail = i === lead ? details(i, dayKey, ctx, soon) : [];
        return h(
          'div',
          { class: `g-row ${toneClass(i)}${soon ? ' soon' : ''}${detail.length ? ' lead' : ''}` },
          badge(i),
          h('div', { class: 'g-row-main' }, h('div', { class: 'g-title' }, i.event.title), ...detail),
          h('span', { class: 'g-when' }, soon ? formatIn(ctx.next!.minutes) : shortTime(i.timeLabel)),
        );
      }),
      meal
        ? h(
            'div',
            { class: 'g-row tone-family meal' },
            h('span', { class: 'g-badge' }, '🍽️'),
            h('span', { class: 'g-title' }, meal.title),
            h('span', { class: 'g-when' }, meal.label),
          )
        : null,
    ].filter((n) => n !== null) as Node[];
  }
  const c = ctx.countdowns[0];
  if (!c) return [];
  return [
    h(
      'div',
      { class: `g-count${c.festival ? ' festival' : ''}` },
      h('span', { class: 'g-count-emoji' }, eventEmoji(c.title) ?? '✨'),
      h('span', { class: 'g-count-n' }, String(c.days)),
      h(
        'span',
        { class: 'g-count-text' },
        h('span', { class: 'g-count-unit' }, c.days === 1 ? 'day to' : 'days to'),
        h('span', { class: 'g-count-title' }, c.title),
      ),
    ),
  ];
}

/**
 * The detail lines under an event: its time range (when the start alone isn't shown beside it), the place, and
 * the first lines of its notes. Empty when there is nothing more to say.
 */
function details(item: AgendaItem, key: string, ctx: Ctx, withRange: boolean): HTMLElement[] {
  const range = rangeLabel(item, key, ctx.tz);
  const showRange = withRange || range !== item.timeLabel;
  const meta = [showRange ? shortTime(range) : null, item.event.location ? `📍 ${item.event.location}` : null].filter(Boolean);
  return [
    meta.length ? h('div', { class: 'g-detail' }, meta.join('  ·  ')) : null,
    item.event.notes ? h('div', { class: 'g-notes' }, item.event.notes) : null,
  ].filter((n): n is HTMLDivElement => n !== null);
}

const GREETINGS = { morning: 'Good morning ☀️', day: 'Good afternoon 🌤️', evening: 'Good evening 🌙', night: 'Sleep well ✨' } as const;

/** "Happy Diwali 🪔" on a celebration day (a birthday is shown as its own title), else by time of day. */
function greeting(ctx: Ctx): string {
  const day = ctx.phase === 'night' ? undefined : ctx.agenda.today.find((i) => isCelebration(i.event.title));
  if (!day) return GREETINGS[ctx.phase];
  const title = day.event.title;
  const emoji = eventEmoji(title) ?? '✨';
  return /birthday|anniversary/i.test(title) ? `${title} ${emoji}` : `Happy ${title} ${emoji}`;
}

/** The event's emoji in a glass bubble ringed in the person's colour; a glowing dot when there's no emoji. */
function badge(item: AgendaItem): HTMLElement {
  const e = eventEmoji(item.event.title);
  return e ? h('span', { class: 'g-badge' }, e) : h('span', { class: 'g-badge plain' }, h('span', { class: 'g-dot' }));
}

/** The emoji before a title, with a break point after it so a narrow column wraps "♻️ Recycling" between them. */
function emojiPrefix(item: AgendaItem): DocumentFragment | null {
  const e = eventEmoji(item.event.title);
  if (!e) return null;
  const f = document.createDocumentFragment();
  f.append(h('span', { class: 'g-emoji' }, e), '\u200b');
  return f;
}

/** A weather icon that moves a little (the sun turns, clouds drift, rain bobs) and is tinted to match. */
function liveIcon(code: number, isDay: boolean, size: number): SVGSVGElement {
  const el = weatherIcon(code, isDay, size);
  el.classList.add('wx', `wx-${describeWeather(code, isDay).icon}`);
  return el;
}

const dayOf = (key: string) => new Date(`${key}T12:00:00Z`).getUTCDay();

/** Today and the next six days: a letter, the date, and a dot per event (gold for festivals). */
function renderDots(ctx: Ctx): Node[] {
  const days = [{ key: ctx.agenda.todayKey, items: ctx.agenda.today }, ...weekGlance(ctx.events, ctx.now, ctx.tz, 6)];
  return days.map(({ key, items }, idx) =>
    h(
      'div',
      { class: `g-day${idx === 0 ? ' today' : ''}` },
      h('span', { class: 'g-day-l' }, LETTERS[dayOf(key)]!),
      h('span', { class: 'g-day-n' }, String(Number(key.slice(8)))),
      h(
        'span',
        { class: 'g-dots' },
        ...items.slice(0, 2).map((i) => {
          const e = eventEmoji(i.event.title);
          return e ? h('span', { class: 'g-wemoji' }, e) : h('span', { class: `g-wdot ${toneClass(i)}` });
        }),
      ),
    ),
  );
}

// ---------- today: the household lists ----------

/** Items per list before "+N more": five short lines keep the pane clear of the clock below it. */
const LIST_ROWS = 5;

/**
 * Groceries and chores from Todoist, side by side: an emoji, the name and how many are left, then the items.
 * Read-only (ticked off on a phone). An empty list says so; with every list empty the pane hides.
 */
function renderLists(ctx: Ctx): Node[] {
  return shownLists(ctx.lists, LIST_ROWS)
    .slice(0, 3)
    .map((l) =>
      h(
        'div',
        { class: 'g-list' },
        h(
          'div',
          { class: 'g-list-head' },
          h('span', { class: 'g-list-emoji' }, l.emoji),
          h('span', { class: 'g-list-name' }, l.name),
          l.total ? h('span', { class: 'g-list-count' }, String(l.total)) : null,
        ),
        ...(l.total === 0
          ? [h('div', { class: 'g-item done' }, 'All done ✨')]
          : l.items.map((i) =>
              h(
                'div',
                { class: 'g-item' },
                i.emoji ? h('span', { class: 'g-item-emoji' }, i.emoji) : h('span', { class: 'g-item-dot' }),
                h('span', { class: 'g-item-title' }, i.title),
              ),
            )),
        l.more ? h('div', { class: 'g-item more' }, `+${l.more} more`) : null,
      ),
    );
}

// ---------- the small clock on the other scenes ----------

function renderMini(ctx: Ctx): Node[] {
  const { time, period } = formatClock(ctx.now, ctx.tz);
  const date = new Intl.DateTimeFormat('en-US', { timeZone: ctx.tz, weekday: 'short', month: 'short', day: 'numeric' }).format(ctx.now);
  return [
    h('span', { class: 'g-mini-time' }, time, h('span', { class: 'g-mini-period' }, period)),
    h('span', { class: 'g-mini-date' }, date),
    placeLine(ctx, 26),
  ];
}

// ---------- week ----------

/** Events per day before "+N": fewer, larger cards read better across the room. */
const WEEK_PER_DAY = 4;

function renderWeek(ctx: Ctx): Node[] {
  const days = daysWithEvents(ctx.events, rollingDays(ctx.agenda.todayKey, 7), ctx.tz, ctx.now);
  return days.map(({ key, items }, idx) => {
    const wx = ctx.weather?.daily.find((d) => d.date === key);
    const today = idx === 0;
    // Today's column is wider and tells the whole story; the other days stay a calm glance. When today is too
    // full, the earliest finished events make way (and count in "+N"); once everything is over, the latest stay.
    const shown = today ? keepUpcoming(items, WEEK_PER_DAY) : items.slice(0, WEEK_PER_DAY);
    // Notes only on the next thing today, so a day of classes doesn't push the column off the pane.
    const next = today ? shown.find((i) => !i.ended) : undefined;
    return h(
      'div',
      { class: `g-col${idx === 0 ? ' today' : ''}${items.some((i) => isFestival(i.event.title)) ? ' festival' : ''}` },
      h(
        'div',
        { class: 'g-col-head' },
        h('span', { class: 'g-col-day' }, idx === 0 ? 'Today' : SHORT_DAYS[dayOf(key)]!),
        h('span', { class: 'g-col-n' }, String(Number(key.slice(8)))),
      ),
      wx
        ? h(
            'div',
            { class: 'g-col-wx' },
            weatherIcon(wx.code, true, 26),
            `${formatTemp(wx.high)}`,
            h('span', { class: 'g-col-lo' }, formatTemp(wx.low)),
          )
        : null,
      ...shown.map((i) =>
        h(
          'div',
          { class: `g-ev ${toneClass(i)}${i.ended ? ' ended' : ''}` },
          h('div', { class: 'g-ev-title' }, emojiPrefix(i), i.event.title),
          h('div', { class: 'g-ev-time' }, shortTime(rangeLabel(i, key, ctx.tz))),
          today && !i.ended && i.event.location ? h('div', { class: 'g-ev-place' }, `📍 ${i.event.location}`) : null,
          i === next && i.event.notes ? h('div', { class: 'g-notes' }, i.event.notes) : null,
        ),
      ),
      items.length > shown.length ? h('div', { class: 'g-ev-more' }, `+${items.length - shown.length}`) : null,
    );
  });
}

// ---------- month ----------

function renderMonth(ctx: Ctx, offset = 0): Node[] {
  const todayKey = ctx.agenda.todayKey;
  const weekStart = ctx.config.weekStart ?? 0;
  const grid = monthGrid(offset ? shiftMonth(todayKey, offset) : todayKey, weekStart);
  const keys = grid.weeks.flat();
  const byDay = new Map(daysWithEvents(ctx.events, keys, ctx.tz, ctx.now).map((d) => [d.key, d.items]));
  // Larger type for the TV: two events a day fit, then "+N".
  const perCell = 2;
  const [year, mon] = grid.month.split('-').map(Number) as [number, number];

  return [
    h(
      'div',
      { class: 'g-month-title' },
      MONTHS[mon - 1]!,
      h('span', { class: 'g-month-year' }, String(year)),
      // ▲ ▼ on the remote page through the months; the arrow fades where there's nowhere further to go.
      h(
        'span',
        { class: 'g-month-nav' },
        h('span', { class: offset > 0 ? '' : 'off' }, '▲'),
        h('span', { class: offset < MONTHS_AHEAD ? '' : 'off' }, '▼'),
      ),
    ),
    h('div', { class: 'g-month-head' }, ...weekdayOrder(SHORT_DAYS, weekStart).map((d) => h('span', null, d))),
    h(
      'div',
      { class: `g-month-grid rows-${grid.weeks.length}` },
      ...keys.map((key) => {
        const items = byDay.get(key) ?? [];
        const cls = [
          'g-cell',
          key.slice(0, 7) === grid.month ? '' : 'outside',
          key === todayKey ? 'today' : '',
          key < todayKey ? 'past' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return h(
          'div',
          { class: cls },
          h(
            'div',
            { class: 'g-cell-head' },
            h('span', { class: 'g-cell-n' }, String(Number(key.slice(8)))),
            items.length > perCell ? h('span', { class: 'g-cell-more' }, `+${items.length - perCell}`) : null,
          ),
          // A day with one event gives it room to wrap; busier days keep one line each.
          ...items
            .slice(0, perCell)
            .map((i) =>
              h(
                'div',
                { class: `g-cell-ev ${toneClass(i)}${items.length === 1 ? ' solo' : ''}` },
                emojiPrefix(i),
                shortTitle(i.event.title),
              ),
            ),
        );
      }),
    ),
  ];
}

// ---------- device stats ----------

const lvl = (l: Level) => `lvl-${l}`;

/** "CPU 12%  RAM 41%  52°C", plus a power warning when the supply is too weak. Missing readings are left out. */
function renderStats(st: SystemStats, levels: ReturnType<typeof systemLevels>, unit: TemperatureUnit): Node[] {
  const item = (key: string, value: string, level: Level) =>
    h('span', { class: `g-sys-item ${lvl(level)}` }, h('span', { class: 'g-sys-k' }, key), value);
  return [
    st.cpuPercent !== null ? item('CPU', `${st.cpuPercent}%`, levels.cpu) : null,
    st.memoryPercent !== null ? item('RAM', `${st.memoryPercent}%`, levels.memory) : null,
    st.temperatureC !== null ? item('CHIP', formatDeviceTemp(st.temperatureC), levels.temperature) : null,
    levels.power !== 'ok'
      ? h('span', { class: `g-sys-item ${lvl(levels.power)}` }, '⚡', st.power?.underVoltage ? 'Low power' : 'Throttled')
      : null,
  ].filter((n): n is HTMLSpanElement => n !== null);
}
