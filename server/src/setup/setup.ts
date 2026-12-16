/**
 * Set up from your phone: the TV shows a QR code, the phone opens a settings page, saving writes .env and restarts.
 *
 * Security model:
 * - The settings page is served on the home network (SETUP_PORT, default 8788) **only while setup is active**:
 *   on first run (nothing configured yet) or after `npm run setup`. Saving closes it; a requested session also
 *   expires after 30 minutes.
 * - Every request needs a one-time, 128-bit code that is only in the QR code on the TV. Anyone else on the network
 *   gets a 404.
 * - Secrets (app-specific passwords, album link, calendar links) are never sent back to the page: it only learns
 *   whether each one is set. Leaving one empty keeps it.
 * - Only known settings can be written, values can't break out of their line, and the result must pass the same
 *   validation as startup before anything is written. .env stays readable by its owner only.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import Fastify, { type FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import { loadConfig } from '../config.js';
import { parseEnv, readEnvFile, updateEnvText, writeEnvFile } from './envfile.js';
import { setupPage } from './page.js';

export const DEFAULT_SETUP_PORT = 8788;
const REQUESTED_SESSION_MS = 30 * 60_000;

/** Settings the phone may change. Calendar links (CALENDAR_FEED_*) and their word filters (CALENDAR_SKIP_*, CALENDAR_KEEP_*) by pattern. */
export const EDITABLE = [
  'LATITUDE',
  'LONGITUDE',
  'TIMEZONE',
  'LOCATION_NAME',
  'TEMPERATURE_UNIT',
  'CLOCK_FORMAT',
  'WEEK_START',
  'SYSTEM_STATS',
  'NAME_YOU',
  'NAME_PARTNER',
  'NAME_KIDS',
  'NAME_FAMILY',
  'PHOTOS_ALBUM_URL',
  'PHOTOS_FOLDER',
  'PHOTO_INTERVAL_SECONDS',
  'ICLOUD_YOU_USER',
  'ICLOUD_YOU_APP_PASSWORD',
  'ICLOUD_PARTNER_USER',
  'ICLOUD_PARTNER_APP_PASSWORD',
  'CALENDARS_HIDE',
  'CALENDARS_FAMILY',
  'CALENDARS_KIDS',
  'CALENDARS_MEALS',
  'EVENT_NOTES',
  'VIEW_ROTATION',
  'TV_CONTROL',
  'TV_ON_AT',
  'TV_OFF_AT',
  'VIEW_WEEK_HOURS',
  'WORLD_CLOCKS',
  'TODOIST_API_TOKEN',
  'TODOIST_LISTS',
] as const;
/** Never sent to the phone; the page only learns whether they are set. */
export const SECRET = new Set(['PHOTOS_ALBUM_URL', 'ICLOUD_YOU_APP_PASSWORD', 'ICLOUD_PARTNER_APP_PASSWORD', 'TODOIST_API_TOKEN']);
const FEED = /^CALENDAR_FEED_[A-Z0-9_]{1,40}$/;
const SKIP = /^CALENDAR_(SKIP|KEEP)_[A-Z0-9_]{1,40}$/;

export const isEditable = (key: string) => (EDITABLE as readonly string[]).includes(key) || FEED.test(key) || SKIP.test(key);
export const isSecret = (key: string) => SECRET.has(key) || FEED.test(key);

const saveSchema = z.object({
  changes: z.record(z.string().max(60), z.string().max(2000).nullable()).refine((c) => Object.keys(c).length <= 80, 'too many changes'),
});

export interface SetupStatus {
  active: boolean;
  reason: 'first-run' | 'requested' | null;
  url: string | null;
}

/** What the page is allowed to see: non-secret values, and which secrets are set. */
export function publicSettings(env: Record<string, string>): { values: Record<string, string>; secretsSet: string[]; feeds: string[] } {
  const values: Record<string, string> = {};
  const secretsSet: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (!isEditable(k)) continue;
    if (isSecret(k)) {
      if (v.trim()) secretsSet.push(k);
    } else {
      values[k] = v;
    }
  }
  return { values, secretsSet, feeds: Object.keys(env).filter((k) => FEED.test(k) && env[k]!.trim()) };
}

/**
 * Validates a set of changes against the current .env, exactly as startup would. Returns the new file text, or the
 * problems (never including a value).
 */
export function applyChanges(current: string, changes: Record<string, string | null>): { text: string } | { problems: string[] } {
  const bad = Object.keys(changes).filter((k) => !isEditable(k));
  if (bad.length) return { problems: [`not a setting you can change here: ${bad.join(', ')}`] };
  let text: string;
  try {
    text = updateEnvText(current, Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v === null ? null : v.trim()])));
  } catch (err) {
    return { problems: [(err as Error).message] };
  }
  try {
    loadConfig(parseEnv(text));
  } catch (err) {
    return {
      problems: String((err as Error).message)
        .split('\n')
        .slice(1)
        .map((l) => l.trim())
        .filter(Boolean),
    };
  }
  return { text };
}

