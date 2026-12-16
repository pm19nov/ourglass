import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AccessVerifier } from '../server/src/phone/access.js';

const TEAM = 'family.cloudflareaccess.com';
const AUD = 'a'.repeat(64);
const NOW = Date.parse('2026-12-16T10:00:00Z');

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const good = pair();
const other = pair();

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

function token(claims: Record<string, unknown>, opts: { key?: KeyObject; kid?: string; alg?: string } = {}): string {
  const head = b64({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' });
  const body = b64({ iss: `https://${TEAM}`, aud: [AUD], exp: NOW / 1000 + 600, email: 'asha@example.com', ...claims });
  const sig = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), opts.key ?? good.privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}

function verifier(now = () => NOW) {
  const jwk = { ...good.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    expect(String(url)).toBe(`https://${TEAM}/cdn-cgi/access/certs`);
    return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  });
  return { v: new AccessVerifier({ teamDomain: TEAM, aud: AUD, fetchImpl: fetchImpl as typeof fetch, now }), fetchImpl };
}

describe('AccessVerifier', () => {
  it('accepts a token Cloudflare signed for this application', async () => {
    const { v } = verifier();
    expect(await v.verify(token({}))).toEqual({ who: 'asha@example.com' });
    expect(await v.verify(token({ aud: AUD, email: undefined, common_name: 'siri-token' }))).toEqual({ who: 'siri-token' });
  });

  it('refuses forged, expired, early, foreign and malformed tokens', async () => {
    const { v } = verifier();
    expect(await v.verify(undefined)).toBeNull();
    expect(await v.verify('not.a.token')).toBeNull();
    expect(await v.verify('a.b')).toBeNull();
    expect(await v.verify(token({}, { key: other.privateKey }))).toBeNull();
    expect(await v.verify(token({ exp: NOW / 1000 - 120 }))).toBeNull();
    expect(await v.verify(token({ nbf: NOW / 1000 + 120 }))).toBeNull();
    expect(await v.verify(token({ aud: ['someone-else'] }))).toBeNull();
    expect(await v.verify(token({ iss: 'https://evil.cloudflareaccess.com' }))).toBeNull();
    expect(await v.verify(token({}, { alg: 'none' }))).toBeNull();
    expect(await v.verify(token({}, { alg: 'HS256' }))).toBeNull();
    expect(await v.verify(token({}, { kid: 'unknown' }))).toBeNull();
    const t = token({});
    expect(await v.verify(t.replace(/\.[^.]+\./, `.${b64({ iss: `https://${TEAM}`, aud: AUD, exp: 9e9, email: 'x' })}.`))).toBeNull();
  });

  it('allows a minute of clock skew', async () => {
    const { v } = verifier();
    expect(await v.verify(token({ exp: NOW / 1000 - 30 }))).not.toBeNull();
  });

  it('caches the keys, and fetches again (at most once a minute) for a key it hasn’t seen', async () => {
    let now = NOW;
    const { v, fetchImpl } = verifier(() => now);
    await v.verify(token({}));
    await v.verify(token({}));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await v.verify(token({}, { kid: 'rotated' }));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now += 61_000;
    await v.verify(token({}, { kid: 'rotated' }));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('keeps the keys it had when Cloudflare can’t be reached', async () => {
    let now = NOW;
    const jwk = { ...good.publicKey.export({ format: 'jwk' }), kid: 'k1' };
    let up = true;
    const log = vi.fn();
    const fetchImpl = (async () =>
      up ? new Response(JSON.stringify({ keys: [jwk] })) : new Response('down', { status: 502 })) as unknown as typeof fetch;
    const v = new AccessVerifier({ teamDomain: TEAM, aud: AUD, fetchImpl, now: () => now, log });
    expect(await v.verify(token({ exp: NOW / 1000 + 10_000 }))).not.toBeNull();
    up = false;
    now += 2 * 60 * 60_000;
    expect(await v.verify(token({ exp: NOW / 1000 + 10_000 }))).not.toBeNull();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('502'));
  });
});
