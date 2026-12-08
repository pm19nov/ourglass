/**
 * RetroArch, the emulator front end Games mode runs (Debian's `retroarch` package with one libretro core per console).
 *
 * Ourglass writes RetroArch's whole configuration itself, so nothing depends on what RetroArch would pick: tuned for a
 * Pi 4 and a TV across the room, and learned on a real Pi:
 * - `libretro_directory` must be the system's core folder, or RetroArch can't find the core's info file and refuses
 *   to save states ("Core does not support save states"), which breaks resuming a game;
 * - `quit_on_close_content`: closing the game from RetroArch's menu quits RetroArch, so Ourglass comes back (otherwise
 *   RetroArch's own menu stays on the TV);
 * - sound goes straight to the TV's HDMI port through ALSA: the lean kiosk session has no PipeWire, and needs none;
 * - one controller layout for every pad: SDL2's game-controller database knows Xbox, PlayStation 4 and 5 pads and
 *   presents them all the same way (SDL_GameControllerButton order), so these binds fit all of them.
 */
import { readdir, readFile } from 'node:fs/promises';

export interface RetroArchPaths {
  /** Where the libretro cores are installed. */
  coreDir: string;
  /** Debian's core info files (what each core supports, e.g. save states). */
  infoDir: string;
  /** Battery saves (.srm), resume points (.state.auto), RetroArch's own small files: all under Ourglass's data. */
  savesDir: string;
  statesDir: string;
  stateDir: string;
}

export const DEBIAN_RETROARCH = { coreDir: '/usr/lib/aarch64-linux-gnu/libretro', infoDir: '/usr/share/libretro/info' };

/** The core library for a console's core name. */
export function corePath(coreDir: string, core: string): string {
  return `${coreDir}/${core}_libretro.so`;
}

// SDL_GameControllerButton: A B X Y BACK GUIDE START LEFTSTICK RIGHTSTICK LEFTSHOULDER RIGHTSHOULDER DPAD_UP DOWN LEFT RIGHT
const SDL = { a: 0, b: 1, x: 2, y: 3, back: 4, guide: 5, start: 6, ls: 7, rs: 8, lb: 9, rb: 10, up: 11, down: 12, left: 13, right: 14 };

/**
 * The retroarch.cfg Ourglass runs games with. RetroArch's "RetroPad" is laid out like a SNES pad (B bottom, A right,
 * Y left, X top), which is where the face buttons of an Xbox or PlayStation pad physically are.
 */
