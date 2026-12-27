/**
 * The Raspberry Pi session scripts: deploy/lean-session.sh (which desktop programs run around the kiosk) and the
 * Chromium flags in deploy/kiosk.sh. The session script edits real files on a Pi, so it runs here against temporary
 * copies with sudo and systemctl replaced. It needs GNU sed and bash 4+ (Raspberry Pi OS, Linux CI); elsewhere
 * (macOS) those tests are skipped.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve('deploy/lean-session.sh');
const KIOSK_LINES = path.resolve('deploy/labwc-autostart');

/** /etc/xdg/labwc/autostart as Raspberry Pi OS (Trixie) ships it. */
const SYSTEM = [
  '/usr/bin/lwrespawn /usr/bin/pcmanfm-pi &',
  '/usr/bin/lwrespawn /usr/bin/wf-panel-pi &',
  '/usr/bin/kanshi &',
  '/usr/bin/lxsession-xdg-autostart',
  '',
].join('\n');
/** What earlier Ourglass versions left in ~/.config/labwc/autostart: a copy of the system file plus the kiosk. */
const OLD_USER = SYSTEM + readFileSync(KIOSK_LINES, 'utf8');

function canRun(): boolean {
  const sed = spawnSync('sed', ['--version'], { encoding: 'utf8' });
  const bash = spawnSync('bash', ['-c', 'echo ${BASH_VERSINFO[0]}'], { encoding: 'utf8' });
  return sed.status === 0 && /GNU/.test(sed.stdout) && Number(bash.stdout) >= 4;
}

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

function setup(user: string | null = OLD_USER) {
  dir = mkdtempSync(path.join(tmpdir(), 'ourglass-session-'));
  const files = {
    user: path.join(dir, 'user-autostart'),
    system: path.join(dir, 'system-autostart'),
    calls: path.join(dir, 'systemctl-calls'),
  };
  writeFileSync(files.system, SYSTEM);
  if (user !== null) writeFileSync(files.user, user);
  const systemctl = path.join(dir, 'systemctl');
  writeFileSync(systemctl, `#!/bin/sh\necho "$*" >> "${files.calls}"\n`);
  chmodSync(systemctl, 0o755);
  const run = (mode: string) =>
    execFileSync('bash', [SCRIPT, mode], {
      encoding: 'utf8',
      env: {
        ...process.env,
        OURGLASS_AUTOSTART: files.user,
        OURGLASS_SYSTEM_AUTOSTART: files.system,
        OURGLASS_KIOSK_LINES: KIOSK_LINES,
        OURGLASS_SUDO: '',
        OURGLASS_SYSTEMCTL: systemctl,
      },
    });
  const read = (f: string) => readFileSync(f, 'utf8');
  return { files, run, read };
}

const lines = (text: string) => text.split('\n').filter(Boolean);

