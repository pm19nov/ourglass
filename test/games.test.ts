import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { loadConfig } from '../server/src/config.js';
import { type InputActivity, JoystickActivity, jsEventsShowUse } from '../server/src/games/activity.js';
import { registerGameRoutes } from '../server/src/games/routes.js';
import { GAME_UNIT, GameBusyError, GameLauncher, threadCpuMs, type UnitRunner, type UnitState } from '../server/src/games/launcher.js';
import { GameLibrary, gameId } from '../server/src/games/library.js';
import { corePath, hasController, hdmiAudioDevice, retroarchConfig } from '../server/src/games/retroarch.js';
import {
  GAME_HANG_CPU_MS,
  GAME_HANG_MS,
  GAME_IDLE_MS,
  gamePackages,
  gameTitle,
  NO_CONTROLLER_GRACE_MS,
  shelfMove,
  shouldEndForHang,
  shouldEndForIdle,
  shouldEndForNoController,
  sortGames,
  SYSTEMS,
  systemFor,
} from '../shared/games.js';

describe('consoles', () => {
  it('know a game by its extension', () => {
    expect(systemFor('Super Mario Bros 3.nes')?.id).toBe('nes');
    expect(systemFor('Super Mario World (USA).SFC')?.id).toBe('snes');
    expect(systemFor('Aladdin.md')?.id).toBe('genesis');
    expect(systemFor('Pokemon.gbc')?.id).toBe('gba');
    expect(systemFor('notes.txt')).toBeNull();
    expect(systemFor('.hidden.nes')).toBeNull();
    expect(systemFor('noextension')).toBeNull();
  });

  it('let a folder named after a console decide, which makes zips playable', () => {
    expect(systemFor('snes/Mario World.zip')?.id).toBe('snes');
    expect(systemFor('Mega Drive/Aladdin.bin')?.id).toBe('genesis');
    expect(systemFor('Super_Nintendo/Kirby.sfc')?.id).toBe('snes');
    expect(systemFor('nes/sub/Contra.nes')?.id).toBe('nes');
    // A cover or an NES game in the SNES folder isn't an SNES game.
    expect(systemFor('snes/Mario World.png')).toBeNull();
    expect(systemFor('snes/Contra.nes')).toBeNull();
    // A zip anywhere else could be anything.
    expect(systemFor('Mario World.zip')).toBeNull();
  });

  it('have unique extensions, so a file is never two consoles', () => {
    const all = SYSTEMS.flatMap((s) => s.extensions);
    expect(new Set(all).size).toBe(all.length);
  });

  it('list the packages the installer needs, once each', () => {
    expect(gamePackages()).toEqual(['libretro-nestopia', 'libretro-snes9x', 'libretro-genesisplusgx', 'libretro-mgba']);
  });
});

describe('game titles', () => {
  it('drop region and dump tags and tidy file names', () => {
    expect(gameTitle('Super Mario World (USA) [!].sfc')).toBe('Super Mario World');
    expect(gameTitle('prince_of_persia.nes')).toBe('Prince Of Persia');
    expect(gameTitle('Legend of Zelda, The - A Link to the Past (USA).sfc')).toBe('Legend of Zelda, The - A Link to the Past');
    expect(gameTitle('Aladdin, The (Europe).md')).toBe('The Aladdin');
    expect(gameTitle('CONTRA.NES')).toBe('Contra');
    expect(gameTitle('Street Fighter II Turbo (USA) (Rev 1).sfc')).toBe('Street Fighter II Turbo');
    expect(gameTitle('(USA).nes')).toBe('(USA)');
  });

  it('sort by title, ignoring "The"', () => {
    const shelf = sortGames([
      { title: 'Zelda', systemName: 'SNES' },
      { title: 'The Aladdin', systemName: 'Mega Drive' },
      { title: 'Contra', systemName: 'NES' },
    ]);
    expect(shelf.map((g) => g.title)).toEqual(['The Aladdin', 'Contra', 'Zelda']);
  });
});