export function retroarchConfig(opts: { paths: RetroArchPaths; audioDevice: string }): string {
  const { paths, audioDevice } = opts;
  const settings: Record<string, string | number | boolean> = {
    // Picture: full screen on the TV, drawn by the GPU (GLES 3.1 on a Pi 4), in step with the screen.
    video_driver: 'gl',
    video_fullscreen: true,
    video_vsync: true,
    video_threaded: false, // a second thread costs latency and a core; these consoles don't need it
    video_smooth: false, // crisp pixels
    video_scale_integer: false,
    video_font_enable: true, // the brief "saved" / "loaded" notices
    // Sound: straight to the TV over HDMI.
    audio_driver: 'alsa',
    audio_device: audioDevice,
    audio_latency: 64,
    // Controllers (SDL2's database: Xbox, PS4, PS5, …) and the keyboard (Wayland).
    input_driver: 'wayland',
    input_joypad_driver: 'sdl2',
    input_autodetect_enable: false, // our binds below, for every pad
    input_max_users: 2,
    menu_swap_ok_cancel_buttons: true, // A (bottom) confirms in RetroArch's menu, as everywhere else
    quit_press_twice: false,
    // Hotkeys: the Xbox / PS button opens RetroArch's menu (Resume, Save, Quit); View + Menu (Share + Options)
    // quits straight back to Ourglass.
    input_menu_toggle_btn: SDL.guide,
    input_enable_hotkey_btn: SDL.back,
    input_exit_emulator_btn: SDL.start,
    // Pick up where you left off: a resume point is written when the game ends and loaded when it starts.
    savestate_auto_save: true,
    savestate_auto_load: true,
    savestate_thumbnail_enable: false,
    quit_on_close_content: 1,
    // Light and quiet: the simplest menu, no rewind buffer, no history or playlists written, no network.
    menu_driver: 'rgui',
    rgui_show_start_screen: false,
    rewind_enable: false,
    run_ahead_enabled: false,
    history_list_enable: false,
    content_runtime_log: false,
    pause_nonactive: false, // the kiosk browser behind must not pause the game
    config_save_on_exit: false, // this file is Ourglass's: RetroArch never rewrites it
    network_cmd_enable: false,
    stdin_cmd_enable: false,
    core_updater_buildbot_cores_url: '',
    menu_show_core_updater: false,
    menu_show_online_updater: false,
    log_verbosity: false,
    // Where things live.
    libretro_directory: paths.coreDir,
    libretro_info_path: paths.infoDir,
    savefile_directory: paths.savesDir,
    savestate_directory: paths.statesDir,
    sort_savefiles_enable: false,
    sort_savestates_enable: false,
    sort_savefiles_by_content_enable: false,
    sort_savestates_by_content_enable: false,
    system_directory: `${paths.stateDir}/system`,
    core_options_path: `${paths.stateDir}/core-options.cfg`,
    playlist_directory: `${paths.stateDir}/playlists`,
    screenshot_directory: `${paths.stateDir}/screenshots`,
    rgui_config_directory: paths.stateDir,
    input_remapping_directory: `${paths.stateDir}/remaps`,
    cache_directory: `${paths.stateDir}/cache`,
  };
  const binds: Record<string, number> = {
    b: SDL.a,
    a: SDL.b,
    y: SDL.x,
    x: SDL.y,
    select: SDL.back,
    start: SDL.start,
    l: SDL.lb,
    r: SDL.rb,
    l3: SDL.ls,
    r3: SDL.rs,
    up: SDL.up,
    down: SDL.down,
    left: SDL.left,
    right: SDL.right,
  };
  const axes: Record<string, string> = {
    l_x_plus: '+0',
    l_x_minus: '-0',
    l_y_plus: '+1',
    l_y_minus: '-1',
    r_x_plus: '+2',
    r_x_minus: '-2',
    r_y_plus: '+3',
    r_y_minus: '-3',
  };
  const lines = ['# Written by Ourglass for each game (server/src/games/retroarch.ts). Edits here are overwritten.'];
  for (const [k, v] of Object.entries(settings)) lines.push(`${k} = "${typeof v === 'boolean' ? String(v) : v}"`);
  for (const player of [1, 2]) {
    for (const [k, v] of Object.entries(binds)) lines.push(`input_player${player}_${k}_btn = "${v}"`);
    // The sticks' axes must be bound here too (autodetect is off): without them the left stick does nothing, and
    // analog_dpad_mode has no stick to turn into the D-pad. SDL's order: left x, left y, right x, right y (down is +).
    for (const [k, v] of Object.entries(axes)) lines.push(`input_player${player}_${k}_axis = "${v}"`);
    // The left stick works as the D-pad too (90s games are D-pad games), and the triggers as L2 / R2.
    lines.push(`input_player${player}_analog_dpad_mode = "1"`);
    lines.push(`input_player${player}_l2_axis = "+4"`, `input_player${player}_r2_axis = "+5"`);
    lines.push(`input_player${player}_joypad_index = "${player - 1}"`);
  }
  return lines.join('\n') + '\n';
}

/**
 * The ALSA device for the HDMI port the TV is on. The Pi 4's ports are DRM connectors HDMI-A-1 and HDMI-A-2 and ALSA
 * cards vc4hdmi0 and vc4hdmi1; `hdmi:` (not `hw:`) converts to the IEC958 format the vc4 HDMI audio needs.
 * `connectors` maps connector names (e.g. "card1-HDMI-A-1") to their status file's content.
 */
export function hdmiAudioDevice(connectors: Record<string, string>): string {
  const connected = Object.entries(connectors)
    .filter(([, status]) => status.trim() === 'connected')
    .map(([name]) => /HDMI-A-(\d+)$/.exec(name)?.[1])
    .filter((n): n is string => n !== undefined)
    .sort();
  const port = connected.length > 0 ? Number(connected[0]) - 1 : 0;
  return `hdmi:CARD=vc4hdmi${port},DEV=0`;
}

/** Reads /sys/class/drm for hdmiAudioDevice. */
export async function detectHdmiAudioDevice(drm = '/sys/class/drm'): Promise<string> {
  const connectors: Record<string, string> = {};
  try {
    for (const name of await readdir(drm)) {
      if (!name.includes('HDMI')) continue;
      connectors[name] = await readFile(`${drm}/${name}/status`, 'utf8').catch(() => '');
    }
  } catch {
    // Not a Pi (or no DRM): the default below.
  }
  return hdmiAudioDevice(connectors);
}

/**
 * Whether a game controller is connected, from /proc/bus/input/devices: any device the kernel gives a joystick
 * handler (js0, js1…). Motion sensors and touchpads of PlayStation pads have none.
 */
export function hasController(devices: string): boolean {
  return /^H: Handlers=.*\bjs\d+\b/m.test(devices);
}

export async function controllerConnected(file = '/proc/bus/input/devices'): Promise<boolean> {
  try {
    return hasController(await readFile(file, 'utf8'));
  } catch {
    return true; // can't tell (not Linux): never end a game for it
  }
}
