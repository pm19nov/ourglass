# 01 · The family phone app

> **The phone is how the family talks to Ourglass. The TV only shows.**

Status: **built in 0.4.0** (December 2026), off by default (`PHONE_APP=off`). Phase 0 (Access inside the installed
iPhone app) and the family's own trial are still to do: see [phone-app.md](../phone-app.md).

### As built: what changed from this plan

- **All phases landed together**, behind one switch, rather than one release per phase. Each phase's "done" is the
  trial checklist in phone-app.md.
- **Notification keys are made automatically** on first start (`data/phone/vapid.json`, owner-only), instead of
  `PUSH_PUBLIC_KEY` / `PUSH_PRIVATE_KEY` in `.env`: one less secret to copy by hand.
- **Cloudflare Access is strongly recommended, not enforced,** with `PHONE_URL`: the server warns at startup without
  it. A home that uses a different gate in front (Tailscale, a VPN) still works; the device key is always required.
- **First-run setup still uses the old setup page.** A fresh Pi has no phone app yet to pair from; once set up and
  `PHONE_APP=on`, the TV's settings card shows the pairing QR code instead, and settings live in the app.
- **Guest invites are made on a grown-up's phone** (Family → Phones → Invite), not on the TV's card.
- **Routes live in one file** (`server/src/phone/app.ts`) instead of one per area: about 800 lines, easier to audit
  as a whole for the role checks.
- **No `cloudflared` unit in `deploy/`:** Cloudflare's own installer sets up its service; phone-app.md has the steps.
- **Push endpoints are limited to the browsers' push services** (Apple, Google, Mozilla, Microsoft), so a paired
  phone can't make the Pi send requests anywhere else.
- **Open decision 3** (who added an item): a line in the Todoist description, "Added by Riya with Ourglass".

## Why

The TV has no touch screen, so today everything beyond looking needs the TV remote, a game pad, or `.env`. Cozyla
answers that with a touch screen on the counter. We answer it with the screen already in everyone's pocket:

- **For the family:** add milk from the shop, send tonight's photos to the TV, switch the TV on, tick off a chore,
  change a setting, all in a few seconds, from the sofa or from anywhere.
- **Against Cozyla and friends:** a 43" calm screen across the room plus a phone app for every family member, no
  subscription, the data at home, and things a sealed device can't do (add an event by typing a sentence, Siri
  shortcuts to the house).
- **For selling it:** the first five minutes decide. Scan a code on the TV, two minutes on the phone, and the TV
  fills with your weather, calendar and photos while you watch.

## What it is (and isn't)

A **web app you add to your home screen** (a PWA), served by the Pi. Not an App Store app: no review, no developer
account, no updates to install. A new Ourglass release updates every phone the next time it opens the app.

- **Works on iPhone and Android:** full screen, own icon, notifications once installed (iOS 16.4+), photos and camera.
- **Not possible as a web app:** appearing in the iPhone Share menu, home-screen widgets, running in the background.
  If those are ever needed, the same app is wrapped with Capacitor for the App Store; nothing is rewritten.

## Feel: super cozy, super easy, very friendly

These rules are the product. Every screen is checked against them.

1. **One thumb, one tap.** Everything important sits in the bottom half of the screen, in reach of the thumb. Touch
   targets at least 48 pt. The most common action of each screen is the biggest thing on it.
2. **No Save buttons.** A change applies at once, shows on the TV within a second, and offers **Undo** for a few
   seconds. No "are you sure?" dialogs; Undo is the safety net. The only exceptions are destructive acts with no
   Undo (unpairing a phone, factory reset), which ask once, in plain words.
3. **Warm, plain words.** "Good evening, Riya" not "Dashboard". "Couldn't reach home, I'll send it when I can" not
   "Network error". Never: CEC, CalDAV, iCal, webcal, ports, paths, tokens, `.env`. Technical things live behind one
   **Advanced** door, closed by default.
4. **People first.** The family is the centre: each person has a name, a colour, a face (photo or emoji), their
   calendars and their phone. Settings are organised around people and the home, not around data sources.