/** The address a phone on the same network can reach (first private IPv4 of Wi-Fi/Ethernet), else NAME.local. */
export function lanAddress(interfaces = os.networkInterfaces(), hostname = os.hostname()): string {
  const all = Object.entries(interfaces).flatMap(([name, list]) => (list ?? []).map((i) => ({ name, ...i })));
  const v4 = all.filter((i) => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'));
  const preferred = v4.find((i) => /^(wlan|eth|en|wl)/.test(i.name)) ?? v4[0];
  return preferred?.address ?? `${hostname.replace(/\.local$/, '')}.local`;
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export interface SetupOptions {
  envFile: string;
  port?: number;
  /** Called after a successful save (the server then restarts to apply it). */
  onSaved: () => void;
  log?: (msg: string) => void;
  now?: () => number;
}

export class SetupManager {
  private token: string | null = null;
  private reason: SetupStatus['reason'] = null;
  private url: string | null = null;
  private server: FastifyInstance | null = null;
  private expiresAt = Number.POSITIVE_INFINITY;
  /** A save is being written: a second one (a double tap) waits its turn instead of racing it. */
  private saving = false;
  private readonly port: number;
  private readonly now: () => number;

  constructor(private readonly opts: SetupOptions) {
    this.port = opts.port ?? DEFAULT_SETUP_PORT;
    this.now = opts.now ?? Date.now;
  }

  status(): SetupStatus {
    if (this.token && this.now() > this.expiresAt) void this.stop();
    return { active: this.token !== null, reason: this.reason, url: this.url };
  }

  /** The QR code for the current session: standard dark-on-white, which every phone camera reads. */
  async qrSvg(): Promise<string | null> {
    if (!this.url) return null;
    return QRCode.toString(this.url, {
      type: 'svg',
      margin: 0,
      errorCorrectionLevel: 'M',
      color: { dark: '#0b0d14ff', light: '#ffffffff' },
    });
  }

  /** Starts (or restarts) a session with a fresh code. */
  async start(reason: 'first-run' | 'requested', host = '0.0.0.0'): Promise<SetupStatus> {
    await this.stop();
    const token = randomBytes(16).toString('base64url');
    const app = Fastify({ logger: false, bodyLimit: 32 * 1024 });
    this.registerRoutes(app, token);
    await app.listen({ port: this.port, host });
    const port = (app.server.address() as AddressInfo | null)?.port ?? this.port;
    this.server = app;
    this.token = token;
    this.reason = reason;
    this.expiresAt = reason === 'requested' ? this.now() + REQUESTED_SESSION_MS : Number.POSITIVE_INFINITY;
    this.url = `http://${lanAddress()}:${port}/setup?t=${token}`;
    this.opts.log?.(`setup: open the QR code on the screen, or ${this.url.replace(token, '…')} (code on screen)`);
    return this.status();
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.token = null;
    this.reason = null;
    this.url = null;
    if (server) await server.close().catch(() => {});
  }

  private registerRoutes(app: FastifyInstance, token: string): void {
    const authorised = (t: unknown) => typeof t === 'string' && this.token === token && sameToken(t, token) && this.now() <= this.expiresAt;

    app.addHook('onSend', async (_req, reply) => {
      reply.header('cache-control', 'no-store');
      reply.header('referrer-policy', 'no-referrer');
      reply.header('x-content-type-options', 'nosniff');
      reply.header('x-frame-options', 'DENY');
    });

    app.get('/setup', async (req, reply) => {
      const t = (req.query as { t?: unknown }).t;
      if (!authorised(t)) return reply.code(404).send('Not found');
      const nonce = randomBytes(16).toString('base64');
      reply.header(
        'content-security-policy',
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self' https://geocoding-api.open-meteo.com; img-src 'self' data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
      );
      const env = parseEnv(await readEnvFile(this.opts.envFile));
      return reply
        .type('text/html; charset=utf-8')
        .send(setupPage({ nonce, token: String(t), settings: publicSettings(env), firstRun: this.reason === 'first-run' }));
    });

    app.post('/setup', async (req, reply) => {
      const t = (req.query as { t?: unknown }).t;
      if (!authorised(t) || this.saving) return reply.code(404).send({ error: 'Not found' });
      const parsed = saveSchema.safeParse(req.body);
      if (!parsed.success)
        return reply.code(400).send({ problems: ['The form sent something unexpected. Reload the page and try again.'] });
      this.saving = true;
      try {
        const current = await readEnvFile(this.opts.envFile);
        const result = applyChanges(current, parsed.data.changes);
        if ('problems' in result) return reply.code(400).send({ problems: result.problems });
        await writeEnvFile(this.opts.envFile, result.text);
      } finally {
        this.saving = false;
      }
      this.opts.log?.('setup: settings saved, restarting');
      // Close the session first: the code can't be used twice.
      this.token = null;
      setTimeout(() => {
        void this.stop().then(() => this.opts.onSaved());
      }, 300).unref();
      return { ok: true };
    });

    app.setNotFoundHandler((_req, reply) => reply.code(404).send('Not found'));
  }
}
