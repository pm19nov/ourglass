# Changelog

All notable changes are listed here. The project follows [Semantic Versioning](https://semver.org).

## [Unreleased]

### Added
- **Jarvis speaks:** he says his answers and questions out loud through the TV, and listens for your reply when he has
  finished. The voice is made on the Pi. Quiet from 22:00 to 07:00 (`VOICE_QUIET`), or always with `VOICE_SPEAK=off`.
- **Jarvis knows Ourglass:** where it is, the time in your other cities, CPU, memory, temperature and disk, the version,
  screens, photos, games and phones, how to do things with the remote; also who added or ticked off what, the weather by
  the hour, sunrise and sunset. He answers general questions too.

## [0.6.0] – 2026-12-29

### Added
- **Jarvis, a voice assistant on the TV** (`VOICE=on`, off by default): say "Jarvis, add milk and eggs, and swim
  class every Tuesday at five". It shows what it understood; say "yes" or press OK, and Back undoes it. It also ticks
  items off, answers questions about the calendar, lists and weather, and switches screens. Its name is recognised
  on the Pi, by a small Whisper that copes with accents and a big room; a request goes to Groq (free plan). The microphone has an off switch on the device card. See
  [docs/voice.md](docs/voice.md).

### Changed
- **Wi-Fi recovery goes further:** when the Pi can't reach the router and joining again doesn't help, the watchdog
  restarts the Wi-Fi driver, and as a last resort the Pi (after 20 minutes, once a day at most). Outages are kept in
  `data/network.log`, which survives a restart.
- `npm run deploy` survives a dropped connection: the switch runs on its own on the Pi, and the deploy picks it up again.

## [0.5.2] – 2026-12-27

### Added
- **Wi-Fi recovery:** when the Pi's Wi-Fi says it's connected but nothing gets through, the watchdog joins it again
  after about 3 minutes, instead of staying offline until someone restarts the router. It checks a small Google (then
  Mozilla) connectivity page once a minute.

### Changed
- Wi-Fi power saving is off on the Pi, a common cause of such outages.
- About 90 MB less memory in use on the Pi: Chromium starts without an X display, so Xwayland never runs.

## [0.5.1] – 2026-12-17

### Fixed
- **The Family screen:** the kids' lane no longer lists chores ("For Maya: Maya laundry"). A chore about a kid goes
  in the lane of the grown-up it's assigned to, or of whoever ticked it off; one nobody has taken counts with the
  open items under Everyone. The kids' lane shows their events.
- **Faces on the Home screen's lists:** every item now has a circle: whose it is, else (faded) who added it, else
  an empty circle when nobody is known.
- **Who added it:** an item added from the phone app before the grown-ups were named ("Added by You"), or under an
  old name, is now credited to the right person instead of nobody.

## [0.5.0] – 2026-12-17

### Added
- **Faces:** each person can have a face on the TV, set from a grown-up's phone (Family → The people → tap the
  circle). The Pi crops the photo around the face (320 px, metadata removed). Without one, their initial shows in
  their colour.
- **Who, on the shared lists:** each Todoist item shows the face of whose it is: its assignee, else a "Name:" at
  the start of the title (shown without it), else one of the kids when the title names them. A list's head adds
  "✓ 3" for what was ticked off today.
- **A list opened full screen** (OK on it) gets a column per person plus "Anyone": who added each item and when,
  today's ticked-off items (faded, with who did them), and "9 done together this week".
- **"Priya added Avocado"** on the TV with her face, for anything new on the lists, wherever it was added
  (Todoist, an assistant, the phone app).
- **The Family screen**, after Home: a lane per person with their face, today's events and their list items, and
  "Everyone" along the bottom (shared events, dinner, what nobody has taken). Events on a shared calendar go to a
  person's lane when the title names them ("Maya's checkup"). Plan: docs/plans/08-family-faces-and-who.md.
- **Photo glass:** headings take a soft accent colour from the photo on screen (warm for a sunset, cool for the sea).

### Changed
- The default `VIEW_ROTATION` is now `today:3, family:1, week:1, month:1, ambient:1`. A rotation already set in
  `.env` is kept: add `family:1`, or use Family → Screens on the phone.