5. **The TV answers.** Whatever you do on the phone, the TV reacts: the event appears, the photo fades in, a small
   "Added by Riya" toast. Seeing the TV respond is the joy.
6. **Never lose a tap.** Offline or away from home, actions go into an outbox and are sent when the house is
   reachable. The app says so kindly and shows a small "1 waiting" badge.
7. **Playful, not noisy.** The same dark Glass look as the TV, rounded and soft, gentle springy motion on tap, a
   little confetti when the grocery list is done. No sounds, no streaks, no nagging, no ads, ever.
8. **Readable by grandparents.** Follows the phone's text size (Dynamic Type), high contrast, icons always paired
   with a word on first use.
9. **Kids can join.** A kid's phone or tablet can use the remote and add to lists, not change settings or unpair.

Design note: phones have fast GPUs, so the phone app may use `backdrop-filter` and richer motion. The no-blur and
opacity/transform-only rules in CLAUDE.md are for the Pi's display, and still apply to everything the TV draws.

## What the family sees

Bottom tab bar with five places; the middle one is the big **＋**.

| Tab | What's there |
|---|---|
| **Home** | A greeting, what's on the TV now (a live mini picture of the screen), today at a glance (next events, weather), the lists with their counts, and one-tap shortcuts: TV on/off, show photos, show the week. |
| **Remote** | A large swipe pad (swipe to move, tap for OK, two-finger tap or a button for Back), with a D-pad mode for people who prefer buttons. TV power. Jump straight to a screen (Home, Week, Month, Photos). |
| **＋** | One sheet to add anything. A text box first: "milk, eggs, bread" or "Swim class for Riya every Tuesday at 5". Below it, three big buttons: **Item**, **Event**, **Photo**. |
| **Photos** | The photos on the TV as a grid. Add from the phone (pick several, or take one). Hide one from the TV with a swipe. Choose "Show this now". |
| **Family** | The people, the home (city, formats, TV hours), the screens, linked accounts, paired phones, and the Advanced door. |

### Key journeys (each one is a test of the design)

1. **First set-up (new TV):** the TV shows a QR code and "Scan me with your phone". The phone opens a welcome, then
   five steps, each ending with "look at your TV":
   1. Where's home? (city search) → the weather appears on the TV.
   2. Who lives here? (names, colours, faces) → names appear.
   3. Your calendars (Sign in with Google, or guided iCloud) → the week fills in.
   4. Your photos (pick some now, or link an album) → the first photo fades in.
   5. "Add Ourglass to your Home Screen", with a picture of where the Share button is.

   **Target: under 3 minutes, with no instructions outside the app.**
2. **Join an existing home (second phone):** on any paired phone, Family → Invite → a QR code or a link. Or on the TV:
   device card → "Add a phone". The new phone picks who it belongs to and is in.
3. **Add milk at the shop:** open the app → ＋ → type "milk" → done. Off Wi-Fi it still works (through the tunnel).
   With no signal at all, it waits in the outbox.
4. **Show tonight's photos:** Photos → ＋ → pick 12 → they're on the TV in seconds, with "Show this now" on the
   first.
5. **Switch the TV on and show the week:** Home → TV on → Week. Two taps.
6. **Add an event by typing:** ＋ → "Dentist for Aarav next Thursday 4:30" → a preview card (who, what, when,
   repeat, which calendar) → tap **Add** → it's on the TV.
7. **Change a setting:** Family → Home → 24-hour clock. The TV changes while you watch. Undo for 5 seconds.
8. **A guest wants the remote:** the TV device card → "Guest remote" → a QR code that works only on home Wi-Fi, only
   for the remote, for 2 hours.

## How it works

```
Phone (installed web app)
  │ HTTPS
  ▼
ourglass.pmahajan.dev ── Cloudflare Access (family emails only) ── Cloudflare Tunnel (outbound from the Pi)
                                                                     │
                                                                     ▼
Pi: phone listener 127.0.0.1:8789  ── only /app/* and /api/phone/* ──► the Ourglass server (same process)
                                                                     │ server-sent events (local only)
                                                                     ▼
                                                               the TV display (Chromium)
```

