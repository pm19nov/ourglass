#!/usr/bin/env node
// Packs a built Ourglass (after `npm run build`) into a release archive for the Pi: the built server and display, the
// deploy scripts and the package files (the Pi installs the production dependencies itself; sharp is platform-specific).
// Jarvis's network runtime comes along ready to use: from npm it is a 115 MB download and 300 MB on the card, of which a
// Pi needs 25 MB.
//
//   node scripts/pack-release.mjs --out <file.tar.gz> [--id <release id>]
//
// The id defaults to <date>-<time>-<commit>, with "-dirty" when there are uncommitted changes. It prints the id.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const RELEASE_FILES = [
  'dist/node',
  'dist/web',
  'dist/phone',
  'deploy',
  // The name spotter for 64-bit Raspberry Pi OS (native/name-spotter/README.md).
  'native/name-spotter/bin/linux-arm64',
  'package.json',
  'package-lock.json',
  '.env.example',
  '.nvmrc',
];
/** Where the server finds it (Node looks in the folders above the importing file). */
const RUNTIME = 'dist/node/node_modules';
const RUNTIME_PARTS = [
  'onnxruntime-node/package.json',
  'onnxruntime-node/dist',
  'onnxruntime-node/bin/napi-v6/linux/arm64',
  'onnxruntime-common/package.json',
  'onnxruntime-common/dist/cjs',
  // Words to phonetic letters, for his voice (espeak-ng as WebAssembly, 1.3 MB; GPL-3.0, see docs/voice.md).
  'phonemizer/package.json',
  'phonemizer/LICENSE',
  'phonemizer/dist',
];
const RELEASE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = arg('--out');
if (!out) fail('usage: node scripts/pack-release.mjs --out <file.tar.gz> [--id <release id>]');
for (const f of RELEASE_FILES) if (!existsSync(path.join(root, f))) fail(`${f} is missing: run npm run build first`);
for (const f of RUNTIME_PARTS) if (!existsSync(path.join(root, 'node_modules', f))) fail(`node_modules/${f} is missing: run npm ci first`);

const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
let id = arg('--id');
if (!id) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  let sha = 'nogit';
  try {
    sha = git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain') ? '-dirty' : '');
  } catch {}
  id = `${stamp}-${sha}`;
}
if (!RELEASE_ID.test(id)) fail(`not a valid release id: ${id}`);

// RELEASE is written to a temporary folder and added from there, so the project folder is left as it was.
const tmp = mkdtempSync(path.join(tmpdir(), 'ourglass-pack-'));
try {
  writeFileSync(path.join(tmp, 'RELEASE'), `${id}\n`);
  for (const f of RUNTIME_PARTS) cpSync(path.join(root, 'node_modules', f), path.join(tmp, RUNTIME, f), { recursive: true });
  // macOS tar would otherwise add ._ files and extended attributes, which GNU tar on the Pi warns about.
  const mac = process.platform === 'darwin';
  execFileSync(
    'tar',
    [
      ...(mac ? ['--no-xattrs', '--no-mac-metadata'] : []),
      '-czf',
      path.resolve(out),
      '-C',
      root,
      ...RELEASE_FILES,
      '-C',
      tmp,
      RUNTIME,
      'RELEASE',
    ],
    { stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } },
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(id);
