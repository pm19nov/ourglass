/** The display's side of Jarvis: OK and Back on the remote, and the microphone switch. Only from this device. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { VoiceStatus } from '../../../shared/voice.js';

export interface VoiceControls {
  status(): VoiceStatus;
  yes(): Promise<void>;
  back(): Promise<void>;
  say(text: string): Promise<void>;
  mute(muted: boolean): Promise<void>;
}

const isLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function registerVoiceRoutes(app: FastifyInstance, voice: VoiceControls): void {
  void app.register(async (scope) => {
    scope.addHook('onRequest', async (req, reply) => {
      if (!isLoopback(req.ip)) return reply.code(403).send({ error: 'only from this device' });
      // Another web page open on this device could post here too; a browser always says where a request comes from.
      const { origin, host } = req.headers;
      if (req.method !== 'GET' && origin && URL.parse(origin)?.hostname !== URL.parse(`http://${host}`)?.hostname) {
        return reply.code(403).send({ error: 'only from the display' });
      }
    });
    scope.get('/api/voice', async () => voice.status());
    scope.post('/api/voice/yes', async () => {
      void voice.yes();
      return { ok: true };
    });
    scope.post('/api/voice/back', async () => {
      void voice.back();
      return { ok: true };
    });
    // For trying things without a microphone:
    // curl -X POST localhost:8787/api/voice/say -H 'content-type: application/json' -d '{"text":"add milk"}'
    scope.post('/api/voice/say', { bodyLimit: 2048 }, async (req, reply) => {
      const body = z.object({ text: z.string().trim().min(1).max(500) }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Say something.' });
      void voice.say(body.data.text);
      return { ok: true };
    });
    scope.post('/api/voice/mute', { bodyLimit: 256 }, async (req, reply) => {
      const body = z.object({ muted: z.boolean() }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'On or off?' });
      await voice.mute(body.data.muted);
      return voice.status();
    });
  });
}
