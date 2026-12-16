/**
 * Paired phones and pairing codes.
 *
 * - A **pairing code** (128 bits, single use, short-lived) comes from the TV's QR code or from an invite made on a
 *   grown-up's phone. Redeeming it creates a device.
 * - A **device key** (256 bits) is given to the phone once, in an HttpOnly cookie (or shown once, for a Siri
 *   shortcut). Only its SHA-256 is stored, so the file on disk can't be used to pose as a phone.
 * - devices.json is written atomically and readable by the owner only. Keys never appear in logs.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { type Role, ROLES } from '../../../shared/phone.js';
import { PEOPLE, type Person } from '../../../shared/types.js';

export interface PushSubscriptionData {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface NotifyPrefs {
  events: boolean;
  lists: boolean;
  tv: boolean;
}

export interface Device {
  id: string;
  name: string;
  person: Person;
  role: Role;
  keyHash: string;
  createdAt: string;
  lastSeenAt: string | null;
  /** Guests expire; everyone else stays until unpaired. */
  expiresAt: string | null;
  push: PushSubscriptionData | null;
  notify: NotifyPrefs;
}

const deviceSchema = z.object({
  id: z.string().uuid(),
  name: z.string().max(60),
  person: z.enum(PEOPLE as [Person, ...Person[]]),
  role: z.enum(ROLES as [Role, ...Role[]]),
  keyHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  push: z
    .object({ endpoint: z.string().url(), keys: z.object({ p256dh: z.string(), auth: z.string() }) })
    .nullable()
    .default(null),
  notify: z.object({ events: z.boolean(), lists: z.boolean(), tv: z.boolean() }).default({ events: true, lists: true, tv: true }),
});
const fileSchema = z.object({ version: z.literal(1), devices: z.array(deviceSchema) });

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');
/** Device keys: 256 random bits, URL-safe. */
export const newKey = () => randomBytes(32).toString('base64url');
/** Pairing codes: 128 random bits, URL-safe. */
export const newCode = () => randomBytes(16).toString('base64url');

export const GUEST_HOURS = 2;
/** At most this many paired devices: plenty for a family, and a ceiling if something goes wrong. */
export const MAX_DEVICES = 40;
/** lastSeenAt is written at most this often per device (a phone polls every few seconds). */
const SEEN_WRITE_MS = 10 * 60_000;

export class DeviceStore {
  private devices = new Map<string, Device>();
  private byHash = new Map<string, Device>();
  private loaded = false;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    let raw: string;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    const parsed = fileSchema.safeParse(JSON.parse(raw));
    // A damaged file must not let anyone in, nor be overwritten: refuse to start the phone app, and say why.
    if (!parsed.success) throw new Error(`phone: ${path.basename(this.file)} is damaged; move it aside to pair phones again`);
    for (const d of parsed.data.devices) this.index(d);
  }

  private index(d: Device): void {
    this.devices.set(d.id, d);
    this.byHash.set(d.keyHash, d);
  }

  list(): Device[] {
    return [...this.devices.values()].filter((d) => !this.expired(d)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  get(id: string): Device | null {
    const d = this.devices.get(id);
    return d && !this.expired(d) ? d : null;
  }

  private expired(d: Device): boolean {
    return d.expiresAt !== null && Date.parse(d.expiresAt) <= this.now();
  }

  /** The device holding this key, or null (unknown, removed or expired). */
  authenticate(key: string | undefined | null): Device | null {
    if (!key || key.length < 40 || key.length > 64) return null;
    const d = this.byHash.get(hashKey(key));
    if (!d || this.expired(d)) return null;
    const seen = d.lastSeenAt ? Date.parse(d.lastSeenAt) : 0;
    if (this.now() - seen > SEEN_WRITE_MS) {
      d.lastSeenAt = new Date(this.now()).toISOString();
      void this.save().catch(() => {});
    }
    return d;
  }

  async create(spec: { name: string; person: Person; role: Role }): Promise<{ device: Device; key: string }> {
    this.prune();
    if (this.devices.size >= MAX_DEVICES) throw new Error('too many paired devices: remove one first');
    const key = newKey();
    const at = new Date(this.now());
    const device: Device = {
      id: randomUUID(),
      name: spec.name.trim().slice(0, 40) || 'A phone',
      person: spec.person,
      role: spec.role,
      keyHash: hashKey(key),
      createdAt: at.toISOString(),
      lastSeenAt: at.toISOString(),
      expiresAt: spec.role === 'guest' ? new Date(at.getTime() + GUEST_HOURS * 3_600_000).toISOString() : null,
      push: null,
      notify: { events: true, lists: true, tv: spec.role === 'grown-up' },
    };
    this.index(device);
    await this.save();
    return { device, key };
  }

  async update(id: string, patch: Partial<Pick<Device, 'name' | 'person' | 'push' | 'notify'>>): Promise<Device | null> {
    const d = this.get(id);
    if (!d) return null;
    if (patch.name !== undefined) d.name = patch.name.trim().slice(0, 40) || d.name;
    if (patch.person !== undefined) d.person = patch.person;
    if (patch.push !== undefined) d.push = patch.push;
    if (patch.notify !== undefined) d.notify = patch.notify;
    await this.save();
    return d;
  }

  async remove(id: string): Promise<boolean> {
    const d = this.devices.get(id);
    if (!d) return false;
    this.devices.delete(id);
    this.byHash.delete(d.keyHash);
    await this.save();
    return true;
  }

  /** Drops expired guests from memory (they are already refused). */
  private prune(): void {
    for (const d of [...this.devices.values()]) {
      if (this.expired(d)) {
        this.devices.delete(d.id);
        this.byHash.delete(d.keyHash);
      }
    }
  }

  /** Resolves once every write so far is on disk. */
  settled(): Promise<void> {
    return this.writing.catch(() => {});
  }

  /** Atomic (temp file + rename), owner-only, one write at a time. */
  private save(): Promise<void> {
    const body = JSON.stringify({ version: 1, devices: [...this.devices.values()] }, null, 2);
    this.writing = this.writing.then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, body, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, this.file);
    });
    return this.writing;
  }
}

