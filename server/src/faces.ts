/**
 * Faces: one small round photo per person, shown on the TV beside what's theirs (lists, the Family screen, toasts).
 *
 * Set from a grown-up's phone (Family → The people). The photo is cropped to a square around its most interesting
 * part (sharp's attention strategy favours skin tones, so usually the face), 320 px, metadata stripped (GPS included),
 * and stored as `<faces dir>/<person>.jpg`. The display gets each face's URL with a version, so a new one shows at
 * once and an old one can be cached for good.
 */
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { PEOPLE, type Person } from '../../shared/types.js';
import { MAX_INPUT_PIXELS } from './photos/process.js';

export const FACE_SIZE = 320;

/** The people who can have a face: everyone but the household as a whole. */
export const FACE_PEOPLE: readonly Person[] = PEOPLE.filter((p) => p !== 'family');

export class FaceStore {
  /** Person → version (the file's modification time); absent = no face. */
  private versions = new Map<Person, number>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(readonly dir: string) {}

  async load(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    for (const name of await readdir(this.dir).catch(() => [] as string[])) {
      const person = name.replace(/\.jpg$/, '') as Person;
      if (!FACE_PEOPLE.includes(person) || !name.endsWith('.jpg')) continue;
      const st = await stat(path.join(this.dir, name)).catch(() => null);
      if (st?.isFile() && st.size > 0) this.versions.set(person, Math.round(st.mtimeMs));
    }
  }

  /** The URL the display uses, or undefined without a face. */
  url(person: Person): string | undefined {
    const v = this.versions.get(person);
    return v === undefined ? undefined : `/faces/${person}.jpg?v=${v}`;
  }

  /** Crops and stores a new face. Throws (without storing anything) on a photo sharp can't read. */
  set(person: Person, input: Buffer): Promise<void> {
    if (!FACE_PEOPLE.includes(person)) return Promise.reject(new Error('no such person'));
    return this.queue(async () => {
      const data = await sharp(input, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize(FACE_SIZE, FACE_SIZE, { fit: 'cover', position: sharp.strategy.attention })
        .jpeg({ quality: 84, mozjpeg: true })
        .toBuffer();
      await mkdir(this.dir, { recursive: true });
      const file = path.join(this.dir, `${person}.jpg`);
      await writeFile(`${file}.tmp`, data);
      await rename(`${file}.tmp`, file);
      this.versions.set(person, Math.round((await stat(file)).mtimeMs));
    });
  }

  remove(person: Person): Promise<void> {
    return this.queue(async () => {
      await rm(path.join(this.dir, `${person}.jpg`), { force: true });
      this.versions.delete(person);
    });
  }

  /** One photo at a time: the Pi shares its CPU with the TV. */
  private queue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work);
    this.chain = run.catch(() => {});
    return run;
  }
}
