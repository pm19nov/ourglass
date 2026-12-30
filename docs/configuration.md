# Configuration

All settings live in `.env` in the project folder. Start from the template:

```bash
cp .env.example .env && chmod 600 .env
```

`.env` is gitignored and must never be committed (a pre-commit hook blocks it). Real environment variables override
`.env`. Every setting is validated at startup. If something is wrong, the server lists every problem at once and exits
with code 78. On a Pi, systemd doesn't restart it after that code, so the journal shows the message rather than a
restart loop.

After changing `.env`, restart the server: `systemctl --user restart ourglass` on a Pi, or Ctrl-C and
`npm run app`. The display notices the restart and reloads itself.

## The easy way: your phone

While `LATITUDE`/`LONGITUDE` are empty (a fresh install), the screen shows a **QR code**. Scan it with a phone on the same
Wi-Fi, fill in the page (city search, formats, people, calendars, photos) and save. Opening the device card with the TV remote
(select the stats pill, OK, then OK on ⚙ Change settings; Enter on a keyboard), or `npm run setup`, shows the QR code
again later, for 30 minutes; Back closes it. The page only ever writes the settings below, checks them exactly as startup does, and never shows
saved passwords or links back.

## Required

| Setting | Example | |
|---|---|---|
| `LATITUDE`, `LONGITUDE` | `40.68`, `-73.94` | Decimal degrees, for the weather forecast. Empty = phone setup. |

## Place and formats

| Setting | Default | |
|---|---|---|
| `TIMEZONE` | `America/New_York` | IANA zone, e.g. `Europe/Berlin`. Times are shown in this zone whatever the device's clock says. |
| `LOCATION_NAME` | *(empty)* | Shown next to the weather, e.g. `Brooklyn`. Empty hides it. |
| `TEMPERATURE_UNIT` | `fahrenheit` | `fahrenheit` or `celsius` (`F`/`C` also work). |
| `CLOCK_FORMAT` | `12h` | `12h` or `24h`. |
| `WEEK_START` | `sunday` | First column of the month grid: `sunday` or `monday`. |
| `WORLD_CLOCKS` | (none) | Up to 6 other time zones on the clock's full-screen card, e.g. `Mumbai=Asia/Kolkata, London=Europe/London`: each shows its time, “Tomorrow” when its date is ahead, and the difference (+10h 30m). A bare zone (`Europe/London`) uses its city name. |
| `SYSTEM_STATS` | `on` | Device stats pill: `on`, `alerts` (only when the device is hot, low on power or low on memory), or `off`. At night, `on` behaves like `alerts`. |

## TV (Raspberry Pi, HDMI-CEC)

Turn **CEC** on in the TV's settings (Hisense: "CEC Function"; Samsung: Anynet+; LG: SimpLink; Sony: Bravia Sync).

Every wake is checked: Ourglass retries for a few minutes until the TV reports it is on, and logs the outcome
(`journalctl -u ourglass | grep tv:`), along with each time the HDMI line comes or goes. A TV in deep standby (on the
Hisense, the light is orange instead of red) cuts HDMI and ignores CEC: switch it on with its remote.

| Setting | Default | |
|---|---|---|
| `TV_CONTROL` | `on` | `off` leaves the TV alone. Without CEC (a Mac, or CEC off on the TV) it does nothing anyway. |
| `TV_ON_AT` | `06:30` | Switch the TV on (24-hour time). Empty: never switch on automatically. |
| `TV_OFF_AT` | `22:30` | Put the TV in standby. Empty: never switch off automatically. |

Each switch happens **once** at its time (up to 5 minutes late if the Pi was restarting): if someone turns the TV on to
watch something at night, it isn't switched off again. Many TVs turn themselves off when the HDMI signal disappears
during a restart, so after a restart **during the "on" hours** Ourglass wakes the TV and switches it to its input. A
restart at night (the 3:30 AM refresh) leaves it dark.

## People

Events are coloured by person: **you** (blue), **partner** (orange), **kids** (green) and **family** (white).
The kids' colour is for the children's calendars: daycare, school, their doctor visits.

| Setting | Default |
|---|---|
| `NAME_YOU`, `NAME_PARTNER`, `NAME_KIDS`, `NAME_FAMILY` | `You`, `Partner`, `Kids`, `Family` |

**Set real names.** They are also how Ourglass knows who is who on the shared lists and the Family screen: a
Todoist member "Priya Shah" is the person named Priya (first names, case and accents ignored), "Priya: renew
passport" is Priya's, and anything naming one of the kids ("Maya laundry", "Maya's checkup") is about them.
`NAME_KIDS` may hold several first names (`Riya & Kabir`). The placeholders above match nobody.

