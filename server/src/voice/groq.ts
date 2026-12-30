/**
 * The two calls Jarvis makes to Groq (free plan, no card): speech to text (Whisper), and working out what was meant
 * (an open model that must answer in exactly the given JSON shape).
 *
 * What is sent: the recording of one request, and the text context built in brain.ts. By default Groq doesn't keep
 * either, except briefly to look into errors or abuse (console.groq.com/docs/your-data); "Zero Data Retention" in its
 * Data Controls turns that off too.
 */
import { z } from 'zod';

const BASE = 'https://api.groq.com/openai/v1';
const TIMEOUT_MS = 20_000;
const BACKUP_MODEL = 'openai/gpt-oss-20b';

export type VoiceProblem = 'busy' | 'key' | 'offline' | 'failed';

/** Carries a kind to turn into words for the screen; never the request, the reply or the key. */
export class VoiceError extends Error {
  constructor(
    readonly kind: VoiceProblem,
    detail: string,
  ) {
    super(detail);
    this.name = 'VoiceError';
  }
}

export interface GroqOptions {
  apiKey: string;
  model: string;
  speechModel: string;
  fetchImpl?: typeof fetch;
  log?: (msg: string) => void;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

const transcript = z.object({
  text: z.string(),
  segments: z.array(z.object({ no_speech_prob: z.number().optional(), avg_logprob: z.number().optional() })).optional(),
});
const completion = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1) });

export class Groq {
  constructor(private readonly opts: GroqOptions) {}

  /**
   * One recording as text. `hint` helps it spell the family's names. Empty when there was no real speech: Whisper
   * otherwise invents a "Thank you." for a noise.
   */
  async transcribe(wav: Buffer, hint: string): Promise<string> {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'request.wav');
    form.set('model', this.opts.speechModel);
    form.set('language', 'en');
    form.set('response_format', 'verbose_json');
    form.set('temperature', '0');
    form.set('prompt', hint.slice(0, 600));
    const { text, segments } = await this.call('/audio/transcriptions', form, transcript);
    const silent = !!segments?.length && segments.every((s) => (s.no_speech_prob ?? 0) > 0.6 && (s.avg_logprob ?? 0) < -0.5);
    return silent ? '' : text.trim();
  }

  /**
   * The model's answer, parsed from JSON that follows `schema`. The caller validates it. When the model is over its
   * free limit (tokens per minute: about five requests) or answers out of shape, a smaller one with a limit of its own
   * takes over; whatever it proposes is still confirmed on screen.
   */
  async think(messages: ChatMessage[], schema: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.ask(this.opts.model, messages, schema);
    } catch (err) {
      const kind = err instanceof VoiceError ? err.kind : null;
      if (this.opts.model === BACKUP_MODEL || (kind !== 'busy' && kind !== 'failed')) throw err;
      this.opts.log?.(
        `voice: the main model is ${kind === 'busy' ? 'over its free limit for this minute' : 'not answering properly'}; using the smaller one`,
      );
      return this.ask(BACKUP_MODEL, messages, schema).catch((again: unknown) => {
        // It gets the shape wrong now and then (Groq answers 400): a second try is nearly always right.
        if (!(again instanceof VoiceError) || again.kind !== 'failed') throw again;
        return this.ask(BACKUP_MODEL, messages, schema);
      });
    }
  }

  private async ask(model: string, messages: ChatMessage[], schema: Record<string, unknown>): Promise<unknown> {
    const body = JSON.stringify({
      model,
      messages,
      temperature: 0.2,
      max_completion_tokens: 1500,
      // A quick everyday task; the free plan also counts tokens per minute.
      reasoning_effort: 'low',
      response_format: { type: 'json_schema', json_schema: { name: 'jarvis', strict: true, schema } },
    });
    const { choices } = await this.call('/chat/completions', body, completion);
    try {
      return JSON.parse(choices[0]!.message.content ?? '');
    } catch {
      throw new VoiceError('failed', 'the model did not answer in JSON');
    }
  }

  private async call<T>(path: string, body: string | FormData, shape: z.ZodType<T>): Promise<T> {
    let res: Response;
    try {
      res = await (this.opts.fetchImpl ?? fetch)(BASE + path, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.opts.apiKey}`,
          ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}),
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new VoiceError('offline', `${path}: ${(err as Error).name}`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      const kind = res.status === 429 ? 'busy' : res.status === 401 || res.status === 403 ? 'key' : 'failed';
      throw new VoiceError(kind, `${path} answered ${res.status}`);
    }
    const parsed = shape.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new VoiceError('failed', `${path}: unexpected answer`);
    return parsed.data;
  }
}
