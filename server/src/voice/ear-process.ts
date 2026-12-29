/**
 * The ear's own process, started by ear.ts: the microphone and the listening loop. Separate from the server so that
 * the native network code, or a misbehaving webcam, can never take the TV down with it. It is given no secrets.
 */
import { loadSpeech } from './detect.js';
import { Listener } from './listener.js';
import { Mic } from './mic.js';
import { WhisperSpotter } from './name.js';
import type { ModelPaths } from './models.js';

export interface EarOptions {
  models: ModelPaths;
  limit: number;
  device: string | null;
}
export type EarCommand = { type: 'wait' } | { type: 'reply' } | { type: 'pause' } | { type: 'mute'; muted: boolean };
export type EarMessage =
  | { type: 'ready' }
  | { type: 'mic'; status: string }
  | { type: 'wake'; score: number }
  | { type: 'level'; level: number }
  | { type: 'heard'; wav: string }
  | { type: 'nothing' };

const send = (m: EarMessage) => void (process.connected && process.send?.(m));
const fatal = (err: unknown) => {
  console.error(`ear: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
};

const options = JSON.parse(process.argv[2] ?? '{}') as EarOptions;
// Never outlive the server.
process.on('disconnect', () => process.exit(0));

try {
  const name = await WhisperSpotter.start(options.models.name);
  process.on('exit', () => name.stop());
  const listener = new Listener(
    { speech: await loadSpeech(options.models.speech), name },
    {
      limit: options.limit,
      emit: (e) => send(e.type === 'heard' ? { type: 'heard', wav: e.wav.toString('base64') } : e),
      onError: fatal,
    },
  );
  const mic = new Mic({
    device: options.device,
    onChunk: (c) => listener.push(c),
    onStatus: (status) => send({ type: 'mic', status }),
  });
  process.on('exit', () => mic.stop());
  process.on('message', (raw) => {
    const m = raw as EarCommand;
    if (m.type === 'wait') listener.wait();
    else if (m.type === 'reply') listener.reply();
    else if (m.type === 'pause') listener.pause();
    else if (m.type === 'mute') {
      // Muted means the microphone is closed, not just ignored.
      mic.stop();
      listener.wait();
      if (!m.muted) mic.start();
    }
  });
  // The server answers `ready` with `mute`, which opens the microphone (or doesn't).
  send({ type: 'ready' });
} catch (err) {
  fatal(err);
}
