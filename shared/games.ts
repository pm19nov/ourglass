/**
 * Games mode: the consoles Ourglass can play, how a file in the games folder becomes a game on the shelf, and moving
 * around the shelf with the controller. Pure, so it is tested without a Pi.
 *
 * A console is one entry in SYSTEMS: its file extensions, the libretro core RetroArch runs it with, and the Debian
 * package that provides the core (deploy/install.sh installs them when GAMES=on). Adding a console is one entry.
 */

export interface GameSystem {
  id: string;
  /** Shown on the shelf. */
  name: string;
  /** Lower-case, without the dot. Unique across systems, except inside a folder named after the system (see below). */
  extensions: readonly string[];
  /** The libretro core's file name, without `_libretro.so`. */
  core: string;
  /** The Debian package with the core. */
  package: string;
}

export const SYSTEMS: readonly GameSystem[] = [
  { id: 'nes', name: 'NES', extensions: ['nes', 'fds', 'unf', 'unif'], core: 'nestopia', package: 'libretro-nestopia' },
  { id: 'snes', name: 'SNES', extensions: ['sfc', 'smc', 'swc', 'fig'], core: 'snes9x', package: 'libretro-snes9x' },
  {
    id: 'genesis',
    name: 'Mega Drive',
    extensions: ['md', 'gen', 'smd', 'sms', 'gg', 'sg'],
    core: 'genesis_plus_gx',
    package: 'libretro-genesisplusgx',
  },
  { id: 'gba', name: 'Game Boy', extensions: ['gba', 'gb', 'gbc'], core: 'mgba', package: 'libretro-mgba' },
];

/** Extensions that could be any console (a zip, a raw dump): only used inside a folder named after one. */
const AMBIGUOUS = new Set(['zip', 'bin', 'rom']);

/** A game file bigger than this is not a 90s console game (and would take long to load): skipped. */
export const MAX_GAME_BYTES = 64 * 1024 * 1024;

/** Every package the consoles need, for the installer. */
export function gamePackages(): string[] {
  return [...new Set(SYSTEMS.map((s) => s.package))];
}

export function systemById(id: string): GameSystem | undefined {
  return SYSTEMS.find((s) => s.id === id);
}

/**
 * Which console a file (path relative to the games folder, "/"-separated) is for, or null to skip it. A folder named
 * after a console ("snes/", "Mega Drive/", "genesis/") decides for every file in it, which also makes zips and other
 * ambiguous files playable; elsewhere the extension decides.
 */
export function systemFor(relPath: string): GameSystem | null {
  const parts = relPath.split('/');
  const file = parts[parts.length - 1]!;
  if (file.startsWith('.')) return null;
  const dot = file.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = file.slice(dot + 1).toLowerCase();
  const byFolder = parts
    .slice(0, -1)
    .reverse()
    .map((folder) => folderSystem(folder))
    .find((s) => s !== null);
  if (byFolder && (byFolder.extensions.includes(ext) || AMBIGUOUS.has(ext))) return byFolder;
  if (byFolder) return null; // a cover, a manual or a save file in a console's folder
  return SYSTEMS.find((s) => s.extensions.includes(ext)) ?? null;
}

const FOLDER_ALIASES: Record<string, string> = {
  nes: 'nes',
  famicom: 'nes',
  snes: 'snes',
  'super nintendo': 'snes',
  'super famicom': 'snes',
  sfc: 'snes',
  genesis: 'genesis',
  megadrive: 'genesis',
  'mega drive': 'genesis',
  md: 'genesis',
  'master system': 'genesis',
  gba: 'gba',
  gb: 'gba',
  gbc: 'gba',
  gameboy: 'gba',
  'game boy': 'gba',
  'game boy advance': 'gba',
  'game boy color': 'gba',
};

function folderSystem(folder: string): GameSystem | null {
  const key = folder.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const id = FOLDER_ALIASES[key];
  return id ? (systemById(id) ?? null) : null;
}

/**
 * A readable title from a file name: "Super Mario World (USA) [!].sfc" → "Super Mario World",
 * "prince_of_persia.nes" → "Prince Of Persia", "Aladdin, The (Europe).md" → "The Aladdin".
 */