### The phone listener (the most important safety rule)

`cloudflared` runs on the Pi and connects to the server **from 127.0.0.1**. Today's "only from this device" checks
(`isLoopback` in `server/src/setup/routes.ts`, the games routes) trust the loopback address, so **a tunnel aimed at
:8787 would pass them all**: anyone through the tunnel could start setup or launch things as if they were the TV.

So the tunnel never points at the main server. The phone app gets **its own Fastify listener** (`PHONE_PORT`,
default 8789) in the same process that registers **only** the phone routes and the app's files. Nothing else exists
on it. Tests assert that every non-phone route is a 404 there.

### Who may do what

Three locks, each enough on its own to stop a stranger:

1. **Cloudflare Access** in front of the hostname: only the family's emails, signing in with a one-time email code
   or Google. Long sessions (weeks) so nobody signs in often.
2. **The Access token is verified on the Pi:** the `Cf-Access-Jwt-Assertion` header is checked against the team's
   public keys and the application's audience (`CF_ACCESS_TEAM`, `CF_ACCESS_AUD`). A request without a valid one is
   refused even if it reaches the listener some other way.
3. **Each phone has its own device key.** Pairing (QR code on the TV, or an invite from a paired phone) gives the
   phone a random 256-bit key in an HttpOnly, Secure, SameSite=Strict cookie. The Pi stores only its hash
   (`data/phones.json`, owner-only, written atomically), with the person, the role, a name ("Riya's iPhone") and
   when it was last seen. Unpairing deletes the hash. Keys never appear in logs.

**Roles:** *grown-up* (everything), *kid* (remote, lists, photos; no settings, no pairing), *guest* (remote only,
home Wi-Fi only, expires). Checked on the server for every route, never only hidden in the UI.

**Writes are narrow:** the phone API can only do the listed actions below, each validated with zod, with body size
limits. Settings changes go through the same validation as startup (`loadConfig`) before anything is written, as the
setup page does today.

### The phone API (`/api/phone/*`)

| Area | Routes (sketch) |
|---|---|
| Pairing | `POST pair` (one-time code → device key), `POST invite` (grown-up → one-time code), `GET me`, `DELETE phones/:id` |
| Home | `GET home` (greeting data, today, lists summary, what's on the TV) |
| Remote | `POST remote/key` (`up/down/left/right/ok/back`), `POST remote/view`, `POST tv/power` |
| Lists | `POST lists/:list/items`, `POST items/:id/done`, `POST items/:id/undo` |
| Events | `POST events/parse` (sentence → preview), `POST events` (create), `DELETE events/:id` (undo) |
| Photos | `POST photos` (multipart upload), `POST photos/:id/hide`, `POST photos/:id/show-now` |
| Settings | `GET settings`, `PATCH settings` (one or a few keys, applied live), `POST settings/undo` |
| Push | `POST push/subscribe`, `DELETE push/subscribe` |

### Phone → TV in under a second

The display polls today (every minute or more), which is too slow for a remote. Add one **server-sent events**
stream, `GET /api/display/stream`, local only, that the display opens at start. The server pushes:

- `key` → the display dispatches a `KeyboardEvent`, exactly as `web/src/gamepad.ts` does for a game pad, so the
  existing remote logic (`shared/select.ts`, `web/src/glass.ts`) needs no change;
- `refresh` with a source name → refetch that source now (after an item, event or photo was added);
- `config` → apply new display settings without a reload;
- `toast` → "Added by Riya", shown briefly (opacity only).

Reconnects on its own. If the stream is down, polling still works as today.

### Settings that apply live

Today saving settings writes `.env` and the server restarts. Split the settings:

- **Display settings** (formats, names, colours, screen rotation, photo interval, TV hours) are held in a small
  `ConfigStore` the routes read from. A change validates, writes `.env`, updates the store, and pushes `config` to
  the display. No restart.
- **Source settings** (accounts, calendar links, album) still restart the server, which takes a few seconds. The
  phone shows "Ourglass is getting your calendars…" and waits for `/api/health`, so it feels like progress, not a
  restart.

Undo keeps the previous value of each changed key for 30 seconds.

### Lists

Todoist is read-only today (`server/src/todoist.ts`, GET only). Add the write calls: create a task in a project or
section, close a task, reopen it (Undo). After a write, refresh the `CachedSource` at once and push `refresh lists`.
Items show who added them (stored as a Todoist label or description, decided in phase 3). Recorded-response tests,
as for the read client.

### Events

- **iCloud calendars:** CalDAV can write. Create an event with `PUT` of an iCalendar object into the chosen calendar,
  delete it for Undo. We already hold the app-specific passwords. Tests against recorded responses.
- **Google calendars:** connected through secret iCal links today, which are read-only. Writing needs "Sign in with
  Google" (OAuth with the calendar scope). That is its own piece of work and its own decision (Google's app review
  for a calendar scope); until then, an event can only be added to iCloud calendars, and the app says so kindly.
