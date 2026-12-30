# Architecture

Ourglass is a small Node server and a framework-free web page, both written in TypeScript.

- **The server** fetches, validates and caches the data, processes the photos and watches the device.
- **The page** draws the display and runs full-screen in Chromium.

```
 iCloud CalDAV ─┐
 calendar links ─┼─► CachedSource ─┐                         ┌─ Chromium kiosk (the display)
 Open-Meteo    ─┤   (memory+disk) ├─► Fastify  /api/*  ◄────┤   polls, renders each minute,
 iCloud album  ─┤                 │            /photos/*     │   heartbeat every 30 s
 photo folder  ─┤   photo sync ───┘                          │
 Todoist       ─┘
                    SystemMonitor ──► /api/system            └─ watchdog (separate process)
                                                                 reads /api/health every 15 s

 phones ──► (Cloudflare Tunnel + Access) ──► phone listener :8789 ──► Todoist, iCloud, photos, .env
                                              /app/, /api/phone/*        │
                                                                         └─► /api/display/stream (SSE) ──► the display
```

The phone app ([phone-app.md](phone-app.md)) has **its own listener**. The main one trusts requests from this device
(the display, `npm run setup`), and a tunnel's requests also come from this device, so the main listener refuses any
request carrying Cloudflare's headers, and a tunnel must point only at the phone port.

## Code layout