describe('moving on the shelf', () => {
  // 12 games in rows of 5: 0-4, 5-9, 10-11
  it('steps left and right, stopping at the ends', () => {
    expect(shelfMove(0, 12, 5, 'left')).toBe(0);
    expect(shelfMove(4, 12, 5, 'right')).toBe(5);
    expect(shelfMove(11, 12, 5, 'right')).toBe(11);
  });

  it('keeps the column going up and down, landing on the last game in a short last row', () => {
    expect(shelfMove(7, 12, 5, 'up')).toBe(2);
    expect(shelfMove(2, 12, 5, 'up')).toBe(2);
    expect(shelfMove(6, 12, 5, 'down')).toBe(11);
    expect(shelfMove(1, 12, 5, 'down')).toBe(6);
    expect(shelfMove(11, 12, 5, 'down')).toBe(11);
  });

  it('copes with an empty shelf and an index out of range', () => {
    expect(shelfMove(0, 0, 5, 'right')).toBe(0);
    expect(shelfMove(40, 12, 5, 'left')).toBe(10);
  });
});

describe('RetroArch', () => {
  const paths = { coreDir: '/cores', infoDir: '/info', savesDir: '/d/saves', statesDir: '/d/states', stateDir: '/d' };
  const cfg = retroarchConfig({ paths, audioDevice: 'hdmi:CARD=vc4hdmi0,DEV=0' });
  const value = (key: string) => new RegExp(`^${key} = "([^"]*)"$`, 'm').exec(cfg)?.[1];

  it('finds cores and their info, or it refuses to save states', () => {
    expect(value('libretro_directory')).toBe('/cores');
    expect(value('libretro_info_path')).toBe('/info');
    expect(corePath('/cores', 'snes9x')).toBe('/cores/snes9x_libretro.so');
  });

  it('saves a resume point when the game ends and loads it next time', () => {
    expect(value('savestate_auto_save')).toBe('true');
    expect(value('savestate_auto_load')).toBe('true');
    expect(value('savestate_directory')).toBe('/d/states');
    expect(value('sort_savestates_by_content_enable')).toBe('false');
  });

  it('quits when the game is closed, so Ourglass comes back', () => {
    expect(value('quit_on_close_content')).toBe('1');
    expect(value('config_save_on_exit')).toBe('false');
  });

  it('plays sound on the TV over HDMI, without PipeWire', () => {
    expect(value('audio_driver')).toBe('alsa');
    expect(value('audio_device')).toBe('hdmi:CARD=vc4hdmi0,DEV=0');
  });

  it('maps every pad the same way (SDL), with A confirming and the Xbox / PS button for the menu', () => {
    expect(value('input_joypad_driver')).toBe('sdl2');
    expect(value('input_autodetect_enable')).toBe('false');
    expect(value('input_player1_b_btn')).toBe('0'); // the bottom button is the RetroPad's B, like a SNES pad
    expect(value('input_player1_a_btn')).toBe('1');
    expect(value('input_player2_up_btn')).toBe('11');
    expect(value('input_player1_analog_dpad_mode')).toBe('1'); // the left stick works as the D-pad
    // ...which needs the stick's axes bound, since autodetect is off (without them the stick did nothing)
    expect(value('input_player1_l_x_plus_axis')).toBe('+0');
    expect(value('input_player1_l_x_minus_axis')).toBe('-0');
    expect(value('input_player1_l_y_plus_axis')).toBe('+1');
    expect(value('input_player1_l_y_minus_axis')).toBe('-1');
    expect(value('input_player2_l_x_plus_axis')).toBe('+0');
    expect(value('input_player2_r_y_minus_axis')).toBe('-3');
    expect(value('input_menu_toggle_btn')).toBe('5');
    expect(value('menu_swap_ok_cancel_buttons')).toBe('true');
    expect(value('input_enable_hotkey_btn')).toBe('4');
    expect(value('input_exit_emulator_btn')).toBe('6');
  });

  it('opens nothing to the network', () => {
    expect(value('network_cmd_enable')).toBe('false');
    expect(value('stdin_cmd_enable')).toBe('false');
  });

  it('picks the HDMI port the TV is on for sound', () => {
    expect(hdmiAudioDevice({ 'card1-HDMI-A-1': 'connected\n', 'card1-HDMI-A-2': 'disconnected\n' })).toBe('hdmi:CARD=vc4hdmi0,DEV=0');
    expect(hdmiAudioDevice({ 'card1-HDMI-A-1': 'disconnected\n', 'card1-HDMI-A-2': 'connected\n' })).toBe('hdmi:CARD=vc4hdmi1,DEV=0');
    expect(hdmiAudioDevice({})).toBe('hdmi:CARD=vc4hdmi0,DEV=0');
  });

  it('sees a controller only by its joystick handler (not a touchpad or motion sensor)', () => {
    const pad = 'N: Name="Xbox Wireless Controller"\nH: Handlers=kbd event4 js0 \n';
    const touchpad = 'N: Name="Wireless Controller Touchpad"\nH: Handlers=mouse1 event6 \n';
    expect(hasController(pad + '\n' + touchpad)).toBe(true);
    expect(hasController(touchpad)).toBe(false);
    expect(hasController('')).toBe(false);
  });
});

