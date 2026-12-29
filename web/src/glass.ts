/**
 * The display ("Glass"): the photo fills the screen and panes of dark glass float on it. No sentences, no captions.
 *
 * Five scenes, rotating on the household's VIEW_ROTATION schedule (?view= pins one). The TV remote selects and
 * opens what is on screen and slides between scenes (see the key handler below and shared/select.ts); Back while
 * browsing returns to the schedule.
 *   today   — time + place, up next (or a countdown), the week as dots, the household lists (Todoist)
 *   family  — a lane per person: their face, events today and list items; "Everyone" along the bottom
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
import { itemEmoji, listEmoji, shownLists } from '../../shared/lists.js';
import { accentFromPixels } from '../../shared/accent.js';
import { familyDay, type Lane } from '../../shared/family.js';
import type { Names } from '../../shared/people.js';
import {
  type Box,
  focusKey,
  initialFocus,
  isControl,
  type Mode,
  nearest,
  OPEN_IDLE_MS,
  parseFocusKey,
  remoteKey,
  SELECT_IDLE_MS,
  sibling,
} from '../../shared/select.js';
import { addDays } from '../../shared/time.js';
import { formatDeviceTemp, type Level, systemLevels } from '../../shared/system.js';
import type { DisplayConfig, Photo, SystemStats, SystemStatsMode, TemperatureUnit, ViewName } from '../../shared/types.js';
import { currentView, MANUAL_HOLD_MS, type ManualChoice, monthOffsetOf, stepMonth, stepView, VIEW_ORDER } from '../../shared/views.js';
import type { VoiceStatus } from '../../shared/voice.js';
import { renderDetail } from './detail.js';
import { face } from './faces.js';
import { h, svg } from './dom.js';
import { describeWeather, locationArrow, weatherIcon } from './icons.js';
import { type Backdrop, backdropFor, Fader, shortTime, toneClass } from './fader.js';
import type { Ctx } from './main.js';

const LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** How long a screen takes to slide away; then it is emptied (less for the Pi to keep laid out). */
const SCENE_FADE_MS = 850;
/** The page dots stay this long after a switch (and all the while the remote is selecting). */
const PAGES_SHOWN_MS = 3_000;

/** The photo currently behind the glass, so panes created later can pick it up. */
let backdrop: Backdrop | null = null;
const allPanes = new Set<Pane>();

/** Marks an element as selectable with the remote (shared/select.ts); `preferred` is where OK first lands. */
function fk(key: string, preferred = false): Record<string, string> {
  return preferred ? { 'data-fk': key, 'data-fk-pref': '' } : { 'data-fk': key };
}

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
  /** Jarvis's microphone, for the device card. */
  voice(status: VoiceStatus): void;
  /** Slide to the next (1) or previous (-1) screen, with nothing selected. */
  flick(step: 1 | -1): void; /** Hold the photo still while something covers the display (a game). */
  pause(paused: boolean): void;
  /** Jump to a screen (from a phone), held as if chosen with the remote. */
  show(view: ViewName): void;
  /** Show this photo now (from a phone). False if the photo list doesn't have it yet. */
  showPhoto(id: string): boolean;
}

export interface DisplayOptions {
  /** OK on the device card's ⚙: open the phone-setup QR code. Null hides the ⚙ (live demo). */
  onSettings: (() => void) | null;
  /** ▲ or ▼ on the device card: Jarvis's microphone on or off. */
  onMic?: (() => void) | null;
}

