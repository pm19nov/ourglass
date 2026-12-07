/**
 * The games on the shelf: every game file in the games folder (GAMES_DIR), with its cover if there is one.
 *
 * The folder is scanned again only when something in it changed (the folders' modification times), and at most every
 * few seconds, so asking for the shelf is cheap however many games there are. Covers are resized once, on first use,
 * into small JPEGs in Ourglass's data folder, like photos: the display never decodes a big image.
 *
 * A cover is a picture next to the game with the same name ("Super Mario World (USA).png" beside
 * "Super Mario World (USA).sfc"), or in a "covers" folder beside it.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { type Game, gameTitle, MAX_GAME_BYTES, sortGames, systemFor } from '../../../shared/games.js';

/** A game as the server knows it: what the display sees, plus where its files are. */
export interface StoredGame extends Game {
  /** Absolute path of the game file. */
  file: string;
  /** Absolute path of its cover picture, if any. */
  coverFile: string | null;
}

const COVER_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'];
/** Deep enough for "games/snes/Mario/…", shallow enough that a stray link to / can't make a scan crawl the disk. */
const MAX_DEPTH = 4;
/** More files than any family shelf; a folder pointed at the wrong place stops here instead of scanning everything. */
const MAX_FILES = 20_000;
/** Covers are shown about 300 px wide on a 1080p screen. */
const COVER_WIDTH = 360;
const COVER_HEIGHT = 480;

export interface LibraryOptions {
  dir: string;
  /** Where resized covers are kept. */
  cacheDir: string;
  /** Don't look at the folder again sooner than this. */
  minScanGapMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export class GameLibrary {
  private games: StoredGame[] = [];
  private byId = new Map<string, StoredGame>();
  /** Folder modification times at the last scan: unchanged means nothing was added, removed or renamed. */
  private signature = '';
  private lastCheck = -Infinity;
  private scanning: Promise<StoredGame[]> | null = null;

  constructor(private readonly opts: LibraryOptions) {}

  /** The shelf, rescanned if the folder changed. Never throws: a missing folder is an empty shelf. */
  async list(): Promise<StoredGame[]> {
    const now = this.opts.now?.() ?? Date.now();
    if (now - this.lastCheck < (this.opts.minScanGapMs ?? 5_000)) return this.games;
    this.lastCheck = now;
    // One scan at a time, shared by everyone asking.
    this.scanning ??= this.refresh().finally(() => (this.scanning = null));
    return this.scanning;
  }

  async get(id: string): Promise<StoredGame | undefined> {
    await this.list();
    return this.byId.get(id);
  }

  private async refresh(): Promise<StoredGame[]> {
    try {
      const signature = await folderSignature(this.opts.dir);
      if (signature === this.signature) return this.games;
      const games = await scan(this.opts.dir);
      this.games = games;
      this.byId = new Map(games.map((g) => [g.id, g]));
      this.signature = signature;
      this.opts.log?.(`games: ${games.length} on the shelf`);
    } catch (err) {
      this.opts.log?.(`games: could not read ${this.opts.dir}: ${(err as Error).message}`);
    }
    return this.games;
  }

  /**
   * The game's cover as a small JPEG, made on first use and kept (named by the source's size and time, so a replaced
   * picture is made again). Null when it has none or it can't be read.
   */
  async cover(game: StoredGame): Promise<string | null> {
    if (!game.coverFile) return null;
    try {
      const s = await stat(game.coverFile);
      const key = createHash('sha1').update(`${game.coverFile}|${s.size}|${s.mtimeMs}`).digest('hex').slice(0, 16);
      const out = path.join(this.opts.cacheDir, `${game.id}-${key}.jpg`);
      if (await exists(out)) return out;
      await mkdir(this.opts.cacheDir, { recursive: true });
      const data = await sharp(game.coverFile, { failOn: 'error', limitInputPixels: 40_000_000 })
        .rotate()
        .resize({ width: COVER_WIDTH, height: COVER_HEIGHT, fit: 'cover', position: 'attention' })
        .jpeg({ quality: 80, mozjpeg: true })
        .toBuffer();
      // Atomically, so a half-written cover is never served.
      const tmp = `${out}.${process.pid}.tmp`;
      await writeFile(tmp, data);
      await rename(tmp, out);
      return out;
    } catch (err) {
      this.opts.log?.(`games: cover for "${game.title}" could not be made: ${(err as Error).message}`);
      return null;
    }
  }
}

/** A stable id from the game's place in the folder: the same game keeps its id (and its resume point) across scans. */
export function gameId(relPath: string): string {
  return createHash('sha1').update(relPath).digest('hex').slice(0, 12);
}

/** The modification times of the folder and its sub-folders: they change whenever a file is added, removed or renamed. */
async function folderSignature(dir: string): Promise<string> {
  const parts: string[] = [];
  const walk = async (d: string, depth: number) => {
    let s;
    try {
      s = await stat(d);
    } catch {
      return;
    }
    parts.push(`${d}:${s.mtimeMs}`);
    if (depth >= MAX_DEPTH || parts.length > MAX_FILES) return;
    const entries = await readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.')) await walk(path.join(d, e.name), depth + 1);
  };
  await walk(dir, 0);
  return parts.join('\n');
}

async function scan(dir: string): Promise<StoredGame[]> {
  const files: string[] = []; // relative, "/"-separated
  const walk = async (rel: string, depth: number) => {
    const entries = await readdir(path.join(dir, rel), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.name.startsWith('.') || files.length >= MAX_FILES) continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(child, depth + 1);
      } else if (e.isFile()) files.push(child);
    }
  };
  await walk('', 0);

  const lower = new Map(files.map((f) => [f.toLowerCase(), f]));
  const games: StoredGame[] = [];
  for (const rel of files) {
    const system = systemFor(rel);
    if (!system) continue;
    const abs = path.join(dir, rel);
    const size = await stat(abs).then(
      (s) => s.size,
      () => -1,
    );
    if (size <= 0 || size > MAX_GAME_BYTES) continue;
    const coverRel = findCover(rel, lower);
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    games.push({
      id: gameId(rel),
      title: gameTitle(name),
      system: system.id,
      systemName: system.name,
      cover: coverRel !== null,
      file: abs,
      coverFile: coverRel ? path.join(dir, coverRel) : null,
    });
  }
  return sortGames(games);
}

/** "snes/Mario.sfc" → "snes/Mario.png" or "snes/covers/Mario.jpg", matched without regard to case. */
function findCover(rel: string, files: Map<string, string>): string | null {
  const slash = rel.lastIndexOf('/');
  const folder = slash >= 0 ? rel.slice(0, slash + 1) : '';
  const base = rel.slice(slash + 1).replace(/\.[^.]+$/, '');
  for (const where of [folder, `${folder}covers/`]) {
    for (const ext of COVER_EXTENSIONS) {
      const hit = files.get(`${where}${base}.${ext}`.toLowerCase());
      if (hit) return hit;
    }
  }
  return null;
}

async function exists(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}