- Who added and ticked off items comes from Todoist's own records (right for everyone using their own Todoist
  account). Actions from the phone app are credited to the phone's person: a note on added items, as before, and a
  small tick log on the Pi (`DATA_DIR/phone/ticks.json`, two weeks at most) for ticks.
- Real names in `NAME_YOU`, `NAME_PARTNER` and `NAME_KIDS` now matter more: they're how Todoist members and titles
  are matched to people.

## [0.4.0] – 2026-12-16

### Added
- **The family phone app** ([docs/phone-app.md](docs/phone-app.md)), off by default (`PHONE_APP=on`): an app on
  everyone's phone, added to the home screen from the browser (no App Store). Pair a phone by scanning a QR code on
  the TV (device card → 📱 Pair a phone); invite more phones as grown-up, kid or guest (2 hours).
  - **Remote:** a touch pad (swipe to move, tap for OK) or big buttons, jump to any screen, switch the TV on or off.
    The TV reacts within a second, over a new live connection from the server to the display.
  - **Lists:** add several items at once, tick them off, Undo. The TV shows "Riya added Milk" and refreshes at once.
  - **Events:** add to an iCloud calendar (one-off or repeating), Undo for an hour. Optionally, type a sentence
    ("swim class for Riya every Tuesday at 5") and check the card it makes (Claude API: `ANTHROPIC_API_KEY`).
  - **Photos:** send photos from the phone to the slideshow, show one on the TV now, hide any photo from the TV.
  - **Family:** names, the place, the screens, accounts and links, which phones are paired, notifications (an hour
    before events, when someone adds to a list, when the TV doesn't switch on), and keys for Siri shortcuts.
  - Works away from home through a Cloudflare Tunnel with Cloudflare Access (`PHONE_URL`, `CF_ACCESS_TEAM`,
    `CF_ACCESS_AUD`), or on home Wi-Fi only (`PHONE_HOST=0.0.0.0`). Offline, actions wait in an outbox and are sent
    once when home is reachable.
- New settings: `PHONE_APP`, `PHONE_HOST`, `PHONE_PORT`, `PHONE_URL`, `CF_ACCESS_TEAM`, `CF_ACCESS_AUD`,
  `ANTHROPIC_API_KEY`, `ASSISTANT_MODEL` ([configuration](docs/configuration.md#phone-app)).

### Security
- The phone app has **its own listener** (port 8789), the only port a tunnel may point at. The display's port now
  refuses any request carrying Cloudflare's headers, because a tunnel's requests come from this device, which that
  port trusts.
- Three locks: Cloudflare Access, its signed token verified again on the Pi, and a 256-bit key per phone (stored only
  as a hash). Roles are checked on every route; changes need the app's header and a same-site origin; requests are
  validated, size-limited and rate-limited; tests check that no key, code or token is ever logged.

### Changed
- Settings that only affect the display (names, place name, clock, week start, screens, photo interval, notes, world
  clocks) now apply without a restart when changed from the phone.
- `TODOIST_API_TOKEN`, `TODOIST_LISTS`, `VIEW_WEEK_HOURS` and `WORLD_CLOCKS` can now be changed from the setup page
  and the phone app.

## [0.3.1] – 2026-12-09

### Fixed
- **The TV stayed off one morning, and nothing said so:** the morning switch-on was sent but never checked, and
  `cec-ctl` reports success even when the TV ignores it. Every wake is now checked: Ourglass retries for a few minutes
  until the TV reports it is on, then logs "the TV is on" or "could not wake the TV … switch it on with its remote".
  It also logs when the HDMI line comes and goes, so a TV that drops into deep standby (an orange light on a Hisense,
  where it ignores HDMI-CEC entirely) shows up in the journal with a time.
- **A frozen game held the TV for good:** when RetroArch froze (Super Tilt Bro did, every time, a few seconds in),
  pressing buttons on it still counted as playing, so the calendar never came back. Ourglass now closes a game that
  has frozen (it stops using any CPU) within about 15 seconds: "The game froze, so it was closed".

## [0.3.0] – 2026-12-07

### Added
- **Shared lists from Todoist on the Home screen:** groceries, chores or any shared project, side by side beside the
  clock, with an emoji per item (🥛 Milk, 🧺 Laundry) and how many are left. Up to five items each, then "+N more";
  "All done ✨" when a list is empty. Read-only: tick things off in the Todoist app. Set `TODOIST_API_TOKEN` (works on
  the free plan) and optionally `TODOIST_LISTS`. Cached offline like every other source.
- **Everything opens from the TV remote:** any arrow highlights what is on screen and moves between things; OK opens
  it full screen with more detail (the 12-hour and 7-day forecast with sunrise and sunset, an event with its notes and
  place, a whole day, a whole list, the device's health); ◀ ▶ step to the next one and ▲ ▼ scroll; Back closes.
  Works on a laptop with Enter and Esc. Read-only: lists are still ticked off in Todoist.
- **A screen carousel:** screens slide in from the side. Push past the edge of a screen, or go ▼ to the page dots and
  flick ◀ ▶, to move between Home, Week and Month; ◀ ▶ on the month title change month.

- **World clocks:** `WORLD_CLOCKS=Mumbai=Asia/Kolkata, London=Europe/London` adds those times to the clock's
  full-screen card, with "Tomorrow" when their date is ahead and the difference (+10h 30m). Up to six.

- **A game controller works as the remote:** an Xbox, PlayStation 4 or PlayStation 5 controller. The D-pad or left
  stick move (hold to repeat), A opens and B goes back, everywhere the TV remote works. Pair it over Bluetooth once
  (docs/games.md); it reconnects when switched on. The page reads the controllers only while one is connected, and
  every connected controller works (a second one left on never gets in the way). A PlayStation touchpad doesn't
  move a mouse pointer on the TV.
- **Games mode** (`GAMES=on`): 90s console games on the TV (NES, SNES, Mega Drive / Genesis, Game Boy / Advance),
  played with RetroArch. The controller's Xbox / PS button opens a shelf of the games in `GAMES_DIR` with their
  covers; A plays. Your place is saved whenever a game ends and picked up next time; the Xbox / PS button opens the
  game's menu and View + Menu quits back to the calendar. A game ends by itself (saved) when no controller is
  connected for 2 minutes or nobody presses anything for 20, so a PlayStation controller left on can't keep it going.
  Each game runs as its own service with a memory ceiling; the watchdog and the TV's evening switch-off wait for it.
  Costs nothing until a game starts. See docs/games.md.

### Changed
- **Settings open from ⚙ on the device card** (select the stats pill, OK, then OK) instead of pressing OK twice.

## [0.2.0] – 2026-11-30

### Added
- **Change settings from the TV remote:** press OK twice and the phone-setup QR code appears again (the first press
  asks "Press OK again to change settings"); Back closes it. No SSH or `npm run setup` needed after the first day.
  On the Pi the installer adds a small keymap (`/etc/udev/hwdb.d/70-ourglass-remote.hwdb`) so the TV remote's OK and
  Back reach the display as Enter and Esc. A keyboard's Enter and Esc work everywhere.
- **No Raspberry Pi needed to use it:** `npm run app -- --kiosk` now opens Chrome or Chromium on Linux too, so an old
  laptop or mini PC plugged into the TV works as the display.
- **Releases:** each version is published on GitHub Releases, already built and tested. The Pi installer installs the
  latest release (checksum verified) instead of building `main` on the Pi, so installs and updates are faster and
  only get tested versions. `OURGLASS_VERSION=v0.2.0` picks a release; `OURGLASS_REF` still builds a branch from source.
- **More detail on the calendar, sized for a TV:** full titles that wrap instead of "Happy Birt…", start–end times
  ("9:30–11 AM", "Until Sat"), places and event notes. Home shows the details of the next event; Week gives today a
  double-width column with them; Month shortens birthdays to "🎂 Maya" and moves "+N" beside the date. Larger type
  and slimmer side margins throughout.
- **Event notes** from iCloud and calendar links, cleaned for the wall (no links, meeting-join blocks or passcodes).
  `EVENT_NOTES=off` keeps them off the screen.
- **TV on/off schedule over HDMI-CEC** (default on 06:30, off 22:30). Each switch runs once, so late viewing isn't interrupted. After a restart during the day the TV is woken again, because many TVs switch off when the HDMI signal drops. Set from the phone page or `.env`.
- **Set up from your phone:** on first start the screen shows a QR code. The phone page has city search (location and
  time zone in one tap), formats, people, calendar links, iCloud accounts and photos. `npm run setup` reopens it.
- **One-line Raspberry Pi installer** (`scripts/install-pi.sh`), which also updates. CI runs it on arm64 Linux.
- **`npm run deploy`:** build on your computer and switch the Pi to it over SSH.
- **Safe updates:** each version is installed next to the running one (`~/ourglass/releases/`, with `current` pointing at
  the one in use) and checked after the switch: the server must stay up and the screen must reload onto it. If not, the
  Pi goes straight back to the previous version. Settings and photos stay in `~/ourglass`. `/api/health` shows the
  running `release`.
- `npm run card`: prepares a Raspberry Pi OS card (Wi-Fi, login, SSH key, time zone) on computers that can't run Imager 2.
- **Live demo** on GitHub Pages and an animated preview in the README.

### Fixed (found on a real Raspberry Pi 4)
- Desktop programs started twice on the Pi (two taskbars, two display-layout daemons): the installer copied the
  desktop's autostart into the user's, but the Raspberry Pi desktop runs both.
- Memory ceilings were ignored: Raspberry Pi kernels boot with the memory controller off. `install.sh --system` turns it on, and the browser's ceiling now scales with RAM (it was 2500 MB, more than a 2 GB Pi has).
- A 4K TV got 4K at 30 Hz. The installer now saves 1080p in the display settings (kanshi) so it holds across reboots.
- The iCloud photo sync timed out once an album grew large: Apple took 20 s to answer for 155 photos, and the limit was 15 s. It is now 60 s.
- The power status was empty on Raspberry Pi OS Trixie. It now comes from `vcgencmd` and the kernel's under-voltage sensor.

### Changed
- **Lean kiosk on the Pi:** RAM in use on a 2 GB Pi 4 went from ~920 MB (50%) to ~720 MB (38%). Chromium starts without Raspberry Pi OS's wrapper flags (forced
  accessibility tree, extensions), and the taskbar, desktop icons, audio, file portals and device monitors no longer run
  behind the display. `OURGLASS_FULL_DESKTOP=1` keeps the desktop. See docs/raspberry-pi.md.
- Renamed to **Ourglass**.
- `start.sh` restarts the server when settings are saved from the phone.

## [0.1.0] – 2026-11-28

First public release.

### Display
- "Glass" design: a full-screen photo with dark glass panes. Four screens (Home, Week, Month, Photo) rotate on a
  configurable schedule; arrow keys switch between them for 5 minutes and Esc resumes.
- Event emoji, greetings, birthday/festival sparkles and countdowns; a night mode that only shows the dimmed Home screen.
- Device stats pill showing CPU, memory, SoC temperature, and Raspberry Pi under-voltage/throttling
  (`SYSTEM_STATS=on|alerts|off`).
- °F/°C, 12/24-hour clock, Sunday/Monday week start.

### Data
- iCloud calendars over CalDAV for two people, plus any number of iCal/webcal calendar links, with a
  `preset:marathi-festivals` example.
- Meal-plan calendars shown as Breakfast/Lunch/Dinner.
- Photos from an iCloud shared album and/or a local folder: resized to 1080p, pre-blurred, cropped around faces,
  metadata stripped.
- Open-Meteo weather.

### Reliability
- Offline-first disk caches for every source. Stale-while-revalidate, and refreshes time out so they can't hang.
- Self-healing: systemd units, a watchdog driven by the display's heartbeat, page self-reload guards, and setup for
  the hardware watchdog.
- Secret scanning in a pre-commit hook and in CI.
