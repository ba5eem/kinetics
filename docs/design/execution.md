# Plays run: planned versus executed (P06-M04)

_Written 2026-12-12. Additions within the approved Direction D design (D-013/D-014), like the replay (P06-M01) and spatial (P06-M02) screens; approved by the owner with P06-M04, 2026-12-12 ("Approved. Continue"; D-040). Methods: [`../execution.md`](../execution.md)._

## Screenshots

From the Docker stack (`docker compose up`): a Simulation Lab run of an **example** play (one synthetic athlete per drawn player), Playwright Chromium at deviceScaleFactor 2 (iPad and iPhone are emulated sizes, not real devices). All data is **synthetic**.

| | |
|---|---|
| ![Plays run](../screenshots/p06-m04-plays.webp) | ![Rep, desktop](../screenshots/p06-m04-rep.webp) |
| Plays run: play, window, 7 suggested snaps (the second, with 3 starters and the largest distance from the drawing, is a huddle breaking), 2 reps compared | A rep at +2 s, desktop 1366 px: drawing (dashed) and stored positions (solid, accuracy band) |
| ![Rep on iPad, dark](../screenshots/p06-m04-rep-ipad-dark.webp) | ![Rep on a phone, outdoor](../screenshots/p06-m04-rep-phone-outdoor.webp) |
| iPad 1194 px, dark theme, at +2 s | iPhone 13 emulation, outdoor theme: the list stacks per player |
| ![Watch-class devices](../screenshots/p06-m04-rep-watch.webp) | ![Lab](../screenshots/p06-m04-lab.webp) |
| Watch-class devices at 1 Hz (reported accuracy about 8 m): every player listed as not compared, with the reason (the suggested device list is unreliable at this accuracy) | Simulation Lab: the "Play from the playbook" scenario |

## 1. Requirements and where they are

| P06-M04 requirement | Where |
|---|---|
| Research spatial and temporal alignment methods | [`../execution.md`](../execution.md) §1–3 (sources and dates); the methods are named on screen in "What this comparison can and cannot tell you" |
| Compare intended movement with recorded trajectories | **Rep screen:** field (drawing over stored positions, time slider, moments Start / Snap / +1 s / +2 s, Play), and per player: lined up, started, distance to the drawn path, each drawn point (closest, direction, when, or ✕ not reached) |
| …where accuracy permits | Every distance carries its possible error (±); "within the possible error" is written out; players whose typical accuracy is worse than 5 m are listed as not compared, with the reason; the accuracy band is drawn on the field |
| Do not fabricate ball possession, untracked opponents or unrecorded events | No ball, possession or outcome anywhere; drawn players without a device are listed "Not tracked" and drawn alone; nothing is interpolated; the snap and alignment are suggestions the coach confirms and can change |

## 2. Layout

- **Plays run** (`/sessions/<id>/plays`; from the replay with its moment or range, from the live session, and from a lab run of a play): Play (from the playbook), When (a drill, the whole session, or the replay's moment or range), **Find snaps** / **Use as the snap**; the suggested snaps (time, how many started together of the athletes with data then, and how many of them have a position to match (audit #78), how many drawn players matched and how far from the drawing on average, ball spot and direction, Compare); the reps already compared (play and version, snap, ball, link).
- **Rep** (`/sessions/<id>/plays/<rep>`): a summary line (play and version, snap, ball and how it was set, how many players have a device); a warning when none of the routes or blocks drawn to start at the snap started within a second of it (probably not this play's snap; later movements do not count, audit #79); the field with playback and moments; the list "Drawn and recorded, player by player" (a grid on wide screens, stacked on phones, column names read to screen readers on every row); "Alignment: snap, ball and athletes" (snap ±0.1 s / ±1 s, ball Fitted or By hand with yard moves and Flip, a device per drawn player, Apply and compare, Discard, Delete rep with a second press); "What this comparison can and cannot tell you"; links to Plays run, Replay and the play.

## 3. Rules kept

- Words, not colour: ○ offense, △ defense; dashed = drawn, solid = recorded; "✕ not reached"; statuses written out. SYNTHETIC DATA in the header and "Synthetic" in every athlete's name when the session is synthetic.
- Offsets in the offense's terms (downfield/upfield, left/right), yards on screen, SI stored.
- Every control explains itself (D-034); touch targets 44 px; wide content scrolls inside a focusable region, never the page.
- Descriptions of one rep, not grades; nothing medical.

## 4. Limitations

- Not tried with real recordings, or on a real iPad or phone (sizes are emulations).
- Linemen's markers and labels crowd each other on the field; the suggestion can swap neighbouring linemen (see the measured rates in [`../execution.md`](../execution.md) §6), so the coach should check the device list.
- One rep at a time: no averages across reps, no export of comparisons yet.
