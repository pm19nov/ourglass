# Jarvis, the voice assistant

Talk to the TV from across the kitchen:

- "Jarvis, add milk and eggs, and swim class every Tuesday at five."
- "Jarvis, we've got the bread." (ticks it off)
- "Jarvis, what's on this weekend?", "What do we have in January?", "When is Diwali?", "When is Maya's birthday?"
- "Jarvis, how much memory is free?", "Where are you?", "What time is it in Mumbai?", "How do I pair a phone?"
- "Jarvis, show the month."
- "Jarvis, undo that."

Say it in one breath, or say "Jarvis", wait for the orb, then ask. "Hey Jarvis" works too.

An orb appears while it listens. Anything it wants to add or tick off is shown first: say **"yes"** or press **OK**; say
"no", press **Back** or walk away and nothing happens. You can correct it instead ("make it six"). After "Done!",
**Back** takes it out again, and "Jarvis, undo" works for ten minutes.

It answers on screen and out loud, through the TV (which has to be on the Ourglass input). Long lists stay on screen.
It listens again when it has finished speaking; **OK** or **Back** stops it. Between 22:00 and 07:00 it only writes
(`VOICE_QUIET`); `VOICE_SPEAK=off` keeps it silent always.

It can't change or delete events that already exist.

## Setup

1. Plug a USB microphone into the Pi. A webcam's microphone is fine; its camera is never opened.
2. Make a free key at [console.groq.com/keys](https://console.groq.com/keys) (no card needed).
3. In `.env`: `VOICE=on` and `GROQ_API_KEY=…`, then restart Ourglass.

On first start it downloads its voice (77 MB; not with `VOICE_SPEAK=off`) and two models (62 MB) into `<DATA_DIR>/voice/models` and checks them: OpenAI's Whisper
(`base.en`, compacted, from the whisper.cpp project) and the Silero speech detector. Both are MIT licensed; the voice is described below. It needs
64-bit Raspberry Pi OS 12 or later.

## Privacy

- **Waiting for "Jarvis" happens on the Pi.** The last phrase, two seconds at most, is held in memory and overwritten;
  nothing is saved or sent.
- **After its name**, the recording of that request (17 seconds at most, with the name) goes to [Groq](https://console.groq.com/docs/your-data) to become text. So does a reply
  while the orb is asking for one. When it mistakes something for its name, that sentence goes too: the orb shows it.
- **The text then goes back to Groq with as little as possible:** the date and time zone, the names of your lists, and
  a family name only if it was just spoken. Every request also has a short fact sheet about Ourglass itself: its place name, your
  world clocks, the device's readings and version, the screens, the games' titles, and how many photos and phones there are;
  never keys, addresses or phones' names. For a question about plans, the Pi searches the calendar itself (up to 18
  months ahead) and sends only the events that match (title, time, place; never notes). Open list items and the weather
  go only when a request needs them. People are "@partner" or "@kids" there;
  the real names are filled in on the Pi. (An event's own title is sent as it is.)
- **Its voice is made on the Pi:** what it says out loud isn't sent anywhere.
- No photos, accounts or passwords.
- By default Groq doesn't keep requests, except for up to 30 days when looking into errors or abuse. **Zero Data
  Retention**, in Groq's Data Controls, turns that off too: switch it on.
- What was said is never written to Ourglass's log.
- **Microphone off:** select the device pill (CPU, RAM), press OK, then ▲ or ▼. The microphone is closed, not just
  ignored, and stays off through restarts.

## If something's off

The device card says what the microphone is doing. The log has more (`journalctl _SYSTEMD_USER_UNIT=ourglass.service`,
lines starting with `voice:`), including how sure it was each time it woke.

| | |
|---|---|
| It misses "Jarvis" | Raise `VOICE_SENSITIVITY` (10 or 11). |
| It wakes by itself | Lower it (7). Words like "Java" or "Harvest" at the start of a sentence can do it. A false start disappears on its own and can't add anything. |
| "Sends only silence" | Ourglass switches a USB microphone on by itself; look for a mute button on it, or `amixer -c <card>`. |
| It doesn't speak | `curl localhost:8787/api/voice`: `speech` says why. Is the TV on the Ourglass input, with the volume up? Then `aplay -l` and `VOICE_OUTPUT`. |
| Wrong microphone | `arecord -l`, then set `VOICE_MIC`. |
| "I've reached the free limit" | The free plan allows 100 requests a day, and about 5 questions a minute (Groq counts words too). When the main model is busy, a smaller one answers. OK on the remote doesn't use one; a spoken "yes" does. |

To try it without a microphone:
`curl -X POST localhost:8787/api/voice/say -H 'content-type: application/json' -d '{"text":"add milk"}'`

## How it works

```
microphone ─► ear process ───────────► server ─────────────────────► display
 (arecord)    its name, end of         Groq: speech → text → plan    orb, cards
              speech (on the Pi)       checks, waits for "yes",
                                       writes to Todoist / iCloud
```

- **The ear is its own process**, so a crash in native code or a bad webcam can't take the TV down. It gets no secrets
  and is restarted by the server.
- **A quiet room costs almost nothing:** the networks only run while something is louder than the room's background,
  and then catch up on the moments before.
- **Its name is found by a small Whisper** ([native/name-spotter](../native/name-spotter/README.md)), asked once per
  phrase: "how likely is it that this begins with *Jarvis*?" Asking for the odds rather than a transcript is what makes
  a small model work with an accent across a room, where it often writes "Davis" or "that means". Only the start of a
  phrase counts, so "I told Jarvis" doesn't wake it. In tests it heard 17 of 17 tries from a sofa, with no false alarm
  in two hours of audiobooks; ready-made wake-word models heard 2 of 10.
- **The mouth is a process of its own too** (`mouth-process.ts`). It writes numbers, dates and symbols as words
  (`shared/speakable.ts`), makes the sound sentence by sentence and plays the first while making the next. The ear is
  shut meanwhile, so it never answers itself. If anything fails, the words are on the screen and the conversation goes on.
- **The voice can be exchanged** (`piper.ts`): now it is [Piper](https://github.com/OHF-Voice/piper1-gpl)'s British
  English model, trained on the [VCTK recordings](https://datashare.ed.ac.uk/handle/10283/3443) of the University of
  Edinburgh (CC BY 4.0). The words become phonetic letters with [phonemizer](https://github.com/xenova/phonemizer.js),
  which contains [espeak-ng](https://github.com/espeak-ng/espeak-ng) (GPL-3.0).
- **The model only proposes.** Dates, times, lists and item ids are checked against real data, and nothing is written
  without a yes.
- **Dates come from the calendar:** the cards under an answer are drawn from your real events. Birthdays and festivals
  are found only if they are in a calendar Ourglass shows.
- **Audio stays off** in the lean session: ALSA is used directly, both ways, without PipeWire.

**Cost:** measured on a Pi 4: about 210 MB of memory, 3% of a core in a quiet room, and three cores for 0.6 seconds
(1.6 at worst) when someone starts to speak, at a lower priority than the TV's picture. His voice
adds about 350 MB, and takes about half as long to make as to say. The network runtime
(`onnxruntime-node`, 25 MB) and the name spotter (2 MB) come with the release.
