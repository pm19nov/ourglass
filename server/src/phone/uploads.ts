/**
 * Photos sent from phones, and photos hidden from the TV.
 *
 * An upload is processed exactly like an album photo (processPhoto: EXIF rotation applied, fitted within 1920 px,
 * **all metadata stripped, GPS included**, plus the blurred copy) and stored next to them in the photos folder as
 * `u-<random>.jpg`, which the album sync never removes. The list of uploads and the hidden set live in small JSON
 * files in the phone folder. One photo is processed at a time: the Pi shares its CPU with the TV.
 */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { blurFile, photoFile, type StoredPhoto, UPLOAD_ID_PREFIX } from '../photos/library.js';
import type { ProcessedPhoto } from '../photos/process.js';

export interface Upload extends StoredPhoto {
  /** Who sent it (the person's display name at the time). */
  by: string;
  addedAt: string;
}

const uploadSchema = z.object({
  id: z.string().regex(/^u-[A-Za-z0-9]{16,40}$/),
  width: z.number(),
  height: z.number(),
  takenAt: z.string().nullable(),
  caption: z.string().nullable(),
  focusX: z.number(),
  focusY: z.number(),
  by: z.string().max(60),
  addedAt: z.string(),
});
const stateSchema = z.object({ uploads: z.array(uploadSchema), hidden: z.array(z.string().max(120)) });

/** Upper bound on phone photos kept: about 250 MB on the SD card at ~0.5 MB each (with blurred copies). */
export const MAX_UPLOADS = 500;

export class UploadStore {
  private uploads: Upload[] = [];
  private hidden = new Set<string>();
  private loaded = false;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly opts: {
      /** The photos folder (served at /photos/). */
      photosDir: string;
      /** State file (uploads.json) in the phone folder. */
      stateFile: string;
      process: (input: Buffer) => Promise<ProcessedPhoto>;
      now?: () => number;
    },
  ) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const state = stateSchema.parse(JSON.parse(await readFile(this.opts.stateFile, 'utf8')));
      this.uploads = state.uploads;
      this.hidden = new Set(state.hidden);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  /** Newest first. */
  list(): Upload[] {
    return [...this.uploads];
  }

  isHidden(id: string): boolean {
    return this.hidden.has(id);
  }

  hiddenIds(): ReadonlySet<string> {
    return this.hidden;
  }

  /** Processes and stores one photo. Throws for anything that isn't a readable image. */
  add(input: Buffer, by: string): Promise<Upload> {
    return this.serial(async () => {
      if (this.uploads.length >= MAX_UPLOADS) throw new TooManyUploadsError();
      const processed = await this.opts.process(input);
      const id = `${UPLOAD_ID_PREFIX}${randomBytes(12).toString('hex')}`;
      await mkdir(this.opts.photosDir, { recursive: true });
      await writeAtomic(blurFile(this.opts.photosDir, id), processed.blurred);
      await writeAtomic(photoFile(this.opts.photosDir, id), processed.data);
      const upload: Upload = {
        id,
        width: processed.width,
        height: processed.height,
        takenAt: null,
        caption: null,
        focusX: processed.focusX,
        focusY: processed.focusY,
        by: by.slice(0, 60),
        addedAt: new Date((this.opts.now ?? Date.now)()).toISOString(),
      };
      this.uploads.unshift(upload);
      await this.persist();
      return upload;
    });
  }

  /** Deletes a phone photo (files and all). False if there is no such upload. */
  remove(id: string): Promise<boolean> {
    return this.serial(async () => {
      const i = this.uploads.findIndex((u) => u.id === id);
      if (i < 0) return false;
      this.uploads.splice(i, 1);
      this.hidden.delete(id);
      await this.persist();
      await rm(photoFile(this.opts.photosDir, id), { force: true });
      await rm(blurFile(this.opts.photosDir, id), { force: true });
      return true;
    });
  }

  /** Hides (or shows again) any photo, album photos included. */
  setHidden(id: string, hidden: boolean): Promise<void> {
    return this.serial(async () => {
      if (hidden) this.hidden.add(id);
      else this.hidden.delete(id);
      await this.persist();
    });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn);
    this.chain = run.catch(() => {});
    return run;
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.opts.stateFile), { recursive: true, mode: 0o700 });
    const tmp = `${this.opts.stateFile}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ uploads: this.uploads, hidden: [...this.hidden] }), { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, this.opts.stateFile);
  }
}

async function writeAtomic(file: string, data: Buffer): Promise<void> {
  await writeFile(`${file}.tmp`, data);
  await rename(`${file}.tmp`, file);
}

export class TooManyUploadsError extends Error {
  constructor() {
    super(`There are already ${MAX_UPLOADS} photos from phones. Delete a few first.`);
    this.name = 'TooManyUploadsError';
  }
}