describe('the game library', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ourglass-games-'));
  const cacheDir = mkdtempSync(path.join(tmpdir(), 'ourglass-covers-'));
  mkdirSync(path.join(dir, 'snes', 'covers'), { recursive: true });
  mkdirSync(path.join(dir, '.trash'), { recursive: true });
  writeFileSync(path.join(dir, 'Contra (USA).nes'), 'x'.repeat(1024));
  writeFileSync(path.join(dir, 'snes', 'Super Mario World (USA).sfc'), 'x'.repeat(1024));
  writeFileSync(path.join(dir, 'snes', 'Super Mario World (USA).txt'), 'manual');
  writeFileSync(path.join(dir, 'empty.nes'), '');
  writeFileSync(path.join(dir, '.trash', 'Old.nes'), 'x');
  let now = 0;
  const library = new GameLibrary({ dir, cacheDir, minScanGapMs: 1000, now: () => now });

  it('finds the games, skipping empty, hidden and unknown files', async () => {
    const games = await library.list();
    expect(games.map((g) => [g.title, g.system, g.cover])).toEqual([
      ['Contra', 'nes', false],
      ['Super Mario World', 'snes', false],
    ]);
    expect(games[1]!.id).toBe(gameId('snes/Super Mario World (USA).sfc'));
  });

  it('notices a new game and a cover in a covers folder (after the scan gap)', async () => {
    await sharp({ create: { width: 600, height: 800, channels: 3, background: '#c33' } })
      .png()
      .toFile(path.join(dir, 'snes', 'covers', 'Super Mario World (USA).png'));
    writeFileSync(path.join(dir, 'Aladdin.md'), 'x'.repeat(1024));
    expect((await library.list()).length).toBe(2); // too soon to look again
    now += 2000;
    const games = await library.list();
    expect(games.map((g) => g.title)).toEqual(['Aladdin', 'Contra', 'Super Mario World']);
    const mario = games[2]!;
    expect(mario.cover).toBe(true);
    const cover = await library.cover(mario);
    expect(cover).not.toBeNull();
    const meta = await sharp(readFileSync(cover!)).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 360, 480]);
    expect(await library.cover(mario)).toBe(cover); // made once
  });

  it('is an empty shelf when the folder is missing', async () => {
    const missing = new GameLibrary({ dir: path.join(dir, 'nope'), cacheDir });
    expect(await missing.list()).toEqual([]);
  });
});

/**
 * systemd for the launcher's tests: one unit, started, stopped, killed or failed. `cpu` is its main thread's CPU time
 * in ms (null: can't be read, as on a machine without /proc).
 */
function fakeSystemd() {
  const calls: string[] = [];
  let state: UnitState = 'stopped';
  let cpu: number | null = null;
  const runner: UnitRunner = {
    async start(unit, _description, command, limits) {
      calls.push(`start ${unit} ${limits.memoryMaxMb} ${command.join(' ')}`);
      state = 'running';
    },
    async state() {
      return state;
    },
    async stop(unit) {
      calls.push(`stop ${unit}`);
      state = 'stopped';
    },
    async kill(unit) {
      calls.push(`kill ${unit}`);
      state = 'failed'; // what systemd makes of a SIGKILLed unit
    },
    async mainThreadCpuMs() {
      return state === 'running' ? cpu : null;
    },
    async reset() {
      calls.push('reset');
      if (state === 'failed') state = 'stopped';
    },
  };
  return { runner, calls, set: (s: UnitState) => (state = s), cpu: (ms: number | null) => (cpu = ms) };
}

