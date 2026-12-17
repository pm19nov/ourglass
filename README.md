# Ourglass

**Your family's time, on glass.** A calm, beautiful family calendar and photo frame for the TV you already own.
It runs on a Raspberry Pi, reads your iCloud or Google calendars and a shared photo album, and keeps going on its own: offline-first, self-healing, and no subscription.

[![CI](https://github.com/pm19nov/ourglass/actions/workflows/ci.yml/badge.svg)](https://github.com/pm19nov/ourglass/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Live demo](https://img.shields.io/badge/live%20demo-open-8a5cf6.svg)](https://pm19nov.github.io/ourglass/)

**▶ [Try the live demo](https://pm19nov.github.io/ourglass/)** in your browser. Tap to switch screens, or use the arrow keys, Enter and Esc as a TV remote.

<img src="docs/media/ourglass.webp" alt="Ourglass cycling through its four screens: Home with a birthday greeting, Week, Month, and a portrait photo shown whole" width="100%">

<table>
  <tr>
    <td><img src="docs/screenshots/today.jpg" alt="Home screen: the time, the weather, what's next today, the week at a glance, and the shared lists with each person's face"></td>
    <td><img src="docs/screenshots/family.jpg" alt="Family screen: a lane per person with their face, today's events and their to-dos, and Everyone along the bottom"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/week.jpg" alt="Week screen: seven columns of events with the daily forecast"></td>
    <td><img src="docs/screenshots/month.jpg" alt="Month screen: the whole month as a grid"></td>
  </tr>
</table>

## Why

Wall calendars like Skylight are lovely but closed and subscription-based; MagicMirror² is open but looks like a grid of separate widgets.
Ourglass is one cohesive, glanceable design, read from across a room, that a $35–60 Raspberry Pi can draw smoothly. It is built to be left alone for months.

## Features

- **Calendars:** iCloud (CalDAV, with app-specific passwords) for two people plus a shared "family" colour, and any number of **calendar links** (Google Calendar, school, daycare, sports clubs, Outlook: anything iCal/webcal). Recurring events, moved and cancelled occurrences, all-day and multi-day events, time zones and DST.
- **Meal plan:** a calendar named for meals shows as a 🍽️ "Dinner" row, never as clutter.
- **Photos:** an iCloud **shared album** (family members add photos from their phones) and/or a **local folder**. Photos are resized, stripped of GPS metadata, and cropped around faces; portrait photos are shown whole, never cut off.
- **Five screens** that rotate on a schedule you choose: Home, Family, Week, Month, Photo. Arrow keys switch between them: a keyboard, a cheap USB/Bluetooth remote, or (where the TV supports it) the TV remote over HDMI-CEC.
- **Faces and who:** each person's face (set from a phone) beside what's theirs. The Family screen gives everyone a lane with their events and to-dos; shared Todoist lists show whose each item is, who ticked what off today, and "Priya added Avocado" when something new appears. Headings take a soft colour from the photo on screen.
- **Weather** from Open-Meteo (free, no API key), with live icons.
- **Little delights:** emoji picked from event titles, a greeting by time of day, sparkles on birthdays and festivals, countdowns on quiet days. Includes a ready-made preset for Marathi festivals with Marathi names.
- **Device health on screen:** CPU, memory, temperature and the Pi's under-voltage/throttling flags in a small pill (`SYSTEM_STATS=on|alerts|off`).
- **Use the TV remote:** the arrows highlight anything on screen and OK opens it full screen with more detail (the whole
  forecast, an event with its notes, a whole day, a whole list); Back closes it. Push past the edge, or use the page
  dots at the bottom, to slide to the next screen. On a laptop, Enter is OK and Esc is Back.
- **A phone app for the family (optional):** a remote, the shared lists, adding events (or typing a sentence), sending photos to the TV, and every setting, on each person's phone. Pair by scanning the TV; reach home from anywhere through a Cloudflare Tunnel. No App Store. [docs/phone-app.md](docs/phone-app.md)
- **Games mode (optional):** 90s console games (NES, SNES, Mega Drive, Game Boy) on the TV with an Xbox or PlayStation controller. The Xbox / PS button opens the shelf; your place is saved; the calendar comes back when you're done. The controller also works as the remote. [docs/games.md](docs/games.md)
- **Your formats:** °F or °C, 12- or 24-hour clock, weeks starting Sunday or Monday.
- **Set up from your phone:** scan the QR code on the TV; no keyboard, no config files. To change something later, open the device card with the TV remote and press OK on ⚙. A one-line installer sets up the Pi.

### Built to run unattended

- **Offline-first:** every source is cached to disk. With no network, or after a reboot without Wi-Fi, the screen shows the last good data and a small "Offline" badge, never a blank page.
- **Self-healing at every layer:**
  - systemd restarts a crashed server or browser within seconds;
  - a watchdog restarts a *hung* server, or a frozen or blank browser, which it detects through a heartbeat from the page;
  - the page reloads itself if errors pile up or memory grows;
  - the Pi's hardware watchdog reboots a frozen system.
- **Gentle on the Pi:** nothing animates forever, and photos are pre-resized and pre-blurred, so the GPU never blurs live. It idles at a few percent CPU.
- **Private:** everything runs on your own device. Secrets live only in `.env`, which is gitignored and guarded by a pre-commit secret scanner. Photos are stored without location metadata.

## Quick start

### On a Raspberry Pi (the real thing)

Flash **Raspberry Pi OS (64-bit)** with the desktop, connect the Pi to your TV and Wi-Fi, then run this one line over SSH or in its terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/pm19nov/ourglass/main/scripts/install-pi.sh | bash
```

Reboot, and the TV shows a QR code. **Scan it with your phone** to set things up: search for your city, choose °F or °C, then add calendars and photos. Saving restarts the screen with your settings. To change something later, select the stats pill with the TV remote, press OK, then OK again on **⚙ Change settings**, and the QR code comes back. Run the same line again any time to update to the newest [release](https://github.com/pm19nov/ourglass/releases). Details: [docs/raspberry-pi.md](docs/raspberry-pi.md).

### On any computer (no Raspberry Pi needed)

**No Pi? An old laptop, Mac or mini PC plugged into the TV works too.** You need **Node.js 22+** and Chrome or Chromium.

```bash
git clone https://github.com/pm19nov/ourglass.git && cd ourglass
npm run app -- --kiosk   # builds, starts on :8787 and opens the display full screen
```

The first start shows the same QR code: set it up from your phone, or edit `.env` by hand (see [docs/configuration.md](docs/configuration.md)). Until a calendar is added you'll see sample events. To change settings later, press Enter twice (or run `npm run setup`). Leave out `--kiosk` for a window, to try it or develop. What the Pi install adds on top: starting by itself at power-on, the self-healing watchdogs, and switching the TV on and off.

### Handy URLs

| URL | What it shows |
|---|---|
| `http://127.0.0.1:8787/` | The display |
| `/?view=week` | Pin one screen (`today`, `week`, `month`, `ambient`) |
| `/?demo=1` | Add sample events to a quiet calendar |
| `/?at=07:40` or `/?at=2026-12-24T18:00` | Pretend it's another time or day |
| `/api/health` | Health of every data source, the display and the device |

## Documentation

- [Configuration](docs/configuration.md): every setting, calendars, photos, presets
- [Raspberry Pi setup](docs/raspberry-pi.md): hardware, install, kiosk, watchdogs, troubleshooting
- [Phone app](docs/phone-app.md): pairing, Cloudflare Tunnel and Access, Siri, how it is kept safe
- [Architecture](docs/architecture.md): how it works, the API, self-healing, performance notes
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## FAQ

**Is this a MagicMirror² module?**
No, on purpose. MagicMirror² is a great platform for mirrors made of independent widgets. Ourglass is a single full-screen composition whose panes share one photo backdrop, timing and motion, so it doesn't fit MagicMirror's module grid.
It also runs in a plain Chromium kiosk rather than Electron, which leaves more headroom on a Pi.
If you'd like Ourglass's data inside MagicMirror, its JSON API (`/api/events`, `/api/weather`, `/api/photos`, `/api/system`) is documented in [architecture.md](docs/architecture.md); a small MagicMirror module could read it. Contributions welcome.

**Does it need a touch screen?** No. It is designed to be read from across a room. Navigation is optional: arrow keys from a keyboard or remote. TV-remote support over HDMI-CEC depends on the TV; see the Pi guide.

**Google Photos?** Google restricted its Photos API for third-party apps in 2025. Use a local folder instead (Google Takeout, a synced folder, or a phone app that syncs to a network share).

**Which Raspberry Pi?** A Pi 4, Pi 400 or Pi 5 with 2 GB+ of memory, driving a 1080p output. 4K output is too heavy for a Pi 4-class GPU.

## License

[MIT](LICENSE). Weather data by [Open-Meteo](https://open-meteo.com) (CC BY 4.0). Inter font by Rasmus Andersson (SIL OFL).