export function createDisplay(opts: DisplayOptions = { onSettings: null }): Display {
  const fader = new Fader();

  const clock = new Pane('g-clock');
  const next = new Pane('g-next');
  const dots = new Pane('g-week');
  const lists = new Pane('g-lists');
  const familyMini = new Pane('g-mini g-mini-top');
  const lanes = [new Pane('g-lane'), new Pane('g-lane'), new Pane('g-lane')];
  const everyone = new Pane('g-everyone');
  const weekMini = new Pane('g-mini g-mini-top');
  const week = new Pane('g-big g-weekview');
  const monthMini = new Pane('g-mini g-mini-top');
  const month = new Pane('g-big g-monthview');
  const ambientMini = new Pane('g-mini g-mini-bottom');
  // Device stats: outside the scenes, so it stays put through scene changes; CSS moves it to a free corner.
  const stats = new Pane('g-sys');
  stats.show(false);
  // The full-screen card for whatever was opened with OK; empty and invisible until then.
  const detail = new Pane('g-card');
  const detailBody = h('div', { class: 'd-body' });
  const detailViewport = h('div', { class: 'd-viewport' }, detailBody);
  const detailKeys = h('div', { class: 'd-keys' });
  detail.content.append(detailViewport, detailKeys);
  for (const p of [clock, weekMini, monthMini, ambientMini]) p.element.dataset.fk = focusKey('weather');
  stats.element.dataset.fk = focusKey('system');
  /** Browsing, selecting (a highlight moves with the arrows) or a card open full screen. */
  let mode: Mode = { kind: 'browse' };
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let scroll = 0;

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
    family: scene([familyMini, ...lanes, everyone], (ctx) => {
      familyMini.content.replaceChildren(...renderMini(ctx));
      const day = familyDay(ctx.events, ctx.lists, namesOf(ctx.config), ctx.now, ctx.tz);
      // Lanes share the width between the screen's edges; their glass is re-aligned once they have moved.
      const n = day.lanes.length;
      lanes.forEach((pane, i) => {
        const lane = day.lanes[i];
        pane.show(lane !== undefined);
        if (!lane) return pane.content.replaceChildren();
        pane.element.style.setProperty('--i', String(i));
        pane.element.style.setProperty('--n', String(n));
        pane.content.replaceChildren(...renderLane(ctx, lane));
        pane.align();
      });
      const strip = renderEveryone(ctx, day);
      everyone.content.replaceChildren(...strip);
      everyone.show(strip.length > 0);
      everyone.align();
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
  // Page dots: which of the four screens this is, carousel style.
  const pageDots = VIEW_ORDER.map(() => h('span', { class: 'g-page' }));
  const pages = h('div', { class: 'g-pages', 'data-fk': focusKey('pages') }, ...pageDots);
  /** Where ▲ from the page dots returns to: the item selected before ▼ reached them. */
  let beforePages: string | null = null;
  let pagesTimer: ReturnType<typeof setTimeout> | undefined;
  const element = h(
    'div',
    { class: 'd-root' },
    fader.element,
    h('div', { class: 'd-vignette' }),
    h('div', { class: 'd-dim' }),
    sparkles,
    ...VIEW_ORDER.map((v) => scenes[v].element),
    pages,
    stats.element,
    detail.element,
  );

  fader.onChange = (photo: Photo) => {
    backdrop = backdropFor(photo);
    for (const p of allPanes) p.backdrop(backdrop);
    void photoAccent(photo.blurUrl).then((accent) => {
      if (accent === undefined) return;
      if (accent) element.style.setProperty('--accent', accent);
      else element.style.removeProperty('--accent');
    });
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
      VIEW_ORDER.forEach((v, i) => pageDots[i]!.classList.toggle('on', v === view));
      clearTimeout(clearTimers.get(view));
      const incoming = scenes[view].element;
      incoming.classList.remove('to-left', 'to-right');
      if (old) {
        // Carousel: ◀ slides the previous screen in from the left; ▶ and the schedule slide the next in from the right.
        const back = stepView(old, -1) === view && stepView(old, 1) !== view;
        incoming.classList.add('slide', back ? 'from-left' : 'from-right');
        void incoming.offsetWidth; // start from the side, then glide in
        incoming.classList.remove('from-left', 'from-right');
        const outgoing = scenes[old].element;
        outgoing.classList.remove('active');
        outgoing.classList.add(back ? 'to-right' : 'to-left');
        // Empty the scene once it has slid away: less for the Pi to keep laid out.
        clearTimers.set(
          old,
          setTimeout(() => {
            scenes[old].clear();
            outgoing.classList.remove('to-left', 'to-right');
          }, SCENE_FADE_MS),
        );
        pages.classList.add('shown');
        clearTimeout(pagesTimer);
        pagesTimer = setTimeout(() => pages.classList.remove('shown'), PAGES_SHOWN_MS);
      }
      incoming.classList.add('active');
    }
    scenes[view].render(ctx);
    refreshStats();
    // The scene was just rebuilt: put the highlight back, and refresh an open card with the new data.
    applyFocus();
    renderOpen();
    requestAnimationFrame(() => [...scenes[view].panes, stats, detail].forEach((p) => p.align()));
  }

  let voiceStatus: VoiceStatus | null = null;
  function voice(status: VoiceStatus): void {
    voiceStatus = status;
    if (mode.kind === 'open') renderOpen();
  }

  let lastStats: { stats: SystemStats; mode: SystemStatsMode; unit: TemperatureUnit } | null = null;

  /** Shown always ('on'; at night only when something is wrong), or only when something is wrong ('alerts'). */
  function refreshStats(): void {
    if (!last) return stats.show(false);
    // While selecting, the pill always shows, with a ⚙: it is where settings open from.
    const selecting = mode.kind !== 'browse';
    const gear = selecting && opts.onSettings ? h('span', { class: 'g-sys-gear' }, '⚙') : null;
    if (!lastStats) {
      stats.show(gear !== null);
      if (gear) stats.content.replaceChildren(gear);
      return;
    }
    const { stats: st, mode: statsMode, unit } = lastStats;
    const levels = systemLevels(st);
    const alerting = levels.overall !== 'ok';
    const visible = selecting || (statsMode === 'on' ? alerting || last.phase !== 'night' : statsMode === 'alerts' && alerting);
    stats.show(visible);
    stats.element.classList.toggle('alerting', alerting);
    if (visible) stats.content.replaceChildren(...renderStats(st, levels, unit), ...(gear ? [gear] : []));
  }

  function system(st: SystemStats, mode: SystemStatsMode, unit: TemperatureUnit): void {
    lastStats = { stats: st, mode, unit };
    refreshStats();
  }

  /** What can be selected on the screen now, in reading order (hidden panes and empty ones left out). */
  function selectable(): HTMLElement[] {
    if (!shown) return [];
    const els = [...scenes[shown].element.querySelectorAll<HTMLElement>('[data-fk]'), stats.element, pages];
    return els.filter((el) => el.dataset.fk && !el.closest('.g-pane.hidden') && el.getClientRects().length > 0);
  }

  const boxesOf = (els: HTMLElement[]): Box[] =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { key: el.dataset.fk!, x: r.left, y: r.top, w: r.width, h: r.height };
    });

  /** Highlights the selected element (after every render the elements are new, so this runs each time). */
  function applyFocus(): void {
    for (const el of element.querySelectorAll('.is-focus')) el.classList.remove('is-focus');
    element.classList.toggle('selecting', mode.kind !== 'browse');
    if (mode.kind !== 'select') return;
    const els = selectable();
    const keys = els.map((el) => el.dataset.fk!);
    // First OK, or the selected thing is gone (an event ended and left the screen): land on the suggested one.
    if (!mode.focus || !keys.includes(mode.focus)) {
      mode = { kind: 'select', focus: initialFocus(keys, els.find((el) => 'fkPref' in el.dataset)?.dataset.fk ?? null) };
    }
    const focus = mode.focus;
    els.find((el) => el.dataset.fk === focus)?.classList.add('is-focus');
  }

  /** Shows, refreshes or hides the full-screen card. */
  function renderOpen(): void {
    const open = mode.kind === 'open';
    element.classList.toggle('detail-open', open);
    detail.element.classList.toggle('open', open);
    if (mode.kind !== 'open' || !last) return;
    const target = mode.target;
    const key = parseFocusKey(target);
    const nodes = renderDetail(last, key, {
      stats: lastStats?.stats ?? null,
      unit: last.config.temperatureUnit,
      voice: voiceStatus,
      settings: opts.onSettings === null ? null : last.config.phoneApp ? 'phone' : 'setup',
    });
    if (!nodes) {
      // It's gone (removed from the calendar or the list): back to selecting.
      mode = { kind: 'select', focus: target };
      element.classList.remove('detail-open');
      detail.element.classList.remove('open');
      applyFocus();
      return;
    }
    detailBody.replaceChildren(...nodes);
    const keys = selectable().map((el) => el.dataset.fk!);
    const canStep = sibling(keys, target, 1) !== target || sibling(keys, target, -1) !== target;
    requestAnimationFrame(() => {
      const max = Math.max(0, detailBody.scrollHeight - detailViewport.clientHeight);
      scroll = Math.min(Math.max(scroll, 0), max);
      detailBody.style.transform = scroll ? `translateY(${-scroll}px)` : '';
      const chip = (k: string, label: string) => h('span', { class: 'd-key' }, h('span', { class: 'd-key-k' }, k), label);
      detailKeys.replaceChildren(
        ...[
          canStep ? chip('◀ ▶', key.kind === 'list' ? 'Other list' : key.kind === 'day' ? 'Other days' : 'Previous · next') : null,
          key.kind === 'system' && voiceStatus && opts.onMic
            ? chip('▲ ▼', voiceStatus.muted ? 'Microphone on' : 'Microphone off')
            : max > 0
              ? chip('▲ ▼', 'Scroll')
              : null,
          key.kind === 'system' && opts.onSettings ? chip('OK', 'Settings') : null,
          chip('Back', 'Close'),
        ].filter((n): n is HTMLSpanElement => n !== null),
      );
    });
  }

  /** Keeps the screen from rotating away while someone is using it, and gives up after a quiet spell. */
  function hold(): void {
    clearTimeout(idleTimer);
    if (mode.kind === 'browse' || !shown || !last) return;
    const ms = mode.kind === 'open' ? OPEN_IDLE_MS : SELECT_IDLE_MS;
    if (!(manual && manual.until === Number.POSITIVE_INFINITY)) {
      const offset = manual && manual.view === shown ? manual.monthOffset : undefined;
      const until = Math.max(last.now.getTime() + ms, manual && manual.view === shown ? manual.until : 0);
      manual = { view: shown, until, ...(offset !== undefined ? { monthOffset: offset } : {}) };
    }
    idleTimer = setTimeout(() => {
      mode = { kind: 'browse' };
      beforePages = null;
      refreshMode();
    }, ms);
  }

  /** After a key: the pill (with its ⚙), the highlight and the card, without rebuilding the scene. */
  function refreshMode(): void {
    refreshStats();
    applyFocus();
    renderOpen();
    requestAnimationFrame(() => [stats, detail].forEach((p) => p.align()));
  }

  // The TV remote: arrows, OK and Back (shared/select.ts). Any arrow or OK shows the highlight; the arrows move it,
  // and pushing past the edge of the screen (◀ ▶, nothing further that way) moves to the next screen, as on a TV.
  // ▼ past the bottom reaches the page dots (◀ ▶ flick screens); on the month title ◀ ▶ change month. Back steps
  // out, and while browsing returns to the schedule.
  window.addEventListener('keydown', (e) => {
    if (!last) return;
    const k = remoteKey(e.key);
    if (!k) return;
    e.preventDefault();
    if (mode.kind === 'browse') {
      if (k === 'back') {
        manual = null;
        update({ ...last, now: new Date(last.now.getTime()) });
        return;
      }
      mode = { kind: 'select', focus: null };
      hold();
      refreshMode();
      return;
    }
    if (mode.kind === 'select') {
      if (k === 'back') {
        mode = { kind: 'browse' };
        beforePages = null;
      } else if (k === 'ok') {
        if (mode.focus && parseFocusKey(mode.focus).kind === 'pages') {
          mode = { kind: 'select', focus: beforePages };
          beforePages = null;
        } else if (mode.focus && !isControl(mode.focus)) {
          mode = { kind: 'open', target: mode.focus };
          scroll = 0;
        }
      } else {
        const focus = mode.focus ?? '';
        const nowMs = last.now.getTime();
        /** Switch screen (or month) and keep the highlight on the control that did it, or let it land fresh. */
        const go = (choice: ManualChoice, keep: string | null) => {
          manual = choice;
          mode = { kind: 'select', focus: keep };
          update({ ...last!, now: new Date(nowMs) });
          hold(); // after the switch: it holds the screen now shown
        };
        /** The next or previous screen; a pinned view (?view=) stays pinned. */
        const screen = (step: 1 | -1): ManualChoice => ({
          view: stepView(shown ?? 'today', step),
          until: manual?.until === Number.POSITIVE_INFINITY ? manual.until : nowMs + MANUAL_HOLD_MS,
        });
        const kind = focus ? parseFocusKey(focus).kind : null;
        if (kind === 'pages' && (k === 'left' || k === 'right')) {
          // The carousel: one press, one screen; the highlight stays on the dots for the next flick.
          return go(screen(k === 'right' ? 1 : -1), focus);
        }
        if (kind === 'pages' && k === 'up') {
          mode = { kind: 'select', focus: beforePages };
          beforePages = null;
          applyFocus(); // lands on the suggested item if that one is gone
        } else if (kind === 'month' && (k === 'left' || k === 'right')) {
          return go(stepMonth('month', manual, k === 'right' ? 1 : -1, nowMs), focus);
        } else {
          const next = nearest(boxesOf(selectable().filter((el) => el !== pages)), focus, k);
          if (next) mode = { kind: 'select', focus: next };
          else if (k === 'down' && kind !== 'pages') {
            // Past the bottom: the page dots, from where ◀ ▶ flick between screens.
            beforePages = focus;
            mode = { kind: 'select', focus: focusKey('pages') };
          } else if (k === 'left' || k === 'right') {
            // Past the side: the next screen, with the highlight on its suggested item.
            return go(screen(k === 'right' ? 1 : -1), null);
          }
        }
      }
    } else {
      const target = mode.target;
      if (k === 'back') mode = { kind: 'select', focus: target };
      else if (k === 'ok') {
        if (parseFocusKey(target).kind === 'system' && opts.onSettings) {
          mode = { kind: 'browse' };
          opts.onSettings();
        }
      } else if (k === 'left' || k === 'right') {
        const next = sibling(
          selectable().map((el) => el.dataset.fk!),
          target,
          k === 'right' ? 1 : -1,
        );
        if (next !== target) {
          mode = { kind: 'open', target: next };
          scroll = 0;
        }
      } else if (parseFocusKey(target).kind === 'system' && voiceStatus && opts.onMic) {
        opts.onMic();
      } else {
        scroll += (k === 'down' ? 1 : -1) * 320;
      }
    }
    hold();
    refreshMode();
  });

  /** The next or previous screen straight away, with nothing selected (the demo's taps: phones have no arrows). */
  function flick(step: 1 | -1): void {
    if (!last) return;
    clearTimeout(idleTimer);
    mode = { kind: 'browse' };
    beforePages = null;
    const until = manual?.until === Number.POSITIVE_INFINITY ? manual.until : last.now.getTime() + MANUAL_HOLD_MS;
    manual = { view: stepView(shown ?? 'today', step), until };
    update({ ...last, now: new Date(last.now.getTime()) });
    refreshStats();
  }

  /** A screen chosen from a phone: like the remote's carousel, nothing selected, back to the schedule later. */
  function show(view: ViewName): void {
    if (!last) return;
    clearTimeout(idleTimer);
    mode = { kind: 'browse' };
    beforePages = null;
    const until = manual?.until === Number.POSITIVE_INFINITY ? manual.until : last.now.getTime() + MANUAL_HOLD_MS;
    manual = { view, until };
    update({ ...last, now: new Date(last.now.getTime()) });
    refreshStats();
  }

  return {
    element,
    update,
    current: () => shown,
    system,
    flick,
    voice,
    pause: (p) => fader.pause(p),
    show,
    showPhoto: (id) => fader.show(id),
  };
}

