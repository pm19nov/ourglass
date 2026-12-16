/**
 * "Add a phone" on the TV: the device card's ⚙ shows a QR code that pairs a phone with the phone app.
 * These routes live on the main server and answer this device only (the display), like the setup routes.
 * The code travels in the URL's #fragment, which browsers never send to a server or put in a Referer.
 */
import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import type { PairingCodes } from './devices.js';

const isLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
/** Long enough to find the phone and scan; short enough that a code left on screen soon dies. */
export const TV_CODE_MS = 10 * 60_000;

export interface PairingStatus {
  active: boolean;
  url: string | null;
  expiresAt: string | null;
}

export function registerPairingRoutes(app: FastifyInstance, pairing: PairingCodes, baseUrl: () => string): void {
  const status = (): PairingStatus => {
    const tv = pairing.tv();
    return tv
      ? { active: true, url: `${baseUrl()}/app/#pair=${tv.code}`, expiresAt: new Date(tv.expiresAt).toISOString() }
      : { active: false, url: null, expiresAt: null };
  };

  app.get('/api/phone-pairing', async (req, reply) => {
    if (!isLoopback(req.ip)) return reply.code(403).send({ error: 'only shown on the screen itself' });
    return status();
  });

  app.post('/api/phone-pairing/start', async (req, reply) => {
    if (!isLoopback(req.ip)) return reply.code(403).send({ error: 'only from this device' });
    pairing.issue({ from: 'tv', role: 'grown-up' }, TV_CODE_MS);
    return status();
  });

  app.post('/api/phone-pairing/stop', async (req, reply) => {
    if (!isLoopback(req.ip)) return reply.code(403).send({ error: 'only from this device' });
    pairing.cancelTv();
    return status();
  });

  app.get('/api/phone-pairing/qr.svg', async (req, reply) => {
    if (!isLoopback(req.ip)) return reply.code(403).send({ error: 'only shown on the screen itself' });
    const { url } = status();
    if (!url) return reply.code(404).send({ error: 'no pairing code' });
    const svg = await QRCode.toString(url, {
      type: 'svg',
      margin: 0,
      errorCorrectionLevel: 'M',
      color: { dark: '#0b0d14ff', light: '#ffffffff' },
    });
    return reply.type('image/svg+xml').header('cache-control', 'no-store').send(svg);
  });
}
