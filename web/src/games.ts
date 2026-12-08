/**
 * Games mode on the display: the shelf of games, opened with the controller's Xbox / PS button (GAMES_KEY), and the
 * hand-over to the game (RetroArch, started by the server in front of the browser) and back.
 *
 *   closed ──Xbox/PS──► shelf ──A──► playing ──(game ends)──► shelf ──B / Xbox/PS / 2 min idle──► closed
 *
 * While a game plays, the page behind it rests: the photo stops changing and the controller is left to the game. The
 * page asks the server every 2 s whether the game is still running, and only then.
 *
 * The shelf is a grid that only builds the rows around the highlight (a few dozen elements however big the library
 * is), scrolls with a transform, and shows covers the server resized to 360 px.
 */
import { type Game, type GamesState, shelfMove } from '../../shared/games.js';
import { GAMES_KEY } from '../../shared/gamepad.js';
import { remoteKey } from '../../shared/select.js';
import { h } from './dom.js';

const COLUMNS = 5;
const TILE_W = 272;
const TILE_H = 362;
const GAP = 44;
const PITCH = TILE_H + GAP;
/** Rows built around the highlighted one: enough to slide smoothly, few enough to stay light. */
const ROWS_AROUND = 2;
const POLL_MS = 2_000;
/** The shelf closes by itself when nobody touches it for this long, back to the calendar. */
const SHELF_IDLE_MS = 2 * 60_000;

type Phase = 'closed' | 'shelf' | 'starting' | 'playing';

export interface GamesOptions {
  stage: HTMLElement;
  /** A game took the TV (true) or gave it back (false). */
  onPlaying(playing: boolean): void;
  /** A short message at the bottom of the screen. */
  hint(text: string, ms: number): void;
}

export interface GamesUi {
  /** Games mode is on or off (from /api/config). Turning it on also picks up a game already running. */
  enable(enabled: boolean): void;
}

const END_TEXT: Partial<Record<NonNullable<GamesState['ended']>['reason'], string>> = {
  'no-controller': 'Game saved: the controller went to sleep',
  idle: 'Game saved: nobody was playing',
  crashed: 'The game stopped unexpectedly',
  froze: 'The game froze, so it was closed',
};

