/**
 * Games mode's API (when GAMES=on):
 *   GET  /api/games                 the shelf and what is playing (GamesState)
 *   GET  /api/games/<id>/cover.jpg  a game's cover, resized (cached by the browser)
 *   POST /api/games/<id>/play       start it (from this device only)
 *   POST /api/games/stop            end the game playing (from this device only)
 */
import { createReadStream } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { Game, GamesState } from '../../../shared/games.js';
import { CoreMissingError, GameBusyError, type GameLauncher, GameNotFoundError } from './launcher.js';
import type { GameLibrary } from './library.js';

const isLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const ID = /^[0-9a-f]{12}$/;

export function registerGameRoutes(app: FastifyInstance, library: GameLibrary, launcher: GameLauncher): void {
  app.get('/api/games', async (): Promise<GamesState> => {
    const games = await library.list();
    return {
      enabled: true,
      games: games.map(({ id, title, system, systemName, cover }): Game => ({ id, title, system, systemName, cover })),
      ...launcher.status(),
    };
  });

  app.get<{ Params: { id: string } }>('/api/games/:id/cover.jpg', async (req, reply) => {
    const { id } = req.params;
    if (!ID.test(id)) return reply.code(404).send({ error: 'no such game' });
    const game = await library.get(id);
    const file = game ? await library.cover(game) : null;
    if (!file) return reply.code(404).send({ error: 'no cover' });
    // The file name changes when the picture does, but the URL doesn't: an hour, then ask again.
    return reply.type('image/jpeg').header('cache-control', 'public, max-age=3600').send(createReadStream(file));
  });

  // Starting and stopping games only from the display itself, even when HOST exposes the server to the network.
  app.post<{ Params: { id: string } }>('/api/games/:id/play', async (req, reply) => {
    if (!isLoopback(req.ip)) return reply.code(403).send({ error: 'only from this device' });
    if (!ID.test(req.params.id)) return reply.code(404).send({ error: 'no such game' });
    try {
      return await launcher.play(req.params.id);
    } catch (err) {
      if (err instanceof GameBusyError) return reply.code(409).send({ error: err.message });
      if (err instanceof GameNotFoundError) return reply.code(404).send({ error: err.message });
      if (err instanceof CoreMissingError) return reply.code(503).send({ error: err.message });
      req.log.error(err);
      return reply.code(500).send({ error: `could not start the game: ${(err as Error).message}` });
    }
  });

  app.post('/api/games/stop', async (req, reply) => {
    if (!isLoopback(req.ip)) return reply.code(403).send({ error: 'only from this device' });
    await launcher.stop('stopped');
    return reply.code(204).send();
  });
}
