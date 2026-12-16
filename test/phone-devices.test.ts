import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DeviceStore, GUEST_HOURS, hashKey, MAX_DEVICES, PairingCodes } from '../server/src/phone/devices.js';

let dir: string;
let file: string;
let now: number;
const clock = () => now;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'og-devices-'));
  file = path.join(dir, 'phone', 'devices.json');
  now = Date.parse('2026-12-16T10:00:00Z');
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('DeviceStore', () => {
  it('gives each phone a 256-bit key once and stores only its hash, owner-only', async () => {
    const store = new DeviceStore(file, clock);
    await store.load();
    const { device, key } = await store.create({ name: 'Asha’s iPhone', person: 'you', role: 'grown-up' });
    expect(Buffer.from(key, 'base64url')).toHaveLength(32);
    expect(device.keyHash).toBe(hashKey(key));

    const text = await readFile(file, 'utf8');
    expect(text).not.toContain(key);
    expect(text).toContain(device.keyHash);
    expect((await stat(file)).mode & 0o777).toBe(0o600);

    expect(store.authenticate(key)?.id).toBe(device.id);
    expect(store.authenticate(key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A'))).toBeNull();
    expect(store.authenticate('')).toBeNull();
    expect(store.authenticate(undefined)).toBeNull();
    expect(store.authenticate('x'.repeat(500))).toBeNull();
  });

  it('survives a restart', async () => {
    const a = new DeviceStore(file, clock);
    await a.load();
    const { key } = await a.create({ name: 'Kitchen iPad', person: 'family', role: 'kid' });
    const b = new DeviceStore(file, clock);
    await b.load();
    expect(b.authenticate(key)).toMatchObject({ name: 'Kitchen iPad', person: 'family', role: 'kid' });
  });

  it('refuses a damaged file rather than letting anyone in or overwriting it', async () => {
    await new DeviceStore(file, clock).load();
    await writeFile(path.join(dir, 'devices.json'), '{"version":1,"devices":[{"id":"nope"}]}');
    await expect(new DeviceStore(path.join(dir, 'devices.json'), clock).load()).rejects.toThrow(/damaged/);
  });

  it('lets guests in for two hours only', async () => {
    const store = new DeviceStore(file, clock);
    await store.load();
    const { device, key } = await store.create({ name: 'Grandma', person: 'family', role: 'guest' });
    expect(Date.parse(device.expiresAt!) - now).toBe(GUEST_HOURS * 3_600_000);
    now += GUEST_HOURS * 3_600_000 - 1;
    expect(store.authenticate(key)).not.toBeNull();
    now += 1;
    expect(store.authenticate(key)).toBeNull();
    expect(store.list()).toHaveLength(0);
    await store.settled();
  });

  it('unpairs, renames, and caps the number of phones', async () => {
    const store = new DeviceStore(file, clock);
    await store.load();
    const { device, key } = await store.create({ name: '  ', person: 'you', role: 'grown-up' });
    expect(device.name).toBe('A phone');
    expect((await store.update(device.id, { name: 'Work phone', person: 'partner' }))?.person).toBe('partner');
    expect(await store.remove(device.id)).toBe(true);
    expect(store.authenticate(key)).toBeNull();
    expect(await store.remove(device.id)).toBe(false);

    for (let i = 0; i < MAX_DEVICES; i++) await store.create({ name: `p${i}`, person: 'you', role: 'kid' });
    await expect(store.create({ name: 'one more', person: 'you', role: 'kid' })).rejects.toThrow(/too many/);
  });

  it('notes when a phone was last seen, without writing on every request', async () => {
    const store = new DeviceStore(file, clock);
    await store.load();
    const { device, key } = await store.create({ name: 'p', person: 'you', role: 'kid' });
    const first = device.lastSeenAt;
    now += 60_000;
    store.authenticate(key);
    expect(device.lastSeenAt).toBe(first);
    now += 10 * 60_000;
    store.authenticate(key);
    expect(device.lastSeenAt).toBe(new Date(now).toISOString());
    await store.settled();
  });
});

describe('PairingCodes', () => {
  it('codes are 128-bit, single use, and expire', () => {
    const codes = new PairingCodes(clock);
    const { code } = codes.issue({ from: 'tv', role: 'grown-up' }, 60_000);
    expect(Buffer.from(code, 'base64url')).toHaveLength(16);
    expect(codes.peek(code)?.role).toBe('grown-up');
    expect(codes.redeem(code)?.from).toBe('tv');
    expect(codes.redeem(code)).toBeNull();
    expect(codes.tv()).toBeNull();

    const late = codes.issue({ from: 'device-1', role: 'kid' }, 60_000);
    now += 60_000;
    expect(codes.redeem(late.code)).toBeNull();
  });

  it('the TV holds one code at a time, and can cancel it', () => {
    const codes = new PairingCodes(clock);
    const a = codes.issue({ from: 'tv', role: 'grown-up' }, 60_000);
    const b = codes.issue({ from: 'tv', role: 'grown-up' }, 60_000);
    expect(codes.tv()?.code).toBe(b.code);
    expect(codes.peek(a.code)).toBeNull();
    codes.cancelTv();
    expect(codes.tv()).toBeNull();
    expect(codes.redeem(b.code)).toBeNull();
  });

  it('after 20 wrong codes in ten minutes, refuses even a right one for a while', () => {
    const codes = new PairingCodes(clock);
    const { code } = codes.issue({ from: 'device-1', role: 'kid' }, 60 * 60_000);
    for (let i = 0; i < 20; i++) expect(codes.redeem(`wrong${'a'.repeat(20)}${i}`)).toBeNull();
    expect(codes.redeem(code)).toBeNull();
    expect(codes.peek(code)).toBeNull();
    now += 10 * 60_000 + 1;
    expect(codes.redeem(code)?.role).toBe('kid');
  });

  it('rejects malformed codes without a lookup', () => {
    const codes = new PairingCodes(clock);
    expect(codes.redeem(42)).toBeNull();
    expect(codes.redeem('../../etc/passwd')).toBeNull();
    expect(codes.redeem({})).toBeNull();
  });
});