**Faces:** each person can have a face on the TV, set from a grown-up's phone (Family → The people → tap the
circle). The photo is cropped around the face on the device (320 px, metadata removed) and kept in
`DATA_DIR/faces/`. Without one, the person's initial shows in their colour.

## Calendars

You can combine iCloud accounts with any number of calendar links. Until you configure one, sample events are shown.
To check your setup, run:

```bash
npm run calendars
```

It lists every calendar and how it will be shown, or why a link fails.

### iCloud (CalDAV)

1. Go to [account.apple.com](https://account.apple.com) → **Sign-In and Security** → **App-Specific Passwords**, and
   create one called "ourglass". Ourglass refuses anything that isn't in the app-specific format
   (`xxxx-xxxx-xxxx-xxxx`), so your real Apple password can never end up in `.env`.
2. Add the account to `.env`. The second person is optional:

   ```ini
   ICLOUD_YOU_USER=you@icloud.com
   ICLOUD_YOU_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx
   ICLOUD_PARTNER_USER=
   ICLOUD_PARTNER_APP_PASSWORD=
   ```

3. Choose how each calendar is shown, by name. Each setting takes a comma-separated, case-insensitive list:

| Setting | |
|---|---|
| `CALENDARS_HIDE` | Calendars to leave out, e.g. `Work, Birthdays`. |
| `CALENDARS_FAMILY` | Shared calendars to colour as family, e.g. `Family, Home`. |
| `CALENDARS_KIDS` | Calendars to colour as the kids', e.g. a shared `Kids` calendar for doctor visits. |
| `CALENDARS_MEALS` | A meal-plan calendar. Its events appear as a 🍽️ Breakfast/Lunch/Dinner row on the Home screen, not as events. |

A calendar shared between both accounts is shown once, coloured as family. iCloud is refreshed every 5 minutes.

#### Event notes

| Setting | Default | |
|---|---|---|
| `EVENT_NOTES` | `on` | Show each event's notes (its description, from iCloud and calendar links): under the next event on the Home screen and on today in the Week screen. Links, email addresses, meeting-join blocks (Meet, Zoom, Teams) and passcode or PIN lines are always left out, and notes are cut to 240 characters. `off` keeps notes off the screen entirely. |

### Calendar links (Google, school, clubs, Outlook…)

Add one variable per link. The calendar's name comes from the variable name. The value is `person|link`, where the
person is `you`, `partner`, `kids`, `family` or `meals`; if you leave it out, it is `family`.

```ini
CALENDAR_FEED_DAYCARE="kids|https://calendar.google.com/calendar/ical/.../basic.ics"
CALENDAR_FEED_SWIM_CLASS="webcal://example.com/swim.ics"
CALENDAR_FEED_DINNERS="meals|https://example.com/meal-plan.ics"
```

- **Keep the double quotes.** In `.env`, an unquoted `#` starts a comment and silently cuts the link short.
- **Google Calendar:** in the calendar's **Settings** → **Integrate calendar**, copy the **Secret address in iCal
  format**, or the public address. A secret address is a password: keep it in `.env` only.
- **Only have an embed link?** A school website's `calendar.google.com/calendar/embed?src=ID&…` is a public calendar.
  Its link is `https://calendar.google.com/calendar/ical/ID/public/basic.ics`, with the ID exactly as in `src=`
  (`%40` for `@`). An embed can list several `src=` calendars; add the ones you want.
- **Skip the noise:** a school calendar is written for every class. `CALENDAR_SKIP_<NAME>` hides events whose title
  contains any of its comma-separated words or phrases. Matching is by whole words in any case, so `class` hides
  "Piano Class" but not "Classes Resume". New events still come through, so nothing important is missed:

  ```ini
  CALENDAR_SKIP_DAYCARE="birthday, weekly, soccer, open house"
  ```

  `CALENDAR_KEEP_<NAME>` lists words that always show, even when a skip word matches. With `closed` kept,
  "School Closed/Happy Birthday America" still shows although `birthday` is skipped:

  ```ini
  CALENDAR_KEEP_DAYCARE="closed, closing"
  ```
- **Failures are contained:** each link is cached and refreshed separately, every 15 minutes. If one link is down,
  the display shows "Offline" but keeps showing everything else.

### Presets

Presets are ready-made calendars; you don't need a link for them.

| Preset | |
|---|---|
| `preset:marathi-festivals` | Google's public "Holidays in India" calendar, reduced to the festivals a Maharashtrian family celebrates and shown with their Marathi names (Gudi Padwa, Ganesh Chaturthi, Lakshmi Pujan, Bhaubeej…), plus Maharashtra Din. |

```ini
CALENDAR_FEED_MARATHI_FESTIVALS="preset:marathi-festivals"
```

Presets live in `server/src/calendar/presets.ts`. Presets for other traditions are very welcome.

## Photos

Use either source, or both. Each photo is:

- resized to 1920 px;
- stored with all metadata removed, including GPS location;
- given a blurred copy for the glass panes;
- cropped around its most interesting point (portrait and 4:3 photos are shown whole instead).

| Setting | Default | |
|---|---|---|
| `PHOTOS_ALBUM_URL` | *(none)* | An iCloud **Shared Album** link with **Public Website** turned on. In Photos, open the album → People icon → Public Website. Keep the quotes. **Treat it as a secret:** anyone with the link can see the album. |
| `PHOTOS_FOLDER` | *(none)* | A folder of JPEG, PNG, WebP or AVIF pictures, subfolders included. Fill it any way you like: Syncthing, Dropbox, a network share, a USB stick. Export iPhone HEIC photos as JPEG first. |
| `PHOTO_INTERVAL_SECONDS` | `30` | How long each photo stays on screen. |

Both sources are checked every 10 minutes. New photos are shown first, and photos removed from the album or folder
disappear from the screen.

## Lists (Todoist)

Shared lists such as groceries and chores, on the Home screen beside the clock. Each list shows up to five items
("+N more" past that) and how many are left; a finished list says "All done ✨", and the pane hides when every list
is empty. Tick items off in the Todoist app and they leave the screen within about three minutes; with the
[phone app](phone-app.md), add and tick them there and the TV shows it at once.

| Variable | Default | |
|---|---|---|
| `TODOIST_API_TOKEN` | *(none)* | Todoist on the web (not the phone app) → **Settings → Integrations → Developer → API token**. Works on the free Beginner plan. **A secret:** it can read and change everything in that Todoist account. The display only reads; the phone app adds, ticks off and (for Undo) removes items in the lists shown, and nothing else. Not the calendar ("iCal") link on the same page: that one only has dated tasks. |
| `TODOIST_LISTS` | *(every shared project)* | Which lists, in order: `Home` (each section of the project is a list) or `Home/Grocery` (one section), comma-separated. Emoji and case don't matter (`home` finds "Home 🏡"). A name that matches nothing is logged once and skipped. |

Subtasks are left out, and so are checked items. Up to three lists fit side by side.

**Who:** each item shows the face of whose it is: its **assignee** in Todoist, else a name and colon at the start
("Priya: renew passport", shown as "Renew passport"), else one of the kids when it names them. A list's head adds
"✓ 3" for what was ticked off today. Opened full screen (OK on it), a list with people in it gets a column per
person plus "Anyone", says who added each item and who ticked off today's, and counts the household's week ("9 done
together this week"). Who added and who ticked off come from Todoist's own records, which are right for everyone
using their own Todoist account; actions from the phone app are credited to the phone's person (a note on added
items, and a small tick log in `DATA_DIR/phone/ticks.json`). When something new appears on a list, from anywhere,
the TV says so for a few seconds with the person's face: "Priya added Avocado".

## Phone app

A small app on everyone's phone: a remote, the lists, adding events, sending photos, and these settings. Off by
default; setup, Cloudflare and iPhone steps are in [phone-app.md](phone-app.md).

| Setting | Default | |
|---|---|---|
| `PHONE_APP` | `off` | `on` starts the phone app's own listener, and the TV's settings card shows a QR code to pair a phone instead of the setup page. |
| `PHONE_HOST` | `127.0.0.1` | `127.0.0.1` when phones come through a tunnel (`PHONE_URL`); `0.0.0.0` for home Wi-Fi only. |
| `PHONE_PORT` | `8789` | The phone app's port. Must differ from `PORT`. **The only port a tunnel may point at.** |
| `PHONE_URL` | *(none)* | The address phones use, e.g. `https://home.example.com` (no path). Goes into the pairing QR codes and invites. Required when `PHONE_HOST` is `127.0.0.1`. |
| `CF_ACCESS_TEAM` | *(none)* | Your Cloudflare Zero Trust team name (`myhome` or `myhome.cloudflareaccess.com`). With `CF_ACCESS_AUD`, every request must carry a token Cloudflare signed for that Access application. Set both or neither. |
| `CF_ACCESS_AUD` | *(none)* | The Access application's **Application Audience (AUD) Tag**. |
| `ANTHROPIC_API_KEY` | *(none)* | Optional: type a sentence instead of filling in a form. **A secret.** The sentence, today's date, the time zone, the family's names and the list names go to Anthropic; nothing else. Paid per use. |
| `ASSISTANT_MODEL` | `claude-opus-5-5` | The Claude model for sentences. If it declines a request, Anthropic retries on a fallback model in the same call. |

The phone app keeps its own state in `<DATA_DIR>/phone/` (paired phones as key hashes, the notification keys,
which photos are hidden; all owner-only), and photos sent from phones in `<DATA_DIR>/photos/` as `u-….jpg`.

## Jarvis, the voice assistant

Say "Jarvis" to the TV. Off by default; how it works, privacy and tuning are in [voice.md](voice.md).

| Setting | Default | |
|---|---|---|
| `VOICE` | `off` | `on` starts listening for "Jarvis". Needs `GROQ_API_KEY` and a USB microphone. |
| `GROQ_API_KEY` | *(none)* | From [console.groq.com/keys](https://console.groq.com/keys); the free plan is enough and needs no card. **A secret.** |
| `VOICE_MIC` | *(first USB microphone)* | An ALSA device, e.g. `plughw:CARD=USB,DEV=0` (`arecord -l` lists them). |
| `VOICE_SPEAK` | `on` | `off`: he answers on screen only (saves about 250 MB of memory). |
| `VOICE_QUIET` | `22:00-07:00` | When he only writes; `off` = he always speaks. |
| `VOICE_OUTPUT` | *(the HDMI port with the TV)* | An ALSA device, e.g. `default:CARD=vc4hdmi0` (`aplay -l` lists them). |
| `VOICE_SENSITIVITY` | `9` | How easily it takes something for its name, 1–14. Higher if it misses you, lower if it wakes by itself. |
| `VOICE_DAILY_LIMIT` | `90` | Most recordings sent in a day; a spoken "yes" is one too. Groq's free plan allows 100. |
| `VOICE_MODEL`, `VOICE_SPEECH_MODEL` | `openai/gpt-oss-120b`, `whisper-large-v3-turbo` | Groq models. The first must support strict structured output. |

## Games mode

Retro games on the TV with an Xbox or PlayStation controller: the controller's Xbox / PS button opens the games shelf.
Off by default. Setup, adding games and pairing controllers: [games.md](games.md).

| Setting | Default | |
|---|---|---|
| `GAMES` | `off` | `on` shows the games shelf, and makes the installer add RetroArch and the consoles' emulators (about 0.5 GB on disk; nothing in memory until a game runs). |
| `GAMES_DIR` | `<DATA_DIR>/games` | Where the game files are (sub-folders are fine). |
| `GAMES_AUDIO_DEVICE` | *(the TV's HDMI port)* | The ALSA device for game sound, e.g. `hdmi:CARD=vc4hdmi1,DEV=0`. Only needed if sound goes to the wrong place. |

## Screens

| Setting | Default | |
|---|---|---|
| `VIEW_ROTATION` | `today:3, family:1, week:1, month:1, ambient:1` | Screens shown in turn, each for its minutes, in a loop counted from midnight. `today:1` on its own stops the rotation. Screens: `today` (Home), `family`, `week`, `month`, `ambient` (Photo). A rotation set before 0.5.0 has no `family`: add `family:1` (or use Family → Screens on the phone). |
| `VIEW_WEEK_HOURS` | *(empty)* | Keep the Week screen on during these hours, e.g. `05:00-10:00`. |

The **Family** screen gives each person a lane: their face, today's events (from their own calendar, or a shared one
when the title names them: "Maya's checkup") and what's theirs on the lists, with "Everyone" along the bottom
(shared events, dinner, what nobody has taken). Headings across the screens take a soft accent colour from the
photo on screen.

Between 10 PM and 5 AM, only the dimmed Home screen is shown. ← and → switch screens for 5 minutes; ↓ and ↑ page the
Month screen through the next 6 months (↓ from any screen opens next month; a future month goes back after 2 minutes); Esc goes back to the schedule.

## Server

| Setting | Default | |
|---|---|---|
| `PORT` | `8787` | |
| `HOST` | `127.0.0.1` | Keep it local. `0.0.0.0` exposes your calendar to your whole network, and there is no login. |
| `DATA_DIR` | `./data` | Caches and processed photos, rebuilt on the next sync if deleted, except what came from phones: `phone/` (paired phones) and the photos sent from them (`photos/u-*.jpg`). |
| `SETUP_PORT` | `8788` | The phone setup page's port. Open on your network only while setup is active. |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug` or `trace`. |
| `CALDAV_URL` | `https://caldav.icloud.com/` | Any standard CalDAV server should work. |
| `STATIC_DIR` | `./dist/web` | Where the built display is served from. |
| `WATCHDOG_SERVER_UNIT`, `WATCHDOG_KIOSK_UNIT` | `ourglass.service`, `ourglass-kiosk.service` | The systemd units the watchdog restarts. |
