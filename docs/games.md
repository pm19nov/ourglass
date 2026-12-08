# Games mode

Retro games on the family TV, played with an Xbox or PlayStation controller. Ourglass stays the calendar: the
controller's **Xbox / PS button** opens the games shelf, **A** plays, and when the game ends the calendar comes back.

```
Calendar ──Xbox/PS──► Games shelf ──A──► the game (RetroArch, full screen, sound on the TV)
   ▲                     │  ▲                 │ Xbox/PS: menu (Resume · Save · Quit)
   └──B / 2 min idle─────┘  └─── game ends ───┘ View + Menu (Share + Options): quit
```

Supported consoles (shared/games.ts): **NES**, **SNES**, **Mega Drive / Genesis** (and Master System, Game Gear),
**Game Boy / Color / Advance**. A Pi 4 plays all of them at full speed.

## Turning it on

1. Set `GAMES=on` in `.env` (or `~/ourglass/.env` on the Pi).
2. Install, or deploy again (`npm run deploy`). The installer adds RetroArch and one emulator core per console from
   Raspberry Pi OS's own packages: about 0.5 GB on the SD card, and no memory at all until a game runs.
3. Pair a controller (below) and put games in the games folder.

## Adding games

Put game files in `~/ourglass/data/games` (or `GAMES_DIR`). Any layout works; sub-folders are fine:

```
games/
  Contra (USA).nes
  snes/
    Super Mario World (USA).sfc
    covers/Super Mario World (USA).png     ← a cover (optional)
  Mega Drive/
    Aladdin (USA).zip                     ← zips work inside a console's folder
```

- **Which console** comes from the extension (`.nes`, `.sfc`, `.smc`, `.md`, `.gen`, `.gba`, …), or from a folder named
  after the console (`nes`, `snes`, `genesis`, `Mega Drive`, `gba`, …), which also makes `.zip` and `.bin` files work.
- **The title** is the file name, tidied: `Super Mario World (USA) [!].sfc` shows as "Super Mario World".
- **A cover** is a picture with the same name as the game (`.png`, `.jpg` or `.webp`), next to it or in a `covers`
  folder beside it. It's resized once for the TV. Games without one show a 🎮 tile.
- New games appear on the shelf by themselves (the folder is checked whenever the shelf opens).

Copy files over the network with `scp`, or from a USB stick: `cp -r /media/$USER/<stick>/games/* ~/ourglass/data/games/`.

**Only use games you own.** Many 90s games have no legal download: copy your own cartridges with a cartridge reader,
or use the many games published free and legally by their authors (homebrew), e.g. on itch.io.

## Playing

| | Controller |
|---|---|
| Open the shelf | Xbox / PS button |
| Choose | D-pad or left stick |
| Play | A (✕ on PlayStation) |
| Close the shelf | B (○) or the Xbox / PS button |
| In a game: menu (Resume, Save state, Load state, Quit) | Xbox / PS button |
| In a game: quit straight back to Ourglass | View + Menu together (Share + Options) |

The face buttons sit where the console's own pad had them: on an NES game, the controller's A (bottom) is the NES B
button and B (right) is the NES A button. The left stick works as the D-pad. Two players work with two controllers.

**It saves your place.** Ending a game, however it ends, writes a resume point; starting the same game again picks up
where you left off. In-game saves (battery saves) are kept too, in `~/ourglass/data/games-state`.

**Nobody playing?** The game is saved and ended, and the calendar comes back, when no controller has been connected for
2 minutes (an Xbox controller switches itself off after 15 idle minutes), or when nobody has pressed anything for 20
minutes (a PlayStation controller stays on until its battery runs out, so the server watches the buttons too).