- **Typing a sentence:** `POST events/parse` sends the sentence, today's date, the time zone and the family's names to
  the Claude API (a small, fast model), and asks for one structured event (title, person, start, end or all-day,
  repeat rule). The answer is validated with zod and **always shown as a preview card** to confirm; nothing is
  written from the model's output directly. Without `ANTHROPIC_API_KEY`, the ＋ sheet shows the plain event form
  instead. The same parser splits "milk, eggs and bread" into list items. Privacy: the sentence goes to Anthropic;
  the Advanced door says so.

### Photos

A third photo source next to the album and the folder: **from phones**, kept in `data/uploads/`. The upload is
checked (type, size limit per photo, count per request), rotated by its EXIF orientation, **stripped of location and
other metadata**, and fed into the existing processing (1920 px, the blurred copy). The display is told to refresh
photos. Hiding a photo keeps it out of rotation without deleting it.

iPhones shoot HEIC. Safari usually converts to JPEG when uploading from a web page; phase 5 checks this on a real
iPhone and, if HEIC arrives, converts it on the Pi.

### Offline and away

- A **service worker** caches the app itself, so it opens instantly and offline.
- An **outbox** in IndexedDB holds actions that couldn't be sent, retries with backoff, and shows "1 waiting".
  Each action has an id, so a retry never adds milk twice (the server remembers recent ids).
- If Cloudflare's sign-in expires inside the installed iPhone app, background requests get a redirect the app
  can't follow. The app detects that and shows a friendly "Sign in again" screen, not an error.

### Notifications (later phase)

Web Push with VAPID keys (`.env`). Only what a family wants: "Riya's PTM in 1 hour", "Riya added 3 things to
Groceries", "The TV couldn't switch on this morning". Each kind on or off per phone. iPhone needs the app installed
and a tap on "Allow" inside it.

### Siri and Shortcuts (later phase)

The Shortcuts app can call the phone API: "Hey Siri, add milk to Ourglass", "Hey Siri, TV on". Each shortcut uses a
grown-up-made **shortcut key** (like a device key, limited to a few actions) plus a Cloudflare Access service token.
The Family tab offers ready-made shortcuts to install.

## New settings

Validated in `server/src/config.ts`, documented in `.env.example` and `docs/configuration.md`, as every setting is.

| Setting | Default | |
|---|---|---|
| `PHONE_APP` | `off` | Turns the phone app and its listener on. |
| `PHONE_PORT` | `8789` | The phone listener, bound to 127.0.0.1. The tunnel points here, never at `PORT`. |
| `PHONE_URL` | empty | The public address, e.g. `https://ourglass.pmahajan.dev`, used in QR codes and invites. |
| `CF_ACCESS_TEAM`, `CF_ACCESS_AUD` | empty | Cloudflare Access team domain and application audience, for verifying its token. Both required when `PHONE_URL` is set. |
| `ANTHROPIC_API_KEY` | empty | Optional: typing a sentence to add events and items. Secret. |
| `PUSH_PUBLIC_KEY`, `PUSH_PRIVATE_KEY` | empty | *(As built: not settings; made automatically, see above.)* |
| `PHONE_HOST`, `ASSISTANT_MODEL` | `127.0.0.1`, `claude-opus-5-5` | *(As built.)* `0.0.0.0` for home Wi-Fi only; the model for sentences. |