export function createGames(opts: GamesOptions): GamesUi {
  let enabled = false;
  let phase: Phase = 'closed';
  let games: Game[] = [];
  let focus = 0;
  let playingTitle = '';
  let pollTimer: number | undefined;
  let idleTimer: number | undefined;
  let lastEndedAt: string | null = null;

  const title = h('div', { class: 'gm-title' }, '🎮 Games');
  const keys = h('div', { class: 'gm-keys' });
  const track = h('div', { class: 'gm-track' });
  const empty = h(
    'div',
    { class: 'gm-empty' },
    h('div', { class: 'gm-empty-icon' }, '🕹️'),
    h('div', { class: 'gm-empty-title' }, 'No games yet'),
    h('div', { class: 'gm-empty-sub' }, 'Put game files in the games folder'),
  );
  const now = h('div', { class: 'gm-now' });
  const root = h(
    'div',
    { class: 'gm-root' },
    h('div', { class: 'gm-head' }, title, keys),
    h('div', { class: 'gm-shelf' }, track),
    empty,
    now,
  );
  opts.stage.append(root);

  /** Tiles built so far, by index in `games`; rebuilt only when the shelf itself changes. */
  let tiles = new Map<number, HTMLElement>();

  const chip = (k: string, label: string) => h('span', { class: 'd-key' }, h('span', { class: 'd-key-k' }, k), label);

  function tile(game: Game, i: number): HTMLElement {
    const art = game.cover
      ? h('img', { class: 'gm-cover', src: `/api/games/${game.id}/cover.jpg`, alt: '', decoding: 'async' })
      : h('div', { class: 'gm-blank' }, h('span', null, '🎮'));
    const el = h(
      'div',
      { class: 'gm-tile' },
      art,
      h('div', { class: 'gm-caption' }, h('div', { class: 'gm-name' }, game.title), h('div', { class: 'gm-system' }, game.systemName)),
    );
    el.style.left = `${(i % COLUMNS) * (TILE_W + GAP)}px`;
    el.style.top = `${Math.floor(i / COLUMNS) * PITCH}px`;
    return el;
  }

  /** Builds the rows around the highlight, drops the rest, and slides the shelf to keep the highlight in view. */
  function renderShelf(): void {
    const row = Math.floor(focus / COLUMNS);
    const from = Math.max(0, (row - ROWS_AROUND) * COLUMNS);
    const to = Math.min(games.length, (row + ROWS_AROUND + 1) * COLUMNS);
    const next = new Map<number, HTMLElement>();
    for (let i = from; i < to; i++) {
      const el = tiles.get(i) ?? tile(games[i]!, i);
      el.classList.toggle('on', i === focus);
      next.set(i, el);
    }
    for (const [i, el] of tiles) if (!next.has(i)) el.remove();
    for (const [i, el] of next) if (!tiles.has(i)) track.append(el);
    tiles = next;
    // Two rows fit: the highlighted one on top with the next peeking below, until the last two rows are in view.
    const lastRow = Math.max(0, Math.ceil(games.length / COLUMNS) - 1);
    track.style.transform = `translateY(${-Math.max(0, Math.min(row, lastRow - 1)) * PITCH}px)`;
    root.classList.toggle('is-empty', games.length === 0);
    keys.replaceChildren(...(games.length ? [chip('A', 'Play'), chip('B', 'Back')] : [chip('B', 'Back')]));
  }

  function setGames(next: Game[]): void {
    const same = next.length === games.length && next.every((g, i) => g.id === games[i]!.id && g.cover === games[i]!.cover);
    if (same) return;
    const focusedId = games[focus]?.id;
    games = next;
    for (const el of tiles.values()) el.remove();
    tiles = new Map();
    const kept = focusedId ? games.findIndex((g) => g.id === focusedId) : -1;
    focus = kept >= 0 ? kept : Math.min(focus, Math.max(0, games.length - 1));
  }

  function show(p: Phase): void {
    phase = p;
    root.classList.toggle('open', p !== 'closed');
    root.classList.toggle('playing', p === 'playing' || p === 'starting');
    if (p === 'starting' || p === 'playing') now.replaceChildren(h('div', { class: 'gm-now-title' }, playingTitle));
    clearTimeout(idleTimer);
    if (p === 'shelf') idleTimer = window.setTimeout(() => show('closed'), SHELF_IDLE_MS);
    if (p === 'closed') {
      // Nothing on the shelf is kept off screen: covers and tiles go, so the page is as light as before.
      for (const el of tiles.values()) el.remove();
      tiles = new Map();
    }
  }

  async function load(): Promise<GamesState | null> {
    try {
      const res = await fetch('/api/games', { signal: AbortSignal.timeout(8_000), cache: 'no-store' });
      if (!res.ok) throw new Error(`/api/games responded ${res.status}`);
      return (await res.json()) as GamesState;
    } catch (err) {
      console.warn('[games]', err);
      return null;
    }
  }

  async function open(): Promise<void> {
    show('shelf');
    const state = await load();
    if (!state) {
      opts.hint('Couldn’t load the games. Try again in a moment.', 5_000);
      return show('closed');
    }
    if (state.playing) return playing(state.playing.title);
    setGames(state.games);
    if (phase === 'shelf') renderShelf();
  }

  async function play(): Promise<void> {
    const game = games[focus];
    if (!game) return;
    playingTitle = game.title;
    show('starting');
    opts.onPlaying(true);
    try {
      const res = await fetch(`/api/games/${game.id}/play`, { method: 'POST', signal: AbortSignal.timeout(15_000), cache: 'no-store' });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `play responded ${res.status}`);
      }
      playing(game.title);
    } catch (err) {
      console.warn('[games]', err);
      // The answer may have been lost while the game started anyway (a slow start, a server restart): if one is
      // playing, it has the TV and the controller, and the shelf must not take them back.
      const state = await load();
      if (state?.playing) return playing(state.playing.title);
      opts.onPlaying(false);
      opts.hint(err instanceof Error && err.message.length < 90 ? err.message : 'Couldn’t start the game', 7_000);
      show('shelf');
      renderShelf();
    }
  }

  /** A game has the TV: rest, and look every 2 s for it to end. */
  function playing(gameTitle: string): void {
    playingTitle = gameTitle;
    if (phase !== 'playing') opts.onPlaying(true);
    show('playing');
    clearTimeout(pollTimer);
    const poll = async () => {
      const state = await load();
      if (state && !state.playing) return ended(state);
      pollTimer = window.setTimeout(() => void poll(), POLL_MS);
    };
    pollTimer = window.setTimeout(() => void poll(), POLL_MS);
  }

  /** The game is over: back to the shelf, on the game just played. */
  function ended(state: GamesState): void {
    opts.onPlaying(false);
    setGames(state.games);
    const message = state.ended && state.ended.at !== lastEndedAt ? END_TEXT[state.ended.reason] : undefined;
    lastEndedAt = state.ended?.at ?? lastEndedAt;
    if (message) opts.hint(message, 6_000);
    // Left alone by the players (the controller slept, or nobody pressed anything): straight back to the calendar.
    if (state.ended?.reason === 'no-controller' || state.ended?.reason === 'idle') return show('closed');
    show('shelf');
    renderShelf();
  }

  // Capture phase, like the settings card: while the shelf is open it takes the keys before the calendar does.
  window.addEventListener(
    'keydown',
    (e) => {
      if (!enabled || e.defaultPrevented) return;
      const gamesKey = e.key === GAMES_KEY;
      if (phase === 'closed') {
        if (!gamesKey) return;
        e.preventDefault();
        e.stopPropagation();
        void open();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (phase !== 'shelf') return; // starting or playing: the game has the controller
      clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => show('closed'), SHELF_IDLE_MS);
      const k = remoteKey(e.key);
      if (gamesKey || k === 'back') return show('closed');
      if (k === 'ok') return void play();
      if (k) {
        focus = shelfMove(focus, games.length, COLUMNS, k);
        renderShelf();
      }
    },
    true,
  );

  return {
    enable(on) {
      if (on === enabled) return;
      enabled = on;
      if (!on) {
        clearTimeout(pollTimer);
        if (phase !== 'closed') opts.onPlaying(false);
        show('closed');
        return;
      }
      // A game may already be on the TV (the page reloaded during it): pick it up. ?shelf opens the shelf straight
      // away (for screenshots and development, like ?view=).
      void load().then((state) => {
        if (state?.playing && phase === 'closed') playing(state.playing.title);
        else if (phase === 'closed' && new URLSearchParams(location.search).has('shelf')) void open();
      });
    },
  };
}