**A game froze?** Ourglass notices within about 15 seconds (a running game always keeps the Pi busy drawing it; a
frozen one doesn't), closes it and goes back to the shelf: "The game froze, so it was closed". A frozen game can't
save, so it resumes from the time before.

## Controllers

Any controller Linux knows as a gamepad should work, and every connected controller drives the display (a second one
left on never gets in the way). Tested on a Pi 4:

- **Xbox Series X|S controller (model 1914)**, real hardware over Bluetooth: pairing, the display, games.
- **DualShock 4 (PS4) and DualSense (PS5)**, emulated: virtual devices identical to what Linux's `hid-playstation`
  driver makes for a real one over Bluetooth (the pad, its touchpad and its motion sensors, with the same names, ids
  and buttons). Checked through the whole path on the Pi: Chromium gives both the standard layout (✕ = A, ○ = B,
  PS = the Xbox button), RetroArch's SDL reads them as "PS4 Controller" / "PS5 Controller" with every button right,
  the touchpad doesn't move a pointer, and on the real kiosk PS opened the shelf, ✕ started a game, Create + Options
  quit it and ○ closed the shelf. Not yet tried with a real PlayStation controller.
- Expected to work the same way, not yet tried: the Xbox One S controller (1708).

A controller of an unknown make still gets the basics on the display (its bottom and right face buttons as OK and
Back, and the left stick).

To check a change without a PlayStation controller, `scripts/virtual-pad.py` makes the same virtual DualShock 4 or
DualSense on the Pi and presses its buttons: `sudo python3 scripts/virtual-pad.py dualsense w:3000 p:ps w:1500 p:cross`
opens the shelf on the TV and plays the highlighted game. Over Bluetooth a controller pairs once, then
reconnects when switched on. Older Xbox One controllers (1537, 1697) have no Bluetooth: use a USB cable.

| Controller | Pairing mode |
|---|---|
| Xbox Series / Xbox One S | Turn it on (Xbox button), then hold the small pair button on top until the logo blinks fast |
| PlayStation 4 (DualShock 4) | Hold **Share** and **PS** together until the light bar flashes quickly |
| PlayStation 5 (DualSense) | Hold **Create** and **PS** together until the light around the touchpad flashes quickly |

Then pair from the Pi, in **one** `bluetoothctl` session (so something answers the controller's pairing request):

```
bluetoothctl
agent NoInputNoOutput
default-agent
scan on          # wait for its name ("Xbox Wireless Controller", "Wireless Controller", "DualSense Wireless Controller")
scan off         # stop scanning before pairing: on a Pi 4, Wi-Fi and Bluetooth share one radio
pair XX:XX:XX:XX:XX:XX
trust XX:XX:XX:XX:XX:XX
connect XX:XX:XX:XX:XX:XX
```

- If `bluetoothctl show` says `Powered: no` and `power on` fails, Bluetooth is blocked:
  `echo 0 | sudo tee /sys/class/rfkill/rfkill0/soft` (the Pi remembers it).
- A controller may first show only as its address; `info XX:XX:…` says `Icon: input-gaming`.
- A PlayStation controller's touchpad is also a mouse; the installer stops it from moving a pointer on the TV
  (`deploy/ourglass-controllers.rules`).
- Pairing with the Pi doesn't unpair the controller from its console: an Xbox controller remembers one Xbox and one
  Bluetooth device. To play on the console again, press its pair button near the console.

## What it costs

Nothing while no game is running: RetroArch isn't started until you press A. While a game runs (measured on a 2 GB Pi
4): about 90 MB of memory and 10–40% of one core (NES lightest, Game Boy Advance heaviest), with a hard ceiling of
400 MB. The calendar's browser stays open behind the game but rests (no photo changes, no controller reading), so
switching back is instant. Sound goes straight to the TV over HDMI; the lean kiosk session's audio service stays off.

## How it works

- `shared/games.ts`: the consoles (extensions, core, package), titles, shelf order and moves. Adding a console is one
  entry there; the installer installs its package.
- `server/src/games/library.ts`: scans the folder when it changes, makes covers.
- `server/src/games/launcher.ts`: runs each game as its own systemd user unit, `ourglass-game.service` (memory
  ceiling, survives a server restart, stopped with SIGTERM so RetroArch saves). Checks every 2 s whether it ended,
  ends it when no controller is left, and kills it (SIGKILL) when RetroArch's main thread has stopped using CPU: frozen.
- `server/src/games/retroarch.ts`: RetroArch's whole configuration, written by Ourglass for each game.
- `web/src/games.ts`: the shelf. While a game plays, the watchdog doesn't restart the browser and the TV's evening
  switch-off waits for the game to end.

## Troubleshooting

- **No sound:** set `GAMES_AUDIO_DEVICE`, e.g. `hdmi:CARD=vc4hdmi1,DEV=0` if the TV is on the Pi's second HDMI port
  (`aplay -L | grep hdmi` lists them).
- **"… games need libretro-…":** `GAMES=on` was set after installing; run `~/ourglass/current/deploy/install.sh`.
- **A game won't start:** `journalctl --user -u ourglass-game -n 50` shows RetroArch's messages.
- **Stuck in a game:** `systemctl --user stop ourglass-game` (it saves first). A frozen one ends by itself.
- **A game freezes every time:** some games do, in RetroArch on the Pi. Super Tilt Bro (a PAL NES game) froze a few
  seconds in, every time, while other NES games ran fine. Ourglass closes it; there's no setting that saves it.
