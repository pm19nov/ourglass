# 08 · Faces, who, and the Family screen

> **The TV shows who: who it's for, who added it, who did it. With faces, not names.**

Status: **built in 0.5.0** (December 2026). Replaces the chores half of plan 05; kids' stars and routines wait until
the kids are old enough.

## Why

Cozyla's strongest idea isn't its calendar, it's that everything belongs to a person: a colour, an avatar, a column.
Ourglass already knows the people (`NAME_YOU`, `NAME_PARTNER`, `NAME_KIDS`) and colours events by them, but its
lists are anonymous and nobody has a face.

We don't build a chore system of our own. The household's lists already live in a shared Todoist project, and an
assistant (Muse) and both grown-ups already add to them. Todoist records who added each item, who it's assigned to
and who ticked it off, for every person using their own account. Ourglass only has to read that and show it well.

What Todoist can't know:

- **Actions made through Ourglass's phone app** use one Todoist token, so Todoist credits that token's owner. The
  phone app already writes "Added by Priya with Ourglass" in an added item's description; ticks are new (below).
- **Kids have no Todoist account.** An item is about a kid when the kid's name is in its title ("Maya laundry").

## What the family sees

1. **A face for each person.** Picked on a phone (Family → The people → tap the circle), cropped around the face
   on the Pi. Without one, the person's initial in their colour.
2. **Home's lists:** a small face at the end of each row, for whose it is: the Todoist assignee, else a
   "Name:" at the start of the title, else the kid named in it. Unassigned items stay as they are. The list's head
   adds "✓ 3" for what was ticked off today.
3. **"Priya added Avocado"** on the TV with her face, whenever anything is added, wherever it was added (Todoist,
   Muse, the phone app).
4. **A list opened full screen** (OK on it) with people in it gets a column per person plus "Anyone". Each item
   says who added it and when. Items ticked off today stay, faded, with who did it. At the bottom: "7 done
   together this week": one number for the household, never a score per person.
5. **A Family screen**, the fifth in the rotation: a lane per person (face, name), with that person's events today
   and their list items, and "Everyone" along the bottom (shared events, dinner, what nobody has taken).
   - Events go to a lane by their calendar's person (`you`, `partner`, `kids`), or, on a shared calendar, by a name
     at the start of the title or a kid named in it ("Maya's 9-month checkup").
   - The kids' lane holds only their events: a chore about a kid is a grown-up's job, so it goes to whoever has it
     (or did it), and one nobody has taken counts under Everyone.
   - No timeline: decided against (December 2026) as too much for the wall.
6. **Photo glass:** headings and labels take a soft accent colour from the photo on screen (a sunset makes them
   warm, the sea cool). The panes already show the blurred photo; this adds the accent.

## How it works

### Who (server, `server/src/todoist.ts` and `shared/people.ts`)

- Tasks are read with `added_by_uid`, `responsible_uid`, `added_at` and `description`.
- Each shown project's collaborators (`/projects/<id>/collaborators`) map Todoist users to people **by first
  name**: collaborator "Priya Shah" is the person whose name is "Priya". No new setting.
- Added by: "Added by X with Ourglass" in the description first (the phone app), else `added_by_uid`.
- For whom: the assignee first, else "Name:" at the start of the title, else a kid named in the title.
- Done: `/tasks/completed/by_completion_date` from the start of the week gives today's done items and the week's
  count. Who did it: Ourglass's own tick log first, else `completed_by_uid`.
- **The tick log** (`data/phone/ticks.json`): when a phone ticks an item off, the Pi notes which person did it.
  At most 500 entries, 14 days. Nothing else is stored; Todoist stays the one list.
- **New items** are spotted by comparing each refresh with the last one; an item added in the last 15 minutes,
  not by the phone app (which already says so), sends a toast to the TV.

### Faces (`server/src/faces.ts`)

- `POST /api/phone/faces/<person>` (grown-ups) takes a photo, crops a 320 px square around the face (sharp's
  attention strategy), strips metadata, and stores `data/faces/<person>.jpg`. `DELETE` removes it.
- `/faces/<person>.jpg` is served to the display; `/api/config` gives each person's face URL with a version, so
  a new face shows at once (a `config` event on the display stream).

### Family screen (`shared/family.ts`, `web/src/glass.ts`)

- `ViewName` gains `family`, after `today`. The default rotation becomes
  `today:3, family:1, week:1, month:1, ambient:1`. A `VIEW_ROTATION` set in `.env` is kept as it is: add
  `family:1` to it to see the new screen.
- Lanes: the grown-ups with a name, plus the kids. A lane with nothing today says so, quietly.

### Photo glass (`web/src/fader.ts`)

- When a photo comes on, the display averages its small blurred copy (16×16 pixels on a canvas, once per photo)
  and turns the hue into a light pastel accent (`--accent`), or keeps the neutral one for grey photos.

## Cost on the Pi

- Todoist: one more GET per shown project (collaborators) and one for completed items, every 2 minutes.
- Faces: three 320 px JPEGs. Photo glass: one 16×16 canvas read per photo change.
- The Family screen is static like the others: nothing animates after it appears.

## Phases

All in one release (0.5.0), behind no switch: without Todoist or faces the screens look as before, plus the
Family screen.

1. Who: Todoist fields, collaborators, completed items, tick log, new-item toasts. Tests.
2. Faces: store, routes, phone UI, display.
3. Home lists, the full-screen list card, the Family screen, photo glass. Demo data and screenshots.

## Tests

- `shared/people.ts`: name matching, "Name:" prefixes, kids named in titles, possessives ("Maya's").
- `server/src/todoist.ts`: who added, for whom, done today, week count, tick log first, missing fields.
- The tick log: limits, expiry, a corrupt file.
- New-item detection: first refresh, old items, phone-app items, a refresh after an outage.
- `shared/family.ts`: lanes from events and items, the Everyone strip, empty lanes.
- Faces: refuses non-images and non-grown-ups; the config carries the URL.

## Risks

- **Name matching** can mis-assign ("Mayank"): matching is on whole words, and possessives only.
- **Todoist's completed-items API** is a separate endpoint that could fail on its own: the lists still show, with
  no done items, and the error is logged.
- **The free plan's limits:** completed items go back further than we need (a week).