## Code layout (proposed)

| Path | |
|---|---|
| `phone/` | The phone app: framework-free TypeScript like `web/`, its own Vite entry, manifest, icons and service worker. |
| `shared/phone.ts` | Types and zod schemas for the phone API, used by both sides. |
| `server/src/phone/listener.ts` | The separate Fastify listener and its route guard. |
| `server/src/phone/devices.ts` | Pairing codes, device keys (hashed), roles, invites. |
| `server/src/phone/access.ts` | Cloudflare Access token verification (keys cached, refreshed on rotation). |
| `server/src/phone/routes/*.ts` | One file per area: home, remote, lists, events, photos, settings, push. |
| `server/src/display-stream.ts` | The server-sent events stream to the display. |
| `server/src/settings-store.ts` | Live display settings, undo. |
| `server/src/assistant.ts` | Sentence → structured event or items (Claude API), with the schema check. |
| `deploy/` | A `cloudflared` systemd unit (optional), installed only when `PHONE_URL` is set. |

## Cost on the Pi

| | Estimate | To measure in |
|---|---|---|
| Phone listener and routes (same Node process) | a few MB | phase 1 |
| Server-sent events stream | negligible | phase 2 |
| `cloudflared` | tens of MB (a guess) | phase 0 |
| Uploaded photos on disk | ~0.5 MB each after processing | phase 5 |

No new always-on process except `cloudflared`. No audio, no portals, nothing from the lean session's off list is
turned back on. Measured numbers go into the memory budget in `docs/architecture.md`.

## Phases

Each phase ships on its own, behind `PHONE_APP`, and leaves the TV working exactly as before when it's off.

### Phase 0 · Prove the risky part (about an hour, before any code)

1. Run `cloudflared` on the Mac with a test page at `ourglass-test.pmahajan.dev`, behind Access.
2. On an iPhone: add to Home Screen, sign in, close, reopen the next day, force a logout, see what the app gets.
3. Check the Cloudflare terms for photos through a tunnel, and the Access free plan's user count and longest session.
4. With the user's OK: run `cloudflared` on the Pi, measure its memory. Delete the test hostname afterwards.

**Done when:** we know Access inside the installed iPhone app is acceptable, or we've chosen Tailscale or a small
relay instead. The rest of the plan doesn't change either way: only the box in front of the phone listener does.

Use a single-level hostname (`ourglass.pmahajan.dev`, not `a.b.pmahajan.dev`): Cloudflare's free certificate only
covers one level.

### Phase 1 · Foundation: pair a phone, open the app

- The phone listener, the route guard and the Access check.
- Pairing from the TV (device card → "Add a phone" → QR code) and invites; roles; `phones.json`.
- The app shell: tab bar, Home tab with the greeting and today, the install guide, the "can't reach home" state.
- Manifest, icons, service worker.

**Done when:** a second phone can be paired in under 30 seconds; a stranger through the tunnel without Access gets
nothing; a request on the phone listener for any non-phone route is a 404 (tested); an unpaired browser that passes
Access sees only "Ask someone at home to add this phone".

### Phase 2 · The remote

- The display stream; the swipe pad and D-pad; TV power; jump to a screen; the live "now on TV" on Home.

**Done when:** a swipe moves the TV's focus in under 300 ms at home (measure through the tunnel too); the TV turns on
from the phone; the TV still works with the stream down.

### Phase 3 · Lists

- Add items (one or several), tick off, Undo; who added it; the outbox; the toast on the TV.

**Done when:** "milk" typed at the shop is on the TV within 5 seconds; ticked items vanish from the TV; an action made
offline arrives once, not twice, when the phone is back.

