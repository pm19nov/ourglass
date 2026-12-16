/**
 * Keeps a local copy of the shared album: downloads new photos, removes deleted ones,
 * and leaves everything already on disk untouched if iCloud can't be reached.
 */
import { readdir, rename, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { AlbumClient } from './icloud.js';
import type { ProcessedPhoto } from './process.js';

export interface StoredPhoto {
  id: string;
  width: number;
  height: number;
  takenAt: string | null;
  caption: string | null;
  focusX: number;
  focusY: number;
  /** Checksum of the iCloud size it was made from; if the album later offers a different one, it is fetched again. */
  source?: string;
}

/** Photo ids become file names and URLs, so only allow characters that are safe in a path. */
const SAFE_ID = /^[A-Za-z0-9-]{1,100}$/;

export const storedPhotosSchema: z.ZodType<StoredPhoto[]> = z.array(
  z.object({
    // Validated again when read back from disk: ids end up in URLs and CSS.
    id: z.string().regex(SAFE_ID),
    width: z.number(),
    height: z.number(),
    takenAt: z.string().nullable(),
    caption: z.string().nullable(),
    focusX: z.number(),
    focusY: z.number(),
    source: z.string().optional(),
  }),
);

const PHOTO_FILE = /^([A-Za-z0-9-]{1,100})(\.blur)?\.jpg$/;
/** Photos sent from a phone (server/src/phone/uploads.ts) share the folder; the album sync never removes them. */
export const UPLOAD_ID_PREFIX = 'u-';
export const MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024;

export const photoFile = (dir: string, id: string) => path.join(dir, `${id}.jpg`);
export const blurFile = (dir: string, id: string) => path.join(dir, `${id}.blur.jpg`);

async function writeAtomic(file: string, data: Buffer): Promise<void> {
  await writeFile(`${file}.tmp`, data);
  await rename(`${file}.tmp`, file);
}

export interface SyncDeps {
  client: AlbumClient;
  dir: string;
  previous: readonly StoredPhoto[];
  download: (url: string) => Promise<Buffer>;
  process: (input: Buffer) => Promise<ProcessedPhoto>;
  log?: (message: string, err?: unknown) => void;
}

async function exists(file: string): Promise<boolean> {
  try {
    return (await stat(file)).size > 0;
  } catch {
    return false;
  }
}

export async function syncAlbum({ client, dir, previous, download, process, log = () => {} }: SyncDeps): Promise<StoredPhoto[]> {
  const album = await client.getAlbum();
  await mkdir(dir, { recursive: true });

  const known = new Map(previous.map((p) => [p.id, p]));
  const result: StoredPhoto[] = [];
  const missing: typeof album.photos = [];

  for (const photo of album.photos) {
    if (!SAFE_ID.test(photo.guid)) {
      log(`photos: skipping photo with unexpected id ${JSON.stringify(photo.guid.slice(0, 40))}`);
      continue;
    }
    const have = known.get(photo.guid);
    const same = have?.source === photo.checksum;
    if (have && same && (await exists(photoFile(dir, photo.guid))) && (await exists(blurFile(dir, photo.guid)))) {
      // Captions can be edited after upload; keep metadata current without re-downloading.
      result.push({ ...have, caption: photo.caption, takenAt: photo.takenAt });
    } else {
      missing.push(photo);
    }
  }

  if (missing.length > 0) {
    const urls = await client.getAssetUrls(missing.map((p) => p.guid));
    // One at a time: gentle on the Pi's CPU and memory, and order doesn't matter.
    for (const photo of missing) {
      const url = urls.get(photo.checksum);
      if (!url) {
        log(`photos: no download URL for ${photo.guid}`);
        continue;
      }
      try {
        const processed = await process(await download(url));
        await writeAtomic(blurFile(dir, photo.guid), processed.blurred);
        await writeAtomic(photoFile(dir, photo.guid), processed.data);
        result.push({
          id: photo.guid,
          width: processed.width,
          height: processed.height,
          takenAt: photo.takenAt,
          caption: photo.caption,
          focusX: processed.focusX,
          focusY: processed.focusY,
          source: photo.checksum,
        });
      } catch (err) {
        log(`photos: could not fetch ${photo.guid}, will retry next sync`, err);
      }
    }
  }

  // Keep album order (newest additions first, as iCloud returns them).
  const order = new Map(album.photos.map((p, i) => [p.guid, i]));
  result.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  // Remove photos that were deleted from the album, plus leftovers from interrupted writes.
  const keep = new Set(result.map((p) => p.id));
  for (const name of await readdir(dir)) {
    const match = PHOTO_FILE.exec(name);
    if ((match && !keep.has(match[1]!) && !match[1]!.startsWith(UPLOAD_ID_PREFIX)) || name.endsWith('.jpg.tmp')) {
      await rm(path.join(dir, name), { force: true });
    }
  }

  return result;
}

export async function downloadImage(url: string, fetchImpl: typeof fetch = fetch): Promise<Buffer> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`download responded ${res.status}`);
  const type = res.headers.get('content-type') ?? '';
  if (!type.startsWith('image/')) throw new Error(`unexpected content type ${type}`);
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_DOWNLOAD_BYTES) throw new Error(`photo too large (${declared} bytes)`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_DOWNLOAD_BYTES) throw new Error(`photo too large (${data.length} bytes)`);
  return data;
}
