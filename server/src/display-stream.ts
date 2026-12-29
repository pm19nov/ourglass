/**
 * A live channel from the server to the TV display (server-sent events), so a phone's tap reaches the screen in a
 * moment instead of at the next poll. GET /api/display/stream, from this device only.
 *
 * Events:
 * - `key`     {key}: a remote key, dispatched on the page exactly like the TV remote or a game pad;
 * - `view`    {view}: jump to a screen;
 * - `refresh` {source}: fetch this source again now (an item, event or photo was added);
 * - `config`  {}: display settings changed; fetch /api/config again;
 * - `photo`   {id}: show this photo now;
 * - `toast`   {text, person?}: a small "Riya added Milk" pill, with that person's face.
 * - `jarvis`  JarvisState: what the voice assistant is doing (the orb and its cards);
 * - `voice-level` {level}: how loud the voice is right now, 0–1, while it listens.
 *
 * If the stream is down, the display still polls as before: this only makes things faster.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Person } from '../../shared/types.js';
import type { JarvisState } from '../../shared/voice.js';

export type DisplayEvent =
  | { type: 'key'; key: string }
  | { type: 'view'; view: string }
  | { type: 'refresh'; source: 'lists' | 'events' | 'photos' }
  | { type: 'config' }
  | { type: 'photo'; id: string }
  | { type: 'toast'; text: string; person?: Person }
  | ({ type: 'jarvis' } & JarvisState)
  | { type: 'voice-level'; level: number };

const isLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
/** A comment line every 25 s keeps idle connections (and anything between) from timing out. */
const PING_MS = 25_000;
const MAX_CLIENTS = 4;

export class DisplayStream {
  private clients = new Set<FastifyReply>();

  /** How many displays are listening (normally one: the kiosk). */
  listeners(): number {
    return this.clients.size;
  }

  send(event: DisplayEvent): void {
    const { type, ...data } = event;
    const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const reply of this.clients) {
      try {
        reply.raw.write(frame);
      } catch {
        this.clients.delete(reply);
      }
    }
  }

  register(app: FastifyInstance): void {
    app.get('/api/display/stream', (req, reply) => {
      if (!isLoopback(req.ip)) return reply.code(403).send({ error: 'only for the display on this device' });
      if (this.clients.size >= MAX_CLIENTS) return reply.code(503).send({ error: 'too many displays' });
      reply.hijack();
      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      // Reconnect quickly after a server restart.
      reply.raw.write('retry: 3000\n\n');
      this.clients.add(reply);
      const ping = setInterval(() => {
        try {
          reply.raw.write(': ping\n\n');
        } catch {
          /* closed */
        }
      }, PING_MS);
      ping.unref();
      req.raw.on('close', () => {
        clearInterval(ping);
        this.clients.delete(reply);
      });
    });
  }

  close(): void {
    for (const reply of this.clients) reply.raw.end();
    this.clients.clear();
  }
}