export function gameTitle(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '');
  let title = base
    .replace(/\s*[([{][^)\]}]*[)\]}]/g, ' ') // (USA), [!], {beta}
    .replace(/[_.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // "Legend of Zelda, The" → "The Legend of Zelda"
  const article = /^(.*), (The|A|An)$/i.exec(title);
  if (article) title = `${article[2]} ${article[1]}`;
  if (!title) return base;
  // All lower or all upper case (a file name typed quickly): capitalise each word.
  if (title === title.toLowerCase() || title === title.toUpperCase()) {
    title = title.toLowerCase().replace(/(^|\s)(\p{L})/gu, (_, s: string, c: string) => s + c.toUpperCase());
  }
  return title;
}

/** One game on the shelf, as the display gets it. */
export interface Game {
  id: string;
  title: string;
  system: string;
  systemName: string;
  /** Whether a cover picture was found next to the game (served at /api/games/<id>/cover.jpg). */
  cover: boolean;
}

/** What is playing right now, if anything. */
export interface GameSession {
  id: string;
  title: string;
  startedAt: string;
}

export interface GamesState {
  enabled: boolean;
  games: Game[];
  playing: GameSession | null;
  /** Why the last game ended on its own (the controller was switched off, it crashed), shown briefly on the shelf. */
  ended: { title: string; reason: GameEndReason; at: string } | null;
}

export type GameEndReason = 'quit' | 'no-controller' | 'idle' | 'crashed' | 'froze' | 'stopped';

/** Shelf order: by title, ignoring a leading "The", then by console. */
export function sortGames<T extends Pick<Game, 'title' | 'systemName'>>(games: T[]): T[] {
  const key = (t: string) => t.replace(/^the\s+/i, '').toLowerCase();
  return [...games].sort((a, b) => key(a.title).localeCompare(key(b.title)) || a.systemName.localeCompare(b.systemName));
}

/**
 * Moving the highlight on the shelf (a grid filled row by row): ◀ ▶ wrap to the row above or below, ▲ ▼ keep the
 * column, ▼ on the last full row lands on the last game. Returns the same index when there is nowhere to go.
 */
export function shelfMove(index: number, count: number, columns: number, dir: 'left' | 'right' | 'up' | 'down'): number {
  if (count <= 0) return 0;
  const i = Math.min(Math.max(index, 0), count - 1);
  switch (dir) {
    case 'left':
      return Math.max(0, i - 1);
    case 'right':
      return Math.min(count - 1, i + 1);
    case 'up':
      return i - columns >= 0 ? i - columns : i;
    case 'down':
      if (i + columns < count) return i + columns;
      // Into a shorter last row: the nearest game in it, if that row is below this one.
      return Math.floor(i / columns) < Math.floor((count - 1) / columns) ? count - 1 : i;
  }
}

/**
 * Ends a game whose players have gone: no controller connected for this long. An Xbox controller switches itself off
 * after 15 idle minutes, so this follows soon after; a PlayStation controller connected to a computer never does
 * (it stays on until its battery runs out), which is what GAME_IDLE_MS is for. The display then returns to the
 * calendar, and the game's resume point is saved.
 */
export const NO_CONTROLLER_GRACE_MS = 2 * 60_000;

/** Whether to end the game now, given when a controller was last seen connected. */
export function shouldEndForNoController(lastControllerAt: number, now: number, grace = NO_CONTROLLER_GRACE_MS): boolean {
  return now - lastControllerAt >= grace;
}

/** Ends a game nobody has pressed a button in for this long, controller connected or not. */
export const GAME_IDLE_MS = 20 * 60_000;

/** Whether to end the game now, given when a controller was last used. */
export function shouldEndForIdle(lastInputAt: number, now: number, idle = GAME_IDLE_MS): boolean {
  return now - lastInputAt >= idle;
}

/**
 * Ends a frozen game. RetroArch's main thread draws every frame (the game's, or its menu's), so a running game always
 * uses some CPU: 10–40% of a core on a Pi 4. One whose main thread has used less than GAME_HANG_CPU_MS in GAME_HANG_MS
 * is stuck, and pressing buttons on it never helps. Seen on a Pi 4 with a PAL NES game (Super Tilt Bro): a few
 * seconds in, RetroArch waited forever on the Wayland compositor from inside the emulated frame (vsync, sound driver
 * and input driver made no difference); the TV's sound then ran dry (an ALSA XRUN), a symptom, not the cause.
 * Button presses still count as someone playing, so without this a frozen game would hold the TV for good.
 */
export const GAME_HANG_MS = 15_000;
export const GAME_HANG_CPU_MS = 50;

/** Whether the game has frozen, given when its main thread last made progress (GAME_HANG_CPU_MS of CPU). */
export function shouldEndForHang(lastProgressAt: number, now: number, hang = GAME_HANG_MS): boolean {
  return now - lastProgressAt >= hang;
}
