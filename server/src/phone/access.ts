/**
 * Cloudflare Access, checked again on the Pi.
 *
 * With PHONE_URL behind Cloudflare Access, Cloudflare only forwards a request after the person signed in, and adds
 * a signed token (`Cf-Access-Jwt-Assertion`). We verify that token ourselves: signature (RS256, the team's public
 * keys), issuer, audience (this Access application) and expiry. So a request that reached the phone listener some
 * other way, or a misconfigured tunnel, still gets nothing.
 *
 * Keys come from https://<team>.cloudflareaccess.com/cdn-cgi/access/certs, cached for an hour and fetched again when
 * a token names a key we don't have (Cloudflare rotates them), at most once a minute.
 */
import { createPublicKey, type JsonWebKeyInput, type KeyObject, verify } from 'node:crypto';
import { z } from 'zod';

const certsSchema = z.object({
  keys: z.array(z.object({ kid: z.string(), kty: z.string(), alg: z.string().optional(), n: z.string(), e: z.string() }).passthrough()),
});
const headerSchema = z.object({ alg: z.literal('RS256'), kid: z.string() });
const claimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  nbf: z.number().optional(),
  iat: z.number().optional(),
  email: z.string().optional(),
  sub: z.string().optional(),
  common_name: z.string().optional(),
});

export interface AccessIdentity {
  /** The person's email, or the service token's name (Siri shortcuts). */
  who: string;
}

const KEYS_TTL_MS = 60 * 60_000;
const REFETCH_MIN_MS = 60_000;
/** Clock skew allowed between Cloudflare and the Pi. */
const SKEW_S = 60;

const b64 = (s: string) => Buffer.from(s, 'base64url');

export class AccessVerifier {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private fetching: Promise<void> | null = null;

  constructor(
    private readonly opts: {
      teamDomain: string;
      aud: string;
      fetchImpl?: typeof fetch;
      now?: () => number;
      log?: (msg: string) => void;
    },
  ) {}

  private get now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** The signed-in identity, or null when the token is missing, forged, expired or for another application. */
  async verify(token: string | undefined): Promise<AccessIdentity | null> {
    if (!token || token.length > 8192) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [h, p, s] = parts as [string, string, string];
    let header: z.infer<typeof headerSchema>;
    let claims: z.infer<typeof claimsSchema>;
    try {
      header = headerSchema.parse(JSON.parse(b64(h).toString('utf8')));
      claims = claimsSchema.parse(JSON.parse(b64(p).toString('utf8')));
    } catch {
      return null;
    }
    const key = await this.key(header.kid);
    if (!key) return null;
    if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, b64(s))) return null;

    const nowS = this.now / 1000;
    if (claims.iss !== `https://${this.opts.teamDomain}`) return null;
    const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!auds.includes(this.opts.aud)) return null;
    if (claims.exp + SKEW_S < nowS) return null;
    if (claims.nbf !== undefined && claims.nbf - SKEW_S > nowS) return null;
    return { who: claims.email ?? claims.common_name ?? claims.sub ?? 'unknown' };
  }

  private async key(kid: string): Promise<KeyObject | null> {
    const stale = this.now - this.fetchedAt > KEYS_TTL_MS;
    const unknown = !this.keys.has(kid) && this.now - this.fetchedAt > REFETCH_MIN_MS;
    if (stale || unknown) await this.refresh();
    return this.keys.get(kid) ?? null;
  }

  private refresh(): Promise<void> {
    this.fetching ??= (async () => {
      try {
        const res = await (this.opts.fetchImpl ?? fetch)(`https://${this.opts.teamDomain}/cdn-cgi/access/certs`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`responded ${res.status}`);
        const body = certsSchema.parse(await res.json());
        const keys = new Map<string, KeyObject>();
        for (const jwk of body.keys) {
          if (jwk.kty !== 'RSA') continue;
          keys.set(jwk.kid, createPublicKey({ key: jwk as unknown as JsonWebKeyInput['key'], format: 'jwk' }));
        }
        this.keys = keys;
        this.fetchedAt = this.now;
      } catch (err) {
        // Keep the keys we had (a short outage at Cloudflare shouldn't lock phones out) and try again later.
        this.fetchedAt = Math.max(this.fetchedAt, this.now - KEYS_TTL_MS + REFETCH_MIN_MS);
        this.opts.log?.(`phone: could not fetch Cloudflare Access keys (${(err as Error).message})`);
      } finally {
        this.fetching = null;
      }
    })();
    return this.fetching;
  }
}