| Path | |
|---|---|
| `shared/` | Code used by both sides, pure and tested: time zones (`time.ts`), formatting, the agenda (`agenda.ts`), "what matters now" (`brief.ts`), the screen schedule (`views.ts`), month grids, emoji rules, system-alert levels, types. |
| `server/src/config.ts` | Validates `.env` with zod. Lists every problem at once. |
| `server/src/cache.ts` | `CachedSource`, the offline-first cache behind every data source. |
| `server/src/calendar/` | CalDAV client, iCalendar expansion (recurrence, exceptions, DST), household merge rules, calendar links, presets. |
| `server/src/photos/` | iCloud shared-album client, local-folder client, sync, and image processing (sharp). |
| `server/src/setup/` | Phone setup: the session with its one-time code and temporary network listener (`setup.ts`), the settings page (`page.ts`), safe `.env` editing (`envfile.ts`), routes and the first-run server (`routes.ts`). |
| `scripts/install-pi.sh` | The one-line Raspberry Pi installer (also the updater). CI runs it on arm64 Linux. |
| `scripts/deploy.sh`, `scripts/pack-release.mjs` | `npm run deploy`: build here, pack a release, switch the Pi to it over SSH. |
| `server/src/todoist.ts` | The household lists from Todoist: projects, sections and open tasks, turned into lists, with who added, owns and ticked off each item (collaborators, completed items, `server/src/ticks.ts`), and "X added Y" announcements; and the phone app's writes (add, close, reopen, delete). `shared/lists.ts` picks their emoji and what fits on screen. |
| `shared/people.ts`, `shared/family.ts` | Who is who: first names matched to Todoist members and titles ("Priya: …", "Maya's …"); the Family screen's lanes. |
| `server/src/faces.ts`, `web/src/faces.ts` | Each person's face: cropped on the device from a phone's photo, served at `/faces/`, drawn in a ring of their colour. `shared/accent.ts` turns the photo on screen into the headings' accent colour. |
| `server/src/phone/` | The phone app's listener (`app.ts`: every route, roles, CSRF, rate limits), paired phones and pairing codes (`devices.ts`), Cloudflare Access token checks (`access.ts`), photos from phones (`uploads.ts`), Web Push and event reminders (`push.ts`), the TV's pairing card (`pairing-routes.ts`). Roles and limits shared with the app are in `shared/phone.ts`. |
| `server/src/calendar/write.ts`, `server/src/assistant.ts`, `server/src/settings-store.ts` | Adding events to iCloud (and Undo); a typed sentence turned into an event or list items (Claude API, structured output); settings saved from a phone, applied live or with a restart. |
| `server/src/voice/`, `shared/voice.ts`, `web/src/jarvis.ts` | Jarvis ([voice.md](voice.md)): the listening process (`ear-process.ts`: microphone, its name, end of speech; `native/name-spotter/` is the Whisper program it asks), the speaking process (`mouth-process.ts`: words from `shared/speakable.ts`, the voice in `piper.ts`, sound, playback), the Groq client, what the model is told and the checks on its answer (`brain.ts`; `about.ts`: Ourglass itself), the conversation (`jarvis.ts`), writing and undo (`perform.ts`); the orb and cards. |
| `server/src/display-stream.ts` | Server-sent events to the display (this device only): remote keys, screen changes, refreshes, toasts, a photo to show. |
| `phone/` | The phone app itself: an installable web app (`vite.phone.config.ts` builds it into `dist/phone`), framework-free like the display, with a service worker (`phone/src/sw.ts`) for offline start and notifications. |
| `server/src/system.ts` | CPU, memory, temperature and Pi power flags, read from `/proc` and `/sys`. |
| `server/src/watchdog.ts`, `network-watch.ts` | The watchdog's decision logic: server and browser, and the Wi-Fi (pure, tested). `cli/watchdog.ts` runs it. |
| `web/src/main.ts` | Polling, the minute clock, heartbeat and self-healing on the page. |
| `web/src/glass.ts` | The five screens, the glass panes, the stats pill and the TV remote (select, open, the screen carousel). |
| `web/src/detail.ts` | The full-screen cards the remote opens: weather, an event, a day, a list, the device. |
| `shared/select.ts` | The remote's pure logic: key map, focus keys and the spatial move to the nearest item. |
| `shared/gamepad.ts`, `web/src/gamepad.ts` | A game controller as the remote: D-pad/stick, A and B become the same key events (with repeat), read only while a pad is connected. |
| `shared/games.ts`, `server/src/games/`, `web/src/games.ts` | Games mode ([games.md](games.md)): the consoles, the library and covers, RetroArch's configuration, the launcher (each game its own systemd unit), the API and the shelf. |
| `web/src/demo.ts` | The live demo's built-in data (`npm run build:demo`, published to GitHub Pages by `.github/workflows/pages.yml`). |
| `web/src/fader.ts` | The photo crossfade, and whether a photo fills the screen or is shown whole. |
| `deploy/` | systemd user units (templates), the kiosk launcher (`kiosk.sh`, Chromium's flags), `lean-session.sh` (which desktop programs run around the kiosk), `install.sh`, `uninstall.sh`, and `activate.sh` (switch to a release with a health check and automatic rollback; the decision logic is `server/src/release.ts`). |

## Data sources and caching

Every source is a `CachedSource` with these behaviours:

- **Fresh data from memory** while it is younger than its TTL. After that, the next request triggers a refresh.
- **Stale-while-revalidate:** a request that already has data waits at most 5 s for a refresh, then answers with
  what it has. A slow upstream never makes the display wait.
- **Failures keep the last good copy,** flagged `stale: true`, and back off before retrying, so an outage isn't hammered.
- **Refreshes time out** (2 minutes by default, 30 for the photo sync), so a hung network call can't wedge a source.
- **Persisted to disk atomically** (temporary file, then rename). After a reboot without network, the display still
  shows the last data.
- **One in-flight refresh** is shared by all concurrent callers.

| Source | TTL | Notes |
|---|---|---|
| Weather (Open-Meteo) | 15 min | Cache file per temperature unit. |
| iCloud calendars | 5 min | All-or-nothing across accounts, so one failing account never silently drops a person's events. |
| Each calendar link | 15 min | Independent: one bad link only marks the calendar stale. |
| Todoist lists | 2 min | Optional (`TODOIST_API_TOKEN`). Three small GETs per refresh, plus one per shared project (who's in it) and one for this week's ticked-off items; those two may fail without costing the lists. |
| Photos | 10 min | Downloads only new or changed photos. Removes deleted ones. Album and folder sync together, all or nothing. |

The calendar window runs from yesterday to a week ahead, and also covers the whole month grid (for either week start).
Recurring events are expanded inside it, with a cap on runaway rules.

## API

All endpoints are `GET`, return JSON and send `Cache-Control: no-store`, except where noted.

| Endpoint | Returns |
|---|---|
| `/api/config` | Display settings: time zone, place name, people, formats, screen schedule, photo interval. `serverVersion` changes on each server start; the page reloads when it does. |
| `/api/weather` | `Sourced<Weather>`: current conditions, 7 days and 12 hours, in `unit`. |
| `/api/events` | `Sourced<CalendarEvent[]>`, merged from every calendar source. 503 only if none is available. |
| `/api/lists` | `Sourced<TodoList[]>`: the household lists (groceries, chores), items in Todoist's order. Empty when Todoist isn't set up. |
| `/api/photos` | `Sourced<Photo[]>`, each with `url` and `blurUrl` under `/photos/`. |
| `/photos/<id>.jpg`, `/photos/<id>.blur.jpg` | The processed images (immutable, cached 7 days). Nothing else in the data folder is served. |
| `/faces/<person>.jpg` | Each person's face (320 px), when set; `/api/config` gives its versioned URL. |
| `/api/system` | `SystemStats`: CPU %, memory, SoC °C, Pi power flags, load, uptime. |
| `/api/setup`, `/api/setup/qr.svg` | Whether phone setup is active, and its QR code (the display shows it). `POST /api/setup/start` opens it again (⚙ on the device card, or `npm run setup`) and `POST /api/setup/stop` closes a session opened that way (Back); both only from this device. |
| `/api/games`, `/api/games/<id>/cover.jpg` | Games mode only: the shelf and what is playing, and each game's resized cover. `POST /api/games/<id>/play` and `POST /api/games/stop` start and end a game, only from this device. |
| `/api/health` | Every source's `fetchedAt`, `stale` and `lastError`; the display's last heartbeat; the device stats; server memory and uptime. |
| `POST /api/heartbeat` | Sent by the display every 30 s, but only while renders are succeeding. Body: `{view, heapMb, uptimeSeconds}`, at most 1 KB. |

| `/api/display/stream` | Server-sent events for the display, only from this device: `key`, `view`, `refresh`, `config`, `photo`, `toast`, `jarvis`, `voice-level`. |
| `/api/voice` | Jarvis only, only from this device: what it is doing, the microphone, requests today. `POST …/yes`, `…/back`, `…/mute`, and `…/say` (type a request, for testing). |
| `/api/phone-pairing`, `/api/phone-pairing/qr.svg` | With the phone app on: the TV's pairing card. `POST …/start` and `…/stop`, only from this device. |

`Sourced<T>` is `{ data: T, fetchedAt: ISO, stale: boolean, source: string }`. The types are in `shared/types.ts`.

The phone listener's API (`/api/phone/*`) is described in `server/src/phone/app.ts`. Every route checks the phone's
role (`shared/phone.ts`); every change needs the `x-ourglass: 1` header and a same-site `Origin`.

## Self-healing

Recovery is layered: each layer handles a failure the one below it can't see.

1. **Process exits** → systemd restarts it within 2–3 s (`Restart=always`, no start limit).
2. **Unexpected exception in the server** → it logs and exits on purpose, so it is restarted clean instead of carrying
   on in an unknown state. A configuration error exits with 78, and is not retried.
3. **Server alive but not answering** → the watchdog restarts it after 3 missed checks.
4. **Display alive but not drawing** (frozen page, crashed tab, error page) → its heartbeat stops, and the watchdog
   restarts the browser after 90 s. It allows 120 s after startup, and restarts are at least 120 s apart.
5. **Inside the page:**
   - a render error is caught, so it can't stop the polling or the clock;
   - 20 errors in 10 minutes, a JS heap over 250 MB, or 3:30 AM → the page reloads. It only reloads while the server
     answers, so it never trades a working screen for a "can't connect" page.
6. **Wi-Fi connected but no internet** → the watchdog asks a small Google (then Mozilla) connectivity page every
   minute; after 3 failures it joins the Wi-Fi again, further and further apart. When the router itself is out of reach,
   it goes further: restart the Wi-Fi driver, and after 20 minutes the Pi (once a day at most, never during a game).
   Outages are kept in `data/network.log`, without names or addresses. Not when a network cable is in use.
7. **Whole system frozen** → the hardware watchdog reboots the Pi.

The watchdog's decision is a pure function (`decide(health, state, now)`) and is fully unit-tested. You can watch it
think on any machine with `npm run watchdog -- --dry-run`.

## Performance rules

These were measured with Chrome on a 1920×1080 kiosk. The Pi 4 GPU is roughly 5–8× slower than a laptop's.

| | GPU process | Page |
|---|---|---|
| An early design with panes floating forever and looping icons | 88% | 41% |
| Now, idle Home/Month screen | ~3% | ~1% |
| Now, with a photo crossfade every 30 s | ~8% | ~3% |

What made the difference, and what contributions must keep:

- **Nothing animates forever.** A gentle infinite "float" alone cost about 60% of a core, because the browser redraws
  60 times a second for as long as anything moves. Motion plays once when a screen appears; the festival sparkles are
  a single burst.
- **Only `opacity` and `transform` are animated** (the GPU composites them without repainting).
- **No live blur:** `backdrop-filter` is too slow on a Pi. Each glass pane instead shows the aligned part of a 480 px
  blurred copy that is made once, when the photo is synced. Each pane's layer is only as big as the pane.
- **Photos are stored at 1920 px** and decoded before they fade in. Hidden screens get `visibility: hidden`.
- **The stats pill updates in place,** without a full re-render, which would replay the entrance motion.
- **On the server,** sharp runs on one thread with no cache, and the server runs at lower priority than the browser.

## Memory budget

Measured on a Raspberry Pi 4 with 2 GB, Raspberry Pi OS Trixie, 1080p, real calendars and a 155-photo album
(December 2026). "In use" is total minus the kernel's *available* memory, which is what the stats pill shows.

| | Before the lean session | After |
|---|---|---|
| RAM in use | 920 MB (50%), after 2 days up | 717 MB (38%), 5 minutes after a restart |
| Desktop programs nobody sees | 156 MB (taskbar twice, desktop icons, audio, portals, device monitors) | none |
| Swap in use | 119 MB | 0 |

After, by process (PSS: shared memory split fairly between the processes using it; totals add up):

| | Memory | CPU (60 s, idle Home screen with a photo crossfade) |
|---|---|---|
| Chromium (browser, page, GPU, network, storage) | ~510 MB | 13% of one core |
| Ourglass server (Node) | 86 MB | 0.2% |
| Ourglass watchdog (Node) | 45 MB | under 0.1% |
| labwc, kanshi, NetworkManager, systemd and the rest | 70 MB | ~1% |

Overall: 3.5% of the four cores busy, 44–46 °C with no throttling, the CPU at its full 1.8 GHz.

Chromium's share looks larger than before only because it no longer splits its graphics and font libraries with the
desktop programs. What was removed, and what must stay, is in [raspberry-pi.md](raspberry-pi.md#what-gets-installed)
("A lean kiosk session"). Not worth it: Node engine flags (`--max-semi-space-size`) saved ~4 MB per process, and
`--jitless` breaks Node's `fetch`. Still to look at: a 62 MB Chromium "browser UI" renderer that runs even in kiosk
mode.

## Testing

`npm test` runs 490+ Vitest tests, mostly on the data layer: time zones and DST, recurrence, all-day and multi-day
events, the agenda, the schedule, the caches (offline, timeouts, corrupt files), the iCloud and CalDAV clients against
recorded responses, photo sync and processing, configuration, the system parsers and the watchdog decisions. The phone
app's listener is tested end to end through Fastify's `inject`: pairing, roles, CSRF, rate limits, the tunnel guard,
retried actions, photo uploads, settings, and that no key or token ever reaches the logs.

To see the display at any moment, open `?demo=1&at=2026-12-24T18:00&view=week`.
