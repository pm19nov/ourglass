/**
 * The two networks that run on the device: Whisper base.en (compact, 60 MB) for the name, and Silero's speech detector
 * (2 MB). Both are MIT licensed. Downloaded once to <DATA_DIR>/voice/models rather than kept in this repository. Each file
 * must match its SHA-256 here, on download and on every start, so a damaged or swapped file is never loaded.
 * The voice he speaks with is a third (VOICE_MODEL), fetched by the speaking process and only when it's on.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface Model {
  file: string;
  url: string;
  sha256: string;
}
export const MODELS = {
  name: {
    file: 'ggml-base.en-q5_1.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en-q5_1.bin',
    sha256: '4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f',
  },
  speech: {
    file: 'silero_vad.onnx',
    url: 'https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/silero_vad.onnx',
    sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28',
  },
} as const satisfies Record<string, Model>;

/** Piper's British English voices (77 MB), trained on the VCTK recordings of the University of Edinburgh (CC BY 4.0). */
export const VOICE_MODEL = {
  voice: {
    file: 'en_GB-vctk-medium.onnx',
    url: 'https://huggingface.co/rhasspy/piper-voices/resolve/b35e8d70c72a6e090b48d2886a80bce91d8a9593/en/en_GB/vctk/medium/en_GB-vctk-medium.onnx',
    sha256: 'fc3d92d266b1a6c03af2a38215e0eee430ca7fb360f641d7c3dcb17c7670c0f3',
  },
} as const satisfies Record<string, Model>;

export type ModelPaths = Record<keyof typeof MODELS, string>;

const matches = (data: Buffer, sha256: string) => createHash('sha256').update(data).digest('hex') === sha256;

/** Makes sure every model is in `dir` and intact, downloading what's missing. Throws when one can't be had. */
export async function ensureModels<K extends string = keyof typeof MODELS>(
  dir: string,
  fetchImpl: typeof fetch = fetch,
  models: Record<K, Model> = MODELS as unknown as Record<K, Model>,
): Promise<Record<K, string>> {
  await mkdir(dir, { recursive: true });
  const out = {} as Record<K, string>;
  for (const [key, { file, url, sha256 }] of Object.entries(models) as [K, Model][]) {
    const target = path.join(dir, file);
    out[key] = target;
    const have = await readFile(target).catch(() => null);
    if (have && matches(have, sha256)) continue;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok) throw new Error(`could not download ${file} (${res.status})`);
    const data = Buffer.from(await res.arrayBuffer());
    if (!matches(data, sha256)) throw new Error(`${file} is not the file expected (checksum differs)`);
    await writeFile(`${target}.tmp`, data);
    await rename(`${target}.tmp`, target);
  }
  return out;
}
