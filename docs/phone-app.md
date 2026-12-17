# The phone app

A small app on everyone's phone for the things the TV remote is clumsy at:

- **Remote:** swipe and tap to move around the TV, jump to a screen, switch the TV on or off.
- **Lists:** add to groceries and chores (several at once: "milk, eggs and bread"), tick things off. The TV shows it
  within a second, with "Riya added Milk".
- **Events:** add to an iCloud calendar from a short form, or by typing a sentence ("swim class for Riya every Tuesday
  at 5"). Undo for an hour.
- **Photos:** send photos from the phone straight to the TV's slideshow; hide any photo from the TV.
- **Family:** names, the place, the screens, accounts, which phones are paired, invites, notifications, Siri.

It is a web app you add to the home screen (a PWA), served by Ourglass itself: no App Store, no account with us, and
every phone updates when Ourglass does. It works on iPhone (iOS 16.4 or later for notifications) and Android.

## Turn it on

The phone app is off until you turn it on. Choose how phones reach it.

### Home Wi-Fi only (simplest)

In `.env` on the Pi:

```bash
PHONE_APP=on
PHONE_HOST=0.0.0.0
```

Restart (`systemctl --user restart ourglass`). Phones on the same Wi-Fi reach it at `http://<the Pi's address>:8789`;
the pairing QR code carries that address. Away from home, the app keeps what you do in an outbox and sends it when
you are back.

Without HTTPS, phones won't offer notifications or a full-screen install on iPhone. For those, use the next way.

### From anywhere (Cloudflare Tunnel + Access)

For this you need a domain on Cloudflare (a free Cloudflare account is enough; Access is free for up to 50 people).
Nothing on your router changes and no port is opened: the Pi makes an outgoing connection to Cloudflare.

1. **Install `cloudflared` on the Pi** and create a tunnel: Cloudflare dashboard → Zero Trust → Networks → Tunnels →
   Create a tunnel → Cloudflared, then run the install command it shows on the Pi. It installs its own service.
2. **Point a public hostname at the phone port, and only that one:** in the tunnel, add a public hostname such as
   `home.example.com` with service **`http://localhost:8789`**. Never point a tunnel at port 8787 (the display's
   port): it trusts this device, and a tunnel's requests come from this device. Ourglass refuses such requests
   anyway, but don't rely on that.
3. **Put Access in front:** Zero Trust → Access → Applications → Add → Self-hosted, with the same hostname.
   - Policy: **Allow**, *Emails*: everyone in the family (each signs in with a one-time code sent to their email).
   - Session duration: **1 month** (so nobody signs in every day).
   - Copy the **Application Audience (AUD) Tag** from the application's overview.
4. **Tell Ourglass**, in `.env`:

   ```bash
   PHONE_APP=on
   PHONE_URL=https://home.example.com
   CF_ACCESS_TEAM=yourteam          # your Zero Trust team name (yourteam.cloudflareaccess.com)
   CF_ACCESS_AUD=<the AUD tag>
   ```

   and restart. Ourglass now checks Cloudflare's signed token on every request too, so a request that reaches the
   phone port any other way gets nothing.

Cloudflare sees the traffic between phones and home (that is how a tunnel works). The TV itself never depends on
Cloudflare and keeps working offline.

## Pair a phone

1. On the TV, open the device card (select the stats pill, OK) and press OK on **📱 Pair a phone**. A QR code
   appears for 10 minutes; Back closes it.
2. Scan it with the phone's camera. With Access, sign in with your email first.
3. Pick who you are, name the phone, done. The TV says hello.
4. **Add it to the home screen:**
   - iPhone: in Safari, Share → **Add to Home Screen**. Open it from there from now on.
   - Android: Chrome offers **Install app**; or ⋮ → Add to Home screen.

The first phone paired from the TV is a grown-up's. To add more phones, a grown-up opens **Family → Phones → Add a
phone** and picks grown-up, kid or guest; the invite is a link and a QR code, good once, for 24 hours (a guest's
for 2 hours, and the guest's phone stops working 2 hours after pairing).

| Role | Can |
|---|---|
| Grown-up | Everything: settings, accounts, phones and invites, events, hide photos. |
| Kid | Remote, lists (add and tick off, or type a sentence), photos (send, and delete their own), notifications. |
| Guest | Remote and the Home tab, for 2 hours. |
| Siri shortcut | Remote and adding to lists, nothing else. |

Unpair a lost phone from any grown-up's phone (Family → Phones). Anyone can unpair their own phone (Family → This
phone).

## Faces and names

In **Family → The people**, type each person's real name (it is how the TV knows who is who on the shared lists),
and tap their circle to give them a face from a photo: the Pi crops it around the face and the TV shows it beside
what's theirs. Tap again to change or remove it. Each phone is someone's (picked when pairing): what it adds or ticks
off is shown on the TV as theirs. **Family → Screens** turns the Family screen on or off and sets its minutes.

## Typing a sentence (optional)

Set `ANTHROPIC_API_KEY` (from [platform.claude.com](https://platform.claude.com), API keys) and restart. The ＋
button then takes a sentence and turns it into an event or list items, shown as a card to check and edit before
anything is added.

- What is sent to Anthropic: the sentence, today's date, the time zone, the family's display names and the names of
  the lists. Nothing else: no events, photos, addresses or accounts.
- It uses `claude-opus-5-5` (change with `ASSISTANT_MODEL`), at low effort so answers come back quickly. If the model
  declines a sentence, Anthropic retries it on a fallback model in the same call (server-side fallbacks).
- Billed per use by Anthropic; a sentence costs a fraction of a cent.

Without a key, the ＋ button offers the same forms without the sentence box.

## Notifications

Family → Notifications → **Turn on** (iPhone: only in the app opened from the home screen, iOS 16.4+). Each phone
chooses:

- **An hour before events** (timed events only);
- **When someone adds to a list** (never for what you added yourself);
- **If the TV doesn't switch on** in the morning (grown-ups).

The keys for notifications are made on first start and kept in `data/phone/vapid.json` (owner-only).

## Siri and Shortcuts

Family → Siri shortcuts → **Make a key** gives a key, shown once. In the Shortcuts app, add **Get Contents of URL**:

- URL: `https://home.example.com/api/phone/lists/default/items` (`default` is the first list)
- Method: POST; Headers: `Authorization: Bearer <the key>`, `x-ourglass: 1`, `Content-Type: application/json`
- Request body (JSON): `titles` → an array with the text to add (from **Dictate Text** or **Ask for Input**)

With Cloudflare Access, the shortcut also needs a **service token**: Zero Trust → Access → Service Auth → Create a
service token; in the Access application, add a policy with action **Service Auth** that includes that token; and
add its two headers, `CF-Access-Client-Id` and `CF-Access-Client-Secret`, to the shortcut. Treat both like
passwords.

## How it is kept safe

- **Its own port (8789), and only that one goes through a tunnel.** The display's port answers only this device and
  refuses anything carrying Cloudflare's headers.
- **Three locks:** Cloudflare Access (when set up), Cloudflare's signed token checked again on the Pi, and a key per
  phone. Keys are 256-bit, sent in a cookie the page's scripts can't read, and stored only as hashes
  (`data/phone/devices.json`, owner-only). Pairing codes are 128-bit, single use, and short-lived; after 20 wrong
  codes in 10 minutes every code is refused for a while.
- **Every route checks the phone's role.** Every change needs the app's own header and a same-site origin, so
  another website can't act for a signed-in phone. Requests are size-limited, validated and rate-limited.
- **Photos** are redrawn on the phone (no location or camera data leaves it), then cleaned and resized again on
  the Pi. Only images are accepted.
- **Settings** from a phone go through exactly the same checks as the setup page and startup. Passwords and tokens
  are never sent back to a phone.
- **Nothing secret is logged.** Tests check that no key, code or token reaches the log.

## Cost on the Pi

The phone listener runs in the same Node process as the display's server: a few MB, nothing while idle. Thumbnails
for the phone's photo grid are made once and cached in `data/cache/thumbs`. `cloudflared`, if used, takes about
30–40 MB.

## First trial checklist

Before relying on it, try each of these once on a real iPhone, at home and on mobile data:

1. Pair from the TV's QR code; add to the home screen; open it from there. Close and reopen: still paired.
2. With Access: let the session lapse (or revoke it in Zero Trust → My Team → Users), reopen the app: it says
   "Sign in again", and signing in brings you straight back.
3. Remote: swipe and tap; the TV's highlight moves within a second, at home and on mobile data.
4. Lists: add "milk, eggs and bread"; the TV shows them with a toast. Tick one off; Undo brings it back.
5. Events: add one with the form and one by sentence; both appear on the TV; Undo removes one.
6. Photos: send two from the camera roll with "show now"; the first appears on the TV.
7. Settings: change a name (the TV changes at once); change the temperature unit (the TV restarts and comes back).
8. Invite a guest from your phone; the guest's phone can use the remote, and stops after 2 hours.
9. Turn off Wi-Fi and mobile data, add an item: "1 waiting". Turn it back on: it is sent once, not twice.
10. Notifications: turn on, add an item from another phone, and get "Riya added …".

## When something is wrong

| What you see | What to do |
|---|---|
| The QR code opens a page that never loads | Home Wi-Fi: is the phone on the same Wi-Fi, and `PHONE_HOST=0.0.0.0`? Tunnel: does the public hostname point at `http://localhost:8789`, and is `cloudflared` running (`systemctl status cloudflared`)? |
| "Sign in again" every time | `CF_ACCESS_TEAM` or `CF_ACCESS_AUD` doesn't match the Access application. The journal says "could not fetch Cloudflare Access keys" if the team name is wrong. |
| "This phone isn't paired yet" | It was unpaired, or a guest's time ran out. Ask a grown-up for an invite. |
| "phone app off: … damaged" in the journal | `data/phone/devices.json` couldn't be read. Move it aside and pair the phones again; the TV keeps working meanwhile. |
| The TV doesn't react to the remote | The display listens for the phone over a live connection; it reconnects by itself within seconds. If it doesn't, the watchdog restarts the kiosk. |
