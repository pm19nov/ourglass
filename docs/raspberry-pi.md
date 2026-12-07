# Raspberry Pi setup

This takes you from a blank SD card to a display that starts itself at boot and recovers from crashes on its own.
It takes about 30 minutes.

> **Status:** the install script, systemd units and watchdog logic are tested on macOS and Linux. Fault injection has
> been run with the watchdog in `--dry-run` mode. Please report anything that behaves differently on your Pi model.

## Hardware

| Item | Notes |
|---|---|
| **Raspberry Pi 4, 400 or 5**, 2 GB or more | The Pi 400 (a Pi 4 inside a keyboard) is often the cheapest and has a built-in heatsink. |
| **Official or good 3 A USB-C power supply** (5 A for a Pi 5) | Never a phone charger. Low voltage causes crashes and SD-card corruption; the stats pill shows ⚡ *Low power* when it happens. |
| **microSD card**, 32 GB, A1-rated | A spare, cloned card makes recovery a two-minute swap. |
| **Micro-HDMI to HDMI cable** | Use the HDMI port next to the power input (port 0): it carries HDMI-CEC. |
| A TV or monitor | Output **1080p**. A 4K TV upscales 1080p cleanly; 4K output is too heavy for a Pi 4-class GPU. |

You don't need a case fan, a touch screen or a mouse.

## 1. Prepare the SD card