describe('the game launcher', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ourglass-launch-'));
  const coreDir = path.join(dir, 'cores');
  mkdirSync(coreDir);
  writeFileSync(path.join(coreDir, 'nestopia_libretro.so'), '');
  const game = {
    id: 'aaaaaaaaaaaa',
    title: 'Contra',
    system: 'nes',
    systemName: 'NES',
    cover: false,
    file: '/games/Contra.nes',
    coverFile: null,
  };
  const snes = { ...game, id: 'bbbbbbbbbbbb', title: 'Mario', system: 'snes', file: '/games/Mario.sfc' };
  const library = { get: async (id: string) => [game, snes].find((g) => g.id === id) };

  function make(opts: { pads?: () => boolean; now?: () => number; activity?: InputActivity; log?: (m: string) => void } = {}) {
    const systemd = fakeSystemd();
    const stateDir = mkdtempSync(path.join(dir, 'state-'));
    const launcher = new GameLauncher({
      library,
      runner: systemd.runner,
      paths: { coreDir, infoDir: '/info', savesDir: path.join(stateDir, 'saves'), statesDir: path.join(stateDir, 'states'), stateDir },
      audioDevice: async () => 'hdmi:CARD=vc4hdmi0,DEV=0',
      controllerConnected: async () => opts.pads?.() ?? true,
      stateDir,
      pollMs: 60_000, // the tests call check() themselves
      ...(opts.now ? { now: opts.now } : {}),
      ...(opts.activity ? { activity: opts.activity } : {}),
      ...(opts.log ? { log: opts.log } : {}),
    });
    return { launcher, systemd, stateDir };
  }

  it('starts the game as its own unit with a memory ceiling, and writes RetroArch settings', async () => {
    const { launcher, systemd, stateDir } = make();
    const session = await launcher.play(game.id);
    expect(session.title).toBe('Contra');
    expect(systemd.calls.at(-1)).toBe(
      `start ${GAME_UNIT} 400 retroarch --config=${stateDir}/retroarch.cfg -L ${coreDir}/nestopia_libretro.so /games/Contra.nes`,
    );
    expect(readFileSync(path.join(stateDir, 'retroarch.cfg'), 'utf8')).toContain(`libretro_directory = "${coreDir}"`);
    expect(launcher.busy()).toBe(true);
    expect(launcher.status().playing?.title).toBe('Contra');
    await expect(launcher.play(game.id)).rejects.toBeInstanceOf(GameBusyError);
    launcher.close();
  });

  it('refuses a game whose console is not installed, with what to install', async () => {
    const { launcher } = make();
    await expect(launcher.play(snes.id)).rejects.toThrow(/libretro-snes9x/);
    expect(launcher.busy()).toBe(false);
  });

  it('notices the game quit from its own menu, and that a crash is a crash', async () => {
    const { launcher, systemd } = make();
    await launcher.play(game.id);
    systemd.set('stopped');
    await launcher.check();
    expect(launcher.status()).toMatchObject({ playing: null, ended: { title: 'Contra', reason: 'quit' } });

    await launcher.play(game.id);
    systemd.set('failed');
    await launcher.check();
    expect(launcher.status().ended?.reason).toBe('crashed');
    expect(systemd.calls.at(-1)).toBe('reset'); // so the next game can use the unit name again
  });

  it('stops a game when asked (its resume point is written by RetroArch on the way out)', async () => {
    const { launcher, systemd } = make();
    await launcher.play(game.id);
    await launcher.stop();
    expect(systemd.calls).toContain(`stop ${GAME_UNIT}`);
    expect(launcher.status()).toMatchObject({ playing: null, ended: { reason: 'stopped' } });
    await launcher.stop(); // nothing playing: nothing happens
  });

  it('ends a game nobody is holding a controller for, after the grace period', async () => {
    let now = 0;
    let pads = true;
    const { launcher } = make({ now: () => now, pads: () => pads });
    await launcher.play(game.id);
    pads = false;
    now = NO_CONTROLLER_GRACE_MS - 1000;
    await launcher.check();
    expect(launcher.busy()).toBe(true);
    now = NO_CONTROLLER_GRACE_MS + 1000;
    await launcher.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(launcher.status()).toMatchObject({ playing: null, ended: { reason: 'no-controller' } });
  });

  it('picks up a game still running after a server restart, and forgets one that ended meanwhile', async () => {
    const first = make();
    await first.launcher.play(game.id);
    first.launcher.close();
    const again = new GameLauncher({
      library,
      runner: first.systemd.runner,
      paths: { coreDir, infoDir: '/info', savesDir: '/s', statesDir: '/s', stateDir: first.stateDir },
      audioDevice: async () => 'x',
      controllerConnected: async () => true,
      stateDir: first.stateDir,
      pollMs: 60_000,
    });
    await again.recover();
    expect(again.status().playing?.title).toBe('Contra');
    again.close();

    first.systemd.set('stopped');
    const later = new GameLauncher({
      ...{ library },
      runner: first.systemd.runner,
      paths: { coreDir, infoDir: '', savesDir: '', statesDir: '', stateDir: first.stateDir },
      audioDevice: async () => 'x',
      controllerConnected: async () => true,
      stateDir: first.stateDir,
    });
    await later.recover();
    expect(later.busy()).toBe(false);
  });

  it('ends for no controller only after the grace period', () => {
    expect(shouldEndForNoController(0, NO_CONTROLLER_GRACE_MS - 1)).toBe(false);
    expect(shouldEndForNoController(0, NO_CONTROLLER_GRACE_MS)).toBe(true);
    expect(shouldEndForIdle(0, GAME_IDLE_MS - 1)).toBe(false);
    expect(shouldEndForIdle(0, GAME_IDLE_MS)).toBe(true);
    expect(shouldEndForHang(0, GAME_HANG_MS - 1)).toBe(false);
    expect(shouldEndForHang(0, GAME_HANG_MS)).toBe(true);
  });

  it("reads a thread's CPU time from /proc, whatever its name", () => {
    // A real line from the Pi (RetroArch's main thread, 4.34 s of CPU), and one whose name has spaces and brackets.
    const line =
      '22132 (retroarch) S 1212 22132 22132 0 -1 4194560 9182 0 3 0 401 33 0 0 20 0 3 0 34883881 456740864 16903 18446744073709551615';
    expect(threadCpuMs(line)).toBe(4_340);
    expect(threadCpuMs(line.replace('(retroarch)', '(a (b) c)'))).toBe(4_340);
    expect(threadCpuMs('garbage')).toBeNull();
  });

  it('ends a game nobody has played for a while, though the controller is still on (PlayStation)', async () => {
    let now = 0;
    let used: boolean | null = false;
    let closed = 0;
    const activity: InputActivity = { poll: () => used, close: () => void closed++ };
    const { launcher } = make({ now: () => now, activity });
    await launcher.play(game.id);
    now = GAME_IDLE_MS / 2;
    used = true; // a press halfway: the clock starts again from here
    await launcher.check();
    used = false;
    now = GAME_IDLE_MS + 1000;
    await launcher.check();
    expect(launcher.busy()).toBe(true);
    now = GAME_IDLE_MS * 1.5 + 1000;
    await launcher.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(launcher.status()).toMatchObject({ playing: null, ended: { reason: 'idle' } });
    expect(closed).toBeGreaterThan(0); // no device stays open between games
  });

  it('never ends a game as idle when it cannot tell (no readable pad)', async () => {
    let now = 0;
    const { launcher } = make({ now: () => now, activity: { poll: () => null, close: () => {} } });
    await launcher.play(game.id);
    now = GAME_IDLE_MS * 3;
    await launcher.check();
    expect(launcher.busy()).toBe(true);
    launcher.close();
  });

  it('kills a frozen game and says so, though someone keeps pressing buttons on it', async () => {
    let now = 0;
    const logs: string[] = [];
    const { launcher, systemd } = make({ now: () => now, activity: { poll: () => true, close: () => {} }, log: (m) => logs.push(m) });
    await launcher.play(game.id);
    systemd.cpu(1_000);
    await launcher.check(); // the first reading: the mark to measure from
    for (now = 2_000; now < GAME_HANG_MS; now += 2_000) {
      systemd.cpu(1_000 + now / 1_000); // a trickle: 1 ms of CPU a second (a running game uses 100–400)
      await launcher.check();
      expect(launcher.busy()).toBe(true);
    }
    now = GAME_HANG_MS;
    await launcher.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(systemd.calls).toContain(`kill ${GAME_UNIT}`); // not a stop: a frozen RetroArch ignores SIGTERM
    expect(systemd.calls).not.toContain(`stop ${GAME_UNIT}`);
    expect(launcher.status()).toMatchObject({ playing: null, ended: { title: 'Contra', reason: 'froze' } });
    expect(logs).toContain('games: frozen, ending "Contra"');
    expect(systemd.calls.at(-1)).toBe('reset'); // the killed unit is failed: forgotten, so the next game can start
  });

  it('never ends a running game as frozen, nor one whose CPU time cannot be read', async () => {
    let now = 0;
    const { launcher, systemd } = make({ now: () => now });
    await launcher.play(game.id);
    for (now = 0; now <= GAME_HANG_MS * 4; now += 2_000) {
      systemd.cpu(now / 10); // 10% of a core: an NES game
      await launcher.check();
    }
    expect(launcher.busy()).toBe(true);

    systemd.cpu(null); // no /proc, or the unit's MainPID not known: can't tell, so never
    for (; now <= GAME_HANG_MS * 8; now += 2_000) await launcher.check();
    expect(launcher.busy()).toBe(true);

    systemd.cpu(5); // a new process (less CPU than before) starts a fresh mark rather than looking frozen
    await launcher.check();
    now += GAME_HANG_MS - 1;
    systemd.cpu(5 + GAME_HANG_CPU_MS);
    await launcher.check();
    expect(launcher.busy()).toBe(true);
    launcher.close();
  });

  it('starts one game from a double press, never two', async () => {
    const { launcher, systemd } = make();
    const results = await Promise.allSettled([launcher.play(game.id), launcher.play(game.id)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: expect.any(GameBusyError) });
    expect(systemd.calls.filter((c) => c.startsWith('start'))).toHaveLength(1);
    launcher.close();
  });

  it('ends a game once, however many checks look at the same moment', async () => {
    const logs: string[] = [];
    const { launcher, systemd } = make({ log: (m) => logs.push(m) });
    await launcher.play(game.id);
    systemd.set('stopped');
    await Promise.all([launcher.check(), launcher.check(), launcher.stop('stopped')]);
    expect(logs.filter((m) => m.includes('ended'))).toHaveLength(1);
    expect(launcher.busy()).toBe(false);
  });
});