/**
 * The photo's accent colour (shared/accent.ts), from its small blurred copy: one 16×16 canvas read per photo.
 * Undefined when the image can't be read (leave the accent as it is).
 */
async function photoAccent(url: string): Promise<string | null | undefined> {
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    const c = canvas.getContext('2d', { willReadFrequently: true });
    if (!c) return undefined;
    c.drawImage(img, 0, 0, 16, 16);
    return accentFromPixels(c.getImageData(0, 0, 16, 16).data);
  } catch {
    return undefined;
  }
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
          {
            class: `g-row ${toneClass(i)}${soon ? ' soon' : ''}${detail.length ? ' lead' : ''}`,
            ...fk(focusKey('event', i.event.id, dayKey), i === lead),
          },
          badge(i),
          h('div', { class: 'g-row-main' }, h('div', { class: 'g-title' }, i.event.title), ...detail),
          h('span', { class: 'g-when' }, soon ? formatIn(ctx.next!.minutes) : shortTime(i.timeLabel)),
        );
      }),
      meal
        ? h(
            'div',
            { class: 'g-row tone-family meal', ...fk(focusKey('day', '', dayKey)) },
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
      { class: `g-count${c.festival ? ' festival' : ''}`, ...fk(focusKey('day', '', c.key), true) },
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
      { class: `g-day${idx === 0 ? ' today' : ''}`, ...fk(focusKey('day', '', key)) },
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
        { class: 'g-list', ...fk(focusKey('list', l.id)) },
        h(
          'div',
          { class: 'g-list-head' },
          h('span', { class: 'g-list-emoji' }, l.emoji),
          h('span', { class: 'g-list-name' }, l.name),
          l.total ? h('span', { class: 'g-list-count' }, String(l.total)) : null,
          l.doneToday ? h('span', { class: 'g-list-done' }, `✓ ${l.doneToday}`) : null,
        ),
        ...(l.total === 0
          ? [h('div', { class: 'g-item done' }, 'All done ✨')]
          : l.items.map((i) =>
              h(
                'div',
                { class: 'g-item' },
                i.emoji ? h('span', { class: 'g-item-emoji' }, i.emoji) : h('span', { class: 'g-item-dot' }),
                h('span', { class: 'g-item-title' }, i.title),
                // Every row has a circle: whose it is, else (faded) who added it, else an empty one.
                i.face
                  ? face(ctx.config.people, i.face, 'xs', !i.owned)
                  : h('span', { class: 'g-face face-xs face-none', 'aria-hidden': 'true' }),
              ),
            )),
        l.more ? h('div', { class: 'g-item more' }, `+${l.more} more`) : null,
      ),
    );
}