In [Raspberry Pi Imager](https://www.raspberrypi.com/software/), choose **Raspberry Pi OS (64-bit)** with the desktop
(Bookworm or later). In the settings (⚙), set:
- a username and password;
- your Wi-Fi network;
- SSH turned on, so you can do the next step from your computer.

### Mac on macOS 12 or older (Imager 2 needs macOS 13)

Raspberry Pi Imager 2 writes the settings in the format the current Raspberry Pi OS expects. Older Imager versions (1.9.x, which
run on macOS 12) write the OS but skip Wi-Fi, login and SSH on it. Instead:

1. In Imager 1.9.6, choose **Raspberry Pi OS (64-bit)** and your card, and answer **No** to "apply OS customisation settings?".
2. When it finishes, take the card out and put it back in (the Mac shows a disk called **bootfs**).
3. In this project folder run `npm run card`. It asks for Wi-Fi, a username and password (hidden), the Pi's name and the time
   zone, adds an SSH key so your Mac can connect without a password, and writes them to the card in Imager 2's format.
   The login password is stored only as a hash. Then it ejects the card.

## 2. Install (one line)

Boot the Pi, connect over SSH (`ssh you@raspberrypi.local`) or open its terminal, and run:

```bash
curl -fsSL https://raw.githubusercontent.com/pm19nov/ourglass/main/scripts/install-pi.sh | bash
```

The installer:
- installs Node.js 22, Chromium, git and a colour-emoji font;
- downloads the latest [release](https://github.com/pm19nov/ourglass/releases) (already built and tested, checksum
  verified), installs its dependencies, then switches to it with a health check (see [Updating](#updating));
- turns on desktop auto-login and turns off screen blanking;
- sets up the services and watchdogs (below).

It is safe to run again: that's also how you **update**. Options (put them before `bash`, e.g. `| OURGLASS_VERSION=v0.2.0 bash`):

| Option | What it does |
|---|---|
| `OURGLASS_VERSION=v0.2.0` | Install that release instead of the latest; also how you go back to an older one, or try a pre-release. |
| `OURGLASS_REF=main` | Build a branch or tag from source on the Pi instead (slower; for trying unreleased changes). |
| `OURGLASS_REPO=<git url>` | Install from a fork: its latest release, or built from source if it has none. |
| `OURGLASS_DIR` | Install folder (default `~/ourglass`). |
| `OURGLASS_NO_SYSTEM=1` | Don't change desktop and system settings. |

## 3. Set up from your phone

Reboot (`sudo reboot`). The TV shows a **QR code**. Scan it with your phone's camera; the phone must be on the same Wi-Fi. On your phone:
- search for your city (this fills in the location and time zone);
- pick °F/°C, 12/24-hour and the week start;
- add calendar links, iCloud accounts and photos.

**Save**, and the screen restarts with your settings.

To change something later, use the TV remote (or a keyboard's arrows, Enter and Esc): press any arrow to highlight
things, move to the stats pill at the top left, press OK to open the device card, then OK on **⚙ Change settings**. The
QR code shows again for 30 minutes, or until you save. Back closes it.

The remote works everywhere else too: OK opens whatever is highlighted full screen (◀ ▶ step to the next one, ▲ ▼
scroll), and ◀ ▶ past the edge of the screen, or on the page dots at the bottom, slide to the next screen. Back steps
out; the display returns to its schedule by itself after a quiet spell. Over SSH, `cd ~/ourglass && npm run setup` does the same.
You can also edit `~/ourglass/.env` directly ([docs/configuration.md](configuration.md)), then run `systemctl --user restart ourglass`.

### What gets installed

`deploy/install.sh` (run by the installer) sets up three systemd **user** services (no root processes) that start at boot:

| Service | What it does |
|---|---|
| `ourglass` | The server: Node, with a heap cap of 256 MB and a hard memory limit of 600 MB, running at lower priority than the browser. |
| `ourglass-kiosk` | Chromium in kiosk mode, with a memory ceiling of 55% of the Pi's RAM. It waits until the server answers, so it never shows a "can't connect" page. |
| `ourglass-watchdog` | Restarts the server or the browser when they are running but no longer working. |

With `--system` (the installer's default), it also:
- turns on the Pi's **hardware watchdog**, which reboots the Pi within about 15 s if the whole system freezes;
- keeps logs in RAM (64 MB), which saves wear on the SD card;
- turns on the kernel's memory controller (Raspberry Pi kernels ship with it off), so the services' memory ceilings are enforced.

The installer also hides the mouse pointer (an invisible pointer theme; install with `OURGLASS_SHOW_CURSOR=1` to keep it)
and sets the screen to **1080p** (saved in Raspberry Pi OS's display settings, so it holds across reboots). On a 4K TV, the Pi otherwise picks 4K at 30 Hz, which a Pi 4 can't animate smoothly.

**A lean kiosk session.** On a 2 GB Pi, every megabyte left over is room for new features, so the display runs
without the parts of the desktop nobody sees behind it:

| Off | Saves | What it would be needed for |
|---|---|---|
| Taskbar and desktop icons (`wf-panel-pi`, `pcmanfm-pi`) | ~60 MB | Using the Pi as a desktop |
| Audio (PipeWire, WirePlumber) | ~25 MB | Any sound from the display |
| File portals (`xdg-desktop-portal*`) | ~30 MB | File pickers, screen sharing, opening links in other apps |
| USB, phone and camera monitors (`gvfs`) | ~10 MB | USB sticks and phones showing up on the desktop |
| Chromium's accessibility tree, extensions and background services | see below | Screen readers, browser extensions |

Chromium is started directly (`/usr/lib/chromium/chromium`), not through Raspberry Pi OS's `chromium` wrapper, which
adds `--force-renderer-accessibility` and loads extensions; the flags that matter on a Pi (GLES graphics, GPU
rasterisation) are passed by `deploy/kiosk.sh` itself.

The taskbar and desktop icons are started by the desktop's own autostart (`/etc/xdg/labwc/autostart`; the Raspberry Pi
desktop runs it *and* `~/.config/labwc/autostart`, which holds only Ourglass's lines), so their two lines there are
commented out, marked `# ourglass-lean:` (all of this is `deploy/lean-session.sh`). Package updates keep the change, and it is undone by `OURGLASS_FULL_DESKTOP=1` or
`deploy/uninstall.sh`.

What stays: the window manager (labwc, which also delivers the TV remote's buttons to the display), the display layout
(kanshi), and the desktop's own start-up (`lxsession-xdg-autostart`). That last one must stay: it starts the inhibitor
that keeps the TV remote's **power button** (HDMI-CEC sends it as a Power key) from shutting the Pi down.

To keep the whole desktop, add `OURGLASS_FULL_DESKTOP=1` to `~/ourglass/.env` and deploy (or run `deploy/install.sh`),
then restart. `deploy/uninstall.sh` gives the desktop back too.

What ends up in `~/ourglass`:

| | |
|---|---|
| `.env`, `data/` | Your settings, and the photos and caches. Updates never touch them. |
| `releases/<id>/` | One folder per version of the code; the newest three are kept. |
| `current` | Points at the running release. The services run `current/`, with `~/ourglass` as their working folder. |
| `src/` | The installer's copy of the source, which it builds releases from. |
| `package.json` | Only so that `npm run setup` (and `calendars`, `watchdog`) work from `~/ourglass`. |

The install folder can be anywhere (`OURGLASS_DIR`): the service files are filled in with its real path and Node's location.
`./deploy/uninstall.sh` (in `~/ourglass/current`) removes the services again.

### Manual install

If you'd rather not pipe a script into bash, run the same steps by hand:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs git
git clone https://github.com/pm19nov/ourglass.git ~/ourglass && cd ~/ourglass
npm ci && npm run build && cp .env.example .env && chmod 600 .env
sudo raspi-config nonint do_boot_behaviour B4 && sudo raspi-config nonint do_blanking 1
./deploy/install.sh --system && sudo reboot
```

## How it recovers

| Failure | Recovery |
|---|---|
| Server or browser crashes or exits | systemd restarts it (2–3 s). It never gives up. |
| Server hangs (still running, not answering) | The watchdog restarts it after 3 missed checks (about a minute). |
| Page freezes, tab crashes or shows an error page | The page stops sending its 30 s heartbeat, and the watchdog restarts the browser after about 90 s. |
| JavaScript errors pile up, memory grows | The page reloads itself, but only while the server is answering. It also reloads every night at 3:30. |
| Whole system freezes | The hardware watchdog reboots the Pi. |
| No network | Cached calendar, weather and photos keep showing, with an "Offline" badge. |
| Power cut mid-write | All cache and photo writes are atomic (temporary file, then rename). |

Restarts are always at least 2 minutes apart, so a slow boot can't turn into a restart loop.

## Everyday commands

```bash
systemctl --user status ourglass ourglass-kiosk ourglass-watchdog
journalctl --user -u ourglass -f            # server logs
journalctl --user -u ourglass-watchdog -f   # what the watchdog decided and why
curl -s localhost:8787/api/health | python3 -m json.tool
systemctl --user restart ourglass           # after editing .env
```

### Updating

Run the installer line again: it installs the newest release, or says there is nothing to update. What changed in
each release is on the [releases page](https://github.com/pm19nov/ourglass/releases) and in the
[changelog](../CHANGELOG.md). Or, from a computer with a copy of the project, send it what you have there:

```bash
npm run deploy                      # to ourglass.local
npm run deploy -- pi@kitchen.local  # another Pi ([user@]host, as for ssh; or set OURGLASS_HOST)
```

`npm run deploy` runs `npm run check`, builds on your computer (much faster than on the Pi), and copies a release
archive over SSH (`--skip-checks` skips the checks). Uncommitted changes are included, so you can try a change on the
real TV first; their release id ends in `-dirty`.

Either way, the new version is installed **next to** the running one (`deploy/activate.sh`), so the screen keeps
going while it installs. Then Ourglass switches over and checks the new version:
1. the server answers within a minute and keeps running for 20 s without restarting;
2. if the screen was on, it reloads onto the new version within 3 minutes (it notices the new server within a minute).

If either fails, it switches straight back to the previous version and says why, so a bad update can't leave a blank
screen. Dependencies are only reinstalled when `package-lock.json` changes. A Pi installed before releases existed
(the code directly in `~/ourglass`) is moved to this layout on its first update; settings and photos stay where they are.

## Device stats and heat

The stats pill shows the information below. Set `SYSTEM_STATS=alerts` to show it only when something needs attention,
or `off` to hide it.

| Reading | Shown as | Turns amber at | Turns red at |
|---|---|---|---|
| CPU use (all cores) | CPU % | 85% | 97% |
| Memory in use | RAM % | 85% | 94% |
| SoC temperature | °C or °F, following your setting | 70 °C | 80 °C (where the Pi starts throttling) |
| Power | ⚡ *Low power* when the supply is too weak; *Throttled* when the Pi has slowed itself down | | |

Expected on a Pi 4/400 at 1080p: a near-idle screen between photo changes, a brief spike during each 1.6 s
crossfade, and 45–60 °C in a normal room. The same numbers are at `/api/system`.

## TV on/off schedule (HDMI-CEC)

With CEC turned on in the TV's settings, Ourglass switches the TV **on at 6:30 AM and off at 10:30 PM**. The times
are adjustable from the phone page or `.env` (`TV_ON_AT`, `TV_OFF_AT`). After a restart during the day it wakes the TV
again. `curl -s localhost:8787/api/health` shows `tv` (the port found, e.g. `3.0.0.0` for HDMI 3, and the last action).
To test by hand: `cec-ctl -d /dev/cec0 --to 0 --standby`, then `--image-view-on`.

## TV remote (HDMI-CEC)

The display responds to the arrows, OK/Enter and Back/Esc. Any arrow highlights what is on screen and moves the
highlight; OK opens it full screen (◀ ▶ the next one, ▲ ▼ scroll); ◀ ▶ past the edge, or on the page dots at the
bottom, slide to the next screen; ◀ ▶ on the month title page through the next 6 months (a future month returns after
2 minutes). Back steps out, and while browsing returns to the schedule. Settings: OK on the stats pill, then OK on ⚙
(the phone-setup QR code; Back/Esc closes it). Any USB or Bluetooth
remote that acts as a keyboard works without setup.

**A game controller works too.** An Xbox controller (or any pad Chromium reads) drives the display like the remote:
the D-pad or left stick are the arrows (hold to repeat), A is OK and B is Back. Over Bluetooth, the Xbox Series
controller (model 1914) and the Xbox One S controller (1708) pair once and then reconnect when switched on; older
Xbox One controllers (1537, 1697) need a USB cable. To pair:

1. If `bluetoothctl show` says `Powered: no` and `power on` fails, Bluetooth is blocked:
   `echo 0 | sudo tee /sys/class/rfkill/rfkill0/soft` (the Pi remembers it).
2. Put the controller in pairing mode (hold the small button on its top edge until the logo blinks fast), then pair
   from **one** `bluetoothctl` session, so something answers the controller's pairing request:
   ```
   bluetoothctl
   agent NoInputNoOutput
   default-agent
   scan on          # wait for "Xbox Wireless Controller" (it may first show only as its address)
   scan off         # stop scanning before pairing: on a Pi 4, Wi-Fi and Bluetooth share one radio
   pair XX:XX:XX:XX:XX:XX
   trust XX:XX:XX:XX:XX:XX
   connect XX:XX:XX:XX:XX:XX
   ```

The page reads the pad only while one is connected (20 times a second for a while after a press, 4 when idle), and
nothing once it disconnects. An Xbox controller switches itself off after 15 idle minutes.

Many TVs also send their own remote's buttons to the Pi over HDMI-CEC, and Raspberry Pi OS turns them into arrow key
presses by itself, so the TV remote just works (confirmed on a Hisense). OK and Back arrive as keys the browser can't
use, so the installer adds a small keymap, `/etc/udev/hwdb.d/70-ourglass-remote.hwdb`
([deploy/ourglass-remote.hwdb](../deploy/ourglass-remote.hwdb)), that turns them into Enter and Esc. If the remote
doesn't work, check that HDMI-CEC is on in the TV's settings; `cec-ctl -d /dev/cec0 --monitor` shows whether button
presses arrive.

## Troubleshooting

| Symptom | Check |
|---|---|
| Picture is blurry, or the Pi is slow on a 4K TV | The kiosk asks for 1920×1080 at start-up (`wlr-randr`). Check with `wlr-randr`; set 1080p in Screen Configuration if your TV ignores it. |
| Black screen after boot | `systemctl --user status ourglass-kiosk`. Make sure automatic desktop login is on (step 1). |
| QR code doesn't open on the phone | The phone must be on the same Wi-Fi as the Pi (not a guest network). Some routers block devices from seeing each other ("AP isolation"); turn that off, or edit `.env` over SSH. |
| "Invalid configuration" in the journal | `journalctl --user -u ourglass -n 30` shows exactly which setting to fix. |
| Emoji show as boxes | `sudo apt install fonts-noto-color-emoji`, then restart the kiosk. |
| Photos don't appear | `curl -s localhost:8787/api/health` → the `photos` source's `lastError`. For iCloud, check that Public Website is still on. |
| Screen goes blank after a while | Run `sudo raspi-config nonint do_blanking 1` and reboot. |
| ⚡ Low power on screen | Replace the power supply or cable. This one matters: it causes crashes and SD-card damage. |