describe('controller activity (joystick devices)', () => {
  /** One struct js_event: u32 time, s16 value, u8 type, u8 number. */
  const ev = (type: number, value: number, number = 0) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(1234, 0);
    b.writeInt16LE(value, 4);
    b.writeUInt8(type, 6);
    b.writeUInt8(number, 7);
    return b;
  };
  const BUTTON = 0x01;
  const AXIS = 0x02;
  const INIT = 0x80;

  it('counts a press or a real push, not the opening snapshot, a release or a resting stick', () => {
    const has = (...events: Buffer[]) => {
      const b = Buffer.concat(events);
      return jsEventsShowUse(b, b.length);
    };
    expect(has(ev(BUTTON | INIT, 0), ev(AXIS | INIT, -32767, 2), ev(BUTTON | INIT, 1, 3))).toBe(false);
    expect(has(ev(BUTTON, 0))).toBe(false);
    expect(has(ev(AXIS, 3000))).toBe(false);
    expect(has(ev(AXIS, -32767, 7))).toBe(true); // D-pad (a hat)
    expect(has(ev(BUTTON, 1, 9))).toBe(true);
    expect(jsEventsShowUse(Buffer.concat([ev(AXIS, 0), ev(BUTTON, 1)]), 12)).toBe(false); // half an event is ignored
  });

  it('reads every pad since the last look, leaves out motion sensors, and notices a pad going', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ourglass-js-'));
    const dev = path.join(dir, 'dev');
    const sys = path.join(dir, 'sys');
    mkdirSync(dev);
    for (const [js, name] of [
      ['js0', 'Wireless Controller'],
      ['js1', 'Wireless Controller Motion Sensors'],
    ]) {
      mkdirSync(path.join(sys, js!, 'device'), { recursive: true });
      writeFileSync(path.join(sys, js!, 'device', 'name'), `${name}\n`);
    }
    const activity = new JoystickActivity(dev, sys);
    expect(activity.poll()).toBeNull(); // no pad at all

    writeFileSync(path.join(dev, 'js0'), Buffer.concat([ev(BUTTON | INIT, 0), ev(AXIS | INIT, 0)]));
    writeFileSync(path.join(dev, 'js1'), ev(AXIS, 20000));
    expect(activity.poll()).toBe(false);
    appendFileSync(path.join(dev, 'js1'), ev(AXIS, -20000)); // the sensors move: still nobody playing
    expect(activity.poll()).toBe(false);
    appendFileSync(path.join(dev, 'js0'), Buffer.concat([ev(BUTTON, 1, 0), ev(BUTTON, 0, 0)]));
    expect(activity.poll()).toBe(true);
    expect(activity.poll()).toBe(false); // read once only

    rmSync(path.join(dev, 'js0'));
    expect(activity.poll()).toBeNull();
    activity.close();
  });
});