### Phase 4 · Settings, reborn (replaces the setup page)

- The Family tab: people with colours and faces, home, screens, TV hours, linked accounts, paired phones, Advanced.
- Live display settings with Undo; source settings with the friendly wait.
- The first set-up journey, on the TV's QR code, ending in "Add to Home Screen".
- Then retire `server/src/setup/page.ts` and its temporary listener, keeping its safety rules (known keys only,
  validation before writing, secrets never sent back).

**Done when:** a fresh Pi is set up from a phone in under 3 minutes by someone who has never seen it; every setting
the old page had is here; no setting needs `.env` by hand except the Advanced few.

### Phase 5 · Photos from the phone

- Upload, metadata stripping, the "from phones" source, hide, show now; the HEIC check on a real iPhone.

**Done when:** 12 photos picked on an iPhone are on the TV within 30 seconds; none of them carries a location; the
Pi's memory stays inside the budget during the upload.

### Phase 6 · Events, and typing a sentence

- Create and delete iCloud events; the sentence parser with the preview card; items from a sentence.
- Decide on Google sign-in (its own small plan).

**Done when:** "Dentist for Aarav next Thursday 4:30" becomes the right event, on the right calendar, in the right time
zone, after one tap on the preview; a wrong parse is fixed on the card before adding; with no API key the form works.

### Phase 7 · Notifications and Siri

- Web Push with per-kind switches; shortcut keys and ready-made shortcuts.

**Done when:** an iPhone with the app installed gets "PTM in 1 hour"; "Hey Siri, add milk to Ourglass" works off
Wi-Fi.

### Before phase 4: fix today's setup page

At iPhone width (430 px) the current page looks cut off on the right: the Search, Remove and Save buttons run off the
screen. Confirm on a real phone and fix it now; families still use this page until phase 4 replaces it.

## Tests

Data layer first, as everywhere in Ourglass:

- Pairing codes (single use, expiry), device key hashing, roles per route, invite flow.
- **The guard:** every route not on the phone list is a 404 on the phone listener; local-only routes refuse the
  phone listener even though `cloudflared` connects from loopback.
- Access token verification: valid, expired, wrong audience, wrong signer, key rotation.
- Todoist and CalDAV writes against recorded responses; Undo.
- The sentence parser: schema validation of model output, time-zone and DST edges, refusal of malformed answers
  (the model is mocked in tests).
- Uploads: type and size limits, EXIF rotation, metadata stripped.
- The outbox's de-duplication by action id.
- Settings: live apply, Undo, validation identical to startup.
- No secret (device keys, Access tokens, API keys) in logs: a test that scans log output.

## Risks

| Risk | What we do |
|---|---|
| Access sign-in inside the installed iPhone app is clumsy or expires badly | Phase 0 decides; long sessions; the "Sign in again" screen; fall back to Tailscale or a relay. |
| A tunnel to the main port would bypass local-only checks | The separate phone listener, and tests that prove it. |
| Remote lag through Cloudflare | Measure in phase 2; later, a home-only direct path for the remote. |
| Cloudflare sees the phone's traffic (TLS ends at Cloudflare) | Said plainly in Advanced. The TV itself never depends on Cloudflare and works offline. |
| `cloudflared` memory on 2 GB | Measured in phase 0; it's optional and off unless `PHONE_URL` is set. |
| Other families don't have `pmahajan.dev` | This is the prototype. For other homes: our own domain with a tunnel per home, or Tailscale. Its own plan when we get there. |
| A sentence is parsed wrongly | Always a preview card; nothing written without a tap. |

## Open decisions

1. **Remote access:** Cloudflare Tunnel + Access (chosen, pending phase 0) or Tailscale.
2. **Google Calendar writes:** add "Sign in with Google" in phase 6, or stay read-only for Google.
3. **Who added an item** in Todoist: a label, or a line in the description.
4. **Kids' devices:** paired like a phone with the kid role, or a simpler "kid remote" with no lists.