// ---------- family: a lane per person ----------

const namesOf = (c: DisplayConfig): Names => ({
  you: c.people.you.name,
  partner: c.people.partner.name,
  kids: c.people.kids.name,
  family: c.people.family.name,
});

const CHECK =
  '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>';

/** One person's day: face and name, events today, then what's theirs on the lists (done ones faded). */
function renderLane(ctx: Ctx, lane: Lane): Node[] {
  const { person } = lane;
  const day = ctx.agenda.todayKey;
  const nothing = lane.events.length === 0 && lane.todos.length === 0;
  const nodes: (Node | null)[] = [
    h(
      'div',
      { class: 'g-lane-head' },
      face(ctx.config.people, person, 'lg'),
      h('span', { class: 'g-lane-name' }, ctx.config.people[person].name),
    ),
    nothing ? h('div', { class: 'g-lane-quiet' }, 'Nothing today ✨') : null,
    ...lane.events.map((i) =>
      h(
        'div',
        { class: `g-lane-ev ${toneClass(i)}${i.ended ? ' ended' : ''}`, ...fk(focusKey('event', i.event.id, day)) },
        // Full titles: "🎂 Maya" in Maya's own lane would only repeat her name.
        h('span', { class: 'g-lane-ev-title' }, emojiPrefix(i), i.event.title),
        h('span', { class: 'g-lane-ev-time' }, shortTime(i.timeLabel)),
      ),
    ),
    lane.moreEvents ? h('div', { class: 'g-lane-more' }, `+${lane.moreEvents} more`) : null,
    lane.todos.length ? h('div', { class: 'g-lane-label' }, 'To do') : null,
    ...lane.todos.map((t) => {
      const emoji = itemEmoji(t.title);
      return h(
        'div',
        { class: `g-lane-todo${t.done ? ' done' : ''}` },
        t.done
          ? h('span', { class: 'g-lane-check' }, svg(CHECK))
          : emoji
            ? h('span', { class: 'g-item-emoji' }, emoji)
            : h('span', { class: `g-lane-bullet tone-${person}` }),
        h('span', { class: 'g-lane-todo-title' }, t.title),
      );
    }),
    lane.moreTodos ? h('div', { class: 'g-lane-more' }, `+${lane.moreTodos} more`) : null,
  ];
  return nodes.filter((n): n is Node => n !== null);
}