describe('Games settings', () => {
  const base = { LATITUDE: '1', LONGITUDE: '1', DATA_DIR: '/data' };
  it('are off by default, with the games folder in the data folder', () => {
    const c = loadConfig(base).games;
    expect(c).toMatchObject({ enabled: false, dir: '/data/games', stateDir: '/data/games-state', audioDevice: null });
  });

  it('turn on, take a folder and an ALSA device, and refuse anything else as a device', () => {
    const c = loadConfig({ ...base, GAMES: 'on', GAMES_DIR: '/media/usb/games', GAMES_AUDIO_DEVICE: 'hdmi:CARD=vc4hdmi1,DEV=0' }).games;
    expect(c).toMatchObject({ enabled: true, dir: '/media/usb/games', audioDevice: 'hdmi:CARD=vc4hdmi1,DEV=0' });
    expect(() => loadConfig({ ...base, GAMES_AUDIO_DEVICE: 'hw:0; rm -rf /' })).toThrow(/ALSA device/);
    expect(() => loadConfig({ ...base, GAMES: 'maybe' })).toThrow(/GAMES must be one of/);
  });
});

describe('the games API', () => {
  async function api() {
    const dir = mkdtempSync(path.join(tmpdir(), 'ourglass-api-'));
    writeFileSync(path.join(dir, 'Contra.nes'), 'x'.repeat(100));
    const coreDir = path.join(dir, 'cores');
    mkdirSync(coreDir);
    writeFileSync(path.join(coreDir, 'nestopia_libretro.so'), '');
    const library = new GameLibrary({ dir, cacheDir: path.join(dir, 'covers') });
    const systemd = fakeSystemd();
    const launcher = new GameLauncher({
      library,
      runner: systemd.runner,
      paths: { coreDir, infoDir: '/i', savesDir: path.join(dir, 's'), statesDir: path.join(dir, 't'), stateDir: dir },
      audioDevice: async () => 'x',
      controllerConnected: async () => true,
      stateDir: dir,
      pollMs: 60_000,
    });
    const app = Fastify();
    registerGameRoutes(app, library, launcher);
    return { app, launcher, systemd, id: gameId('Contra.nes') };
  }

  it('lists the shelf and what is playing', async () => {
    const { app, id } = await api();
    const state = (await app.inject('/api/games')).json();
    expect(state).toEqual({
      enabled: true,
      games: [{ id, title: 'Contra', system: 'nes', systemName: 'NES', cover: false }],
      playing: null,
      ended: null,
    });
    expect(JSON.stringify(state)).not.toContain('/'); // no paths leave the server
  });

  it('starts and stops games only from the display itself', async () => {
    const { app, launcher, id } = await api();
    const play = (remoteAddress: string) => app.inject({ method: 'POST', url: `/api/games/${id}/play`, remoteAddress });
    expect((await play('192.168.1.9')).statusCode).toBe(403);
    expect(launcher.busy()).toBe(false);
    expect((await play('127.0.0.1')).json()).toMatchObject({ id, title: 'Contra' });
    expect((await play('127.0.0.1')).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/games/stop', remoteAddress: '192.168.1.9' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/games/stop', remoteAddress: '127.0.0.1' })).statusCode).toBe(204);
    expect(launcher.busy()).toBe(false);
    launcher.close();
  });

  it('turns away unknown ids and missing covers', async () => {
    const { app, id } = await api();
    expect((await app.inject({ method: 'POST', url: '/api/games/../../etc/play' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/games/abcdefabcdef/play' })).statusCode).toBe(404);
    expect((await app.inject(`/api/games/${id}/cover.jpg`)).statusCode).toBe(404);
  });
});