describe.skipIf(!canRun())('deploy/lean-session.sh', () => {
  it('lean: the user autostart keeps only the kiosk lines, so nothing in the desktop starts twice', () => {
    const { files, run, read } = setup();
    run('lean');
    expect(read(files.user)).toBe(readFileSync(KIOSK_LINES, 'utf8'));
  });

  it('lean: comments out only the taskbar and desktop icons in the system autostart', () => {
    const { files, run, read } = setup();
    run('lean');
    expect(lines(read(files.system))).toEqual([
      '# ourglass-lean: /usr/bin/lwrespawn /usr/bin/pcmanfm-pi &',
      '# ourglass-lean: /usr/bin/lwrespawn /usr/bin/wf-panel-pi &',
      '/usr/bin/kanshi &',
      '/usr/bin/lxsession-xdg-autostart',
    ]);
  });

  it('never turns off lxsession-xdg-autostart: it holds the TV remote power-key inhibitor', () => {
    const { files, run, read } = setup();
    for (const mode of ['lean', 'lean', 'full', 'lean', 'restore']) {
      run(mode);
      expect(lines(read(files.system))).toContain('/usr/bin/lxsession-xdg-autostart');
    }
  });

  it('lean: masks audio, portals and device monitors, and nothing the display needs', () => {
    const { files, run, read } = setup();
    run('lean');
    const call = read(files.calls).trim();
    expect(call.startsWith('mask ')).toBe(true);
    for (const unit of ['pipewire.socket', 'wireplumber.service', 'xdg-desktop-portal.service', 'gvfs-daemon.service']) {
      expect(call).toContain(unit);
    }
    expect(call).not.toMatch(/ourglass|labwc|kanshi|lxsession|dbus|NetworkManager/);
  });

  it('is idempotent: running lean again changes nothing', () => {
    const { files, run, read } = setup();
    run('lean');
    const [user, system] = [read(files.user), read(files.system)];
    run('lean');
    expect(read(files.user)).toBe(user);
    expect(read(files.system)).toBe(system);
  });

  it('full: gives the system autostart back exactly, and unmasks', () => {
    const { files, run, read } = setup();
    run('lean');
    run('full');
    expect(read(files.system)).toBe(SYSTEM);
    expect(read(files.user)).toBe(readFileSync(KIOSK_LINES, 'utf8'));
    expect(lines(read(files.calls)).at(-1)).toMatch(/^unmask /);
  });

  it('restore (uninstall): the desktop back and no Ourglass lines left', () => {
    const { files, run, read } = setup();
    run('lean');
    run('restore');
    expect(read(files.system)).toBe(SYSTEM);
    expect(read(files.user)).not.toMatch(/ourglass|import-environment WAYLAND_DISPLAY/);
  });

  it('creates the user autostart on a fresh install', () => {
    const { files, run, read } = setup(null);
    run('lean');
    expect(read(files.user)).toBe(readFileSync(KIOSK_LINES, 'utf8'));
  });

  it('keeps other lines the user added', () => {
    const { files, run, read } = setup(OLD_USER + 'my-own-thing &\n');
    run('lean');
    expect(lines(read(files.user))).toContain('my-own-thing &');
  });

  it('refuses an unknown mode', () => {
    setup();
    expect(spawnSync('bash', [SCRIPT, 'off']).status).toBe(2);
  });
});

describe('deploy/kiosk.sh', () => {
  const kiosk = readFileSync('deploy/kiosk.sh', 'utf8');
  // Only the exec'd command line, not the comments explaining it.
  const command = kiosk.slice(kiosk.indexOf('exec "$BROWSER"'));
  const flags = `${command} ${kiosk.match(/^PI_FLAGS=\((.*)\)$/m)?.[1] ?? ''}`;

  it('starts Chromium itself on Raspberry Pi OS, not the wrapper that forces accessibility and extensions', () => {
    expect(kiosk).toMatch(/^BROWSER=\/usr\/lib\/chromium\/chromium$/m);
    expect(flags).not.toMatch(/--force-renderer-accessibility|--load-extension|--enable-remote-extensions/);
    expect(flags).toContain('--disable-extensions');
  });

  it("keeps the wrapper's flags the Pi's GPU needs", () => {
    for (const flag of ['--use-angle=gles', '--enable-gpu-rasterization', '--disable-dev-shm-usage']) {
      expect(flags).toContain(flag);
    }
  });

  it('has a single --disable-features (Chromium keeps only the last one)', () => {
    expect(command.match(/--disable-features=/g)).toHaveLength(1);
    expect(command).toMatch(/--disable-features=[^ ]*Translate/);
  });

  it('sets the Google API keys, so no "keys are missing" bar shows on the TV', () => {
    expect(kiosk).toMatch(/export GOOGLE_API_KEY=no GOOGLE_DEFAULT_CLIENT_ID=no GOOGLE_DEFAULT_CLIENT_SECRET=no/);
  });

  it('starts Chromium without an X display, so nothing wakes Xwayland', () => {
    expect(kiosk.slice(0, kiosk.indexOf('exec "$BROWSER"'))).toMatch(/^unset DISPLAY$/m);
  });

  it('is valid shell, like the other deploy scripts', () => {
    for (const script of ['deploy/kiosk.sh', 'deploy/install.sh', 'deploy/uninstall.sh', 'deploy/lean-session.sh']) {
      expect(spawnSync('bash', ['-n', script]).status, script).toBe(0);
    }
  });
});