/** Along the bottom: what's for everyone today, dinner, and what nobody has taken on the lists. */
function renderEveryone(ctx: Ctx, day: ReturnType<typeof familyDay>): Node[] {
  const day0 = ctx.agenda.todayKey;
  const events = day.everyone.filter((i) => !i.ended).slice(0, 3);
  const dinner = day.meals.find((m) => m.label === 'Dinner' && !m.ended) ?? day.meals.find((m) => !m.ended);
  const parts: Node[] = [
    ...events.map((i) =>
      h(
        'span',
        { class: 'g-every-item', ...fk(focusKey('event', i.event.id, day0)) },
        emojiPrefix(i),
        shortTitle(i.event.title),
        i.timeLabel === 'All day' ? null : h('span', { class: 'g-every-time' }, shortTime(i.timeLabel)),
      ),
    ),
    dinner ? h('span', { class: 'g-every-item' }, '🍽️ ', dinner.title, h('span', { class: 'g-every-time' }, dinner.label)) : null,
  ].filter((n): n is HTMLElement => n !== null);
  const open = day.open
    .slice(0, 3)
    .map((o) =>
      h(
        'span',
        { class: 'g-every-open', ...fk(focusKey('list', o.listId)) },
        listEmoji(o.name),
        ' ',
        o.name,
        h('span', { class: 'g-list-count' }, String(o.count)),
      ),
    );
  if (!parts.length && !open.length) return [];
  return [
    h('span', { class: 'g-every-label' }, 'Everyone'),
    h('div', { class: 'g-every-today' }, ...(parts.length ? parts : [h('span', { class: 'g-every-quiet' }, 'Nothing shared today')])),
    open.length ? h('div', { class: 'g-every-lists' }, ...open) : null,
  ].filter((n): n is HTMLElement => n !== null);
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
        { class: 'g-col-head', ...fk(focusKey('day', '', key), today && !next) },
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
          { class: `g-ev ${toneClass(i)}${i.ended ? ' ended' : ''}`, ...fk(focusKey('event', i.event.id, key), i === next) },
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
      { class: 'g-month-title', ...fk(focusKey('month')) },
      MONTHS[mon - 1]!,
      h('span', { class: 'g-month-year' }, String(year)),
      // ▲ ▼ on the remote page through the months; the arrow fades where there's nowhere further to go.
      h(
        'span',
        { class: 'g-month-nav' },
        h('span', { class: offset > 0 ? '' : 'off' }, '◀'),
        h('span', { class: offset < MONTHS_AHEAD ? '' : 'off' }, '▶'),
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
          { class: cls, ...fk(focusKey('day', '', key), key === (offset ? `${grid.month}-01` : todayKey)) },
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