export interface PairingSpec {
  /** Who made it: 'tv' (the QR code on the screen) or the inviting device's id. */
  from: 'tv' | string;
  role: Role;
  expiresAt: number;
}

/**
 * One-time pairing codes. In memory only: a restart simply ends them (the TV shows a new one on request).
 * The TV has at most one code at a time.
 */
export class PairingCodes {
  private codes = new Map<string, PairingSpec>();
  private tvCode: string | null = null;
  private failures: number[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  issue(spec: Omit<PairingSpec, 'expiresAt'>, ttlMs: number): { code: string; expiresAt: number } {
    this.sweep();
    if (spec.from === 'tv' && this.tvCode) this.codes.delete(this.tvCode);
    if (this.codes.size >= 50) throw new Error('too many open invites');
    const code = newCode();
    const expiresAt = this.now() + ttlMs;
    this.codes.set(code, { ...spec, expiresAt });
    if (spec.from === 'tv') this.tvCode = code;
    return { code, expiresAt };
  }

  /** The TV's current code (for its QR card), if still valid. */
  tv(): { code: string; expiresAt: number } | null {
    this.sweep();
    const spec = this.tvCode ? this.codes.get(this.tvCode) : undefined;
    return spec && this.tvCode ? { code: this.tvCode, expiresAt: spec.expiresAt } : null;
  }

  cancelTv(): void {
    if (this.tvCode) this.codes.delete(this.tvCode);
    this.tvCode = null;
  }

  /** Whether a code is valid, without using it up (the welcome screen shows the family's names first). */
  peek(code: unknown): PairingSpec | null {
    this.sweep();
    const t = this.now();
    this.failures = this.failures.filter((f) => t - f < 10 * 60_000);
    if (this.failures.length >= 20) return null;
    const spec = typeof code === 'string' ? this.codes.get(code) : undefined;
    if (!spec) this.failures.push(t);
    return spec ?? null;
  }

  /**
   * Uses up a code. Null when unknown or expired. Too many wrong codes in a row (20 in 10 minutes) refuse every
   * code for a while: codes are unguessable anyway, this just keeps a script from trying.
   */
  redeem(code: unknown): PairingSpec | null {
    this.sweep();
    const t = this.now();
    this.failures = this.failures.filter((f) => t - f < 10 * 60_000);
    if (this.failures.length >= 20) return null;
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{20,30}$/.test(code)) {
      this.failures.push(t);
      return null;
    }
    const spec = this.codes.get(code);
    if (!spec) {
      this.failures.push(t);
      return null;
    }
    this.codes.delete(code);
    if (code === this.tvCode) this.tvCode = null;
    return spec;
  }

  private sweep(): void {
    const t = this.now();
    for (const [code, spec] of this.codes) {
      if (spec.expiresAt <= t) {
        this.codes.delete(code);
        if (code === this.tvCode) this.tvCode = null;
      }
    }
  }
}
