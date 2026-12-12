# Play editor (P06-M03)

_Written 2026-12-12. Direction chosen by the owner on 2026-12-12: "Go with your recommendation: whiteboard editor, card table, timeline lanes" (D-039). Status: **approved** by the owner with P06-M03, 2026-12-12 ("approve, continue"). Research and the three concepts it came from: [`playbook-concepts.md`](playbook-concepts.md). Model, timing and API: [`../playbook.md`](../playbook.md)._

The playbook keeps plays in collections. A play is the movement a coach intends: formation, routes, blocks, motions, notes, and planned speeds for the animation. It names positions, not athletes.

## Screenshots

From the Docker stack (`docker compose up`) with three **example** plays seeded through the API; Playwright Chromium at deviceScaleFactor 2 (iPad and iPhone are emulated sizes, not real devices). "Light" is the name of the default dark-green theme.

| | |
|---|---|
| ![Field view](../screenshots/p06-m03-editor-field.webp) | ![Card view](../screenshots/p06-m03-editor-card.webp) |
| Field view, desktop 1366 px: Z chosen (inspector on the right), the drawing at +1 s, the timing lanes under the field | Card view: the play card and the assignment tables |
| ![Field on iPad, dark](../screenshots/p06-m03-editor-field-ipad-dark.webp) | ![Lanes on a phone, outdoor](../screenshots/p06-m03-editor-lanes-phone-outdoor.webp) |
| iPad 1194 px, dark theme: X chosen | iPhone 13 emulation, outdoor theme: the timing lanes |
| ![Print](../screenshots/p06-m03-editor-print.webp) | ![Collection](../screenshots/p06-m03-editor-collection.webp) |
| The Card view with print styles (Chromium's print media emulation, not paper) | A collection: plays with thumbnails, Open and Card |

## 1. Requirements and where they are

| P06-M03 requirement | Where | Mouse / touch | Keyboard / screen reader |
|---|---|---|---|
| Create formations | New play from a formation and a defensive front (collection page); **Card → Offense formation / Defense front → Apply**; **+ Offense / + Defense**, **Flip**, ball on a hash | Selects, buttons | Same controls |
| Position athletes | **Field → Move**: drag, or choose then tap the spot; **Card**: depth and split per player | Drag or tap | Arrow keys on a focused player (½ yd, Shift 5 yd); typed depth and split |
| Draw movement routes | **Field → Route / Block / Motion**: tap points, finish by tapping the last point again, Done or Enter; **Assignment** and **Motion** lists in the inspector and the card table | Taps | Enter on a player starts and finishes a path; the lists need no drawing |
| Annotate plays | **Field → Note** on the field; **Coaching notes** (printed on the card) | Tap, type | Text fields |
| Animate intended movement | **Play**, slider, ½× 1× 2×, **moments** (First motion, Snap, +1 s, +2 s, +3 s, End) and the **timing lanes**: one bar per movement from start to end at its planned speed; drag a bar to change when it starts | Buttons, drag | Bars are buttons: ← → move them 0.1 s (Shift 0.5 s), Delete removes |
| Save play collections | Collections: create, rename, delete; plays: add, reorder ↑ ↓, move to another collection, delete with confirmation; **Save** (Ctrl/⌘ S) with a version check | Buttons | Same controls |

## 2. Layout

- **Header:** Kinetics · Playbook (back to the collection) · play name · **View: Field | Card** · Undo, Redo, save state, Save · theme. The view is kept in the URL (`?view=card`); switching views keeps unsaved changes, the selection and the undo history.
- **Field view:** tools (Move, Route, Block, Motion, Note, Erase), + Offense, + Defense, Flip, ball on a hash; a help line for the tool (two lines tall, so the field never moves); the field (turf, 12 yd behind the line to 40 beyond) with the inspector on the right (label, alignment, assignment, motion, each movement's planned speed and wait, delete, remove player; or a note's text) and the coaching notes; under the field the **timing panel**: playback, moments, and a lane for each moving player (and the chosen one; a button shows the others).
- **Card view:** formation and defense with Apply, Flip, ball on a hash, **Print card**; the card (offense at the bottom attacking up, yard lines every 5 yd, hashes) with the coaching notes and a small playback; a table per side: label, off the line, from the ball (left/right), motion, assignment, planned speed, wait.
- **Unsaved work:** closing or reloading the page asks first. A save over a newer version is refused with **Load the saved version** or **Save mine as a copy**.

## 3. Rules kept

- Planned speeds and times are labelled as the coach's plan, never as measurements or predictions. Values are in mph and yards on screen, SI stored.
- Status and identity are never colour alone: offense ○, defense △; a route ends in an arrow, a block in a bar, a motion is wavy, motion bars are dashed.
- Every control explains itself on hover, focus and long press (D-034). Touch targets are 44 px; on a phone, linemen a yard apart are reached by the nearest-player rule (a tap within 22 px reaches the nearest player).
- Every drag has a tap or keyboard alternative (WCAG 2.2 SC 2.5.7).
- Reduced motion: playback still runs on request (it is the content), nothing else animates.

## 4. Limitations

- Not tested on a real iPad, phone or printer; print was checked with Chromium's print media emulation only (black on white, card and notes only).
- At 1366 px the offense table is wider than its panel: the Wait column scrolls inside the table (the page itself does not scroll sideways).
- Linemen's markers and labels crowd each other on the card and the thumbnails (players 1.2–1.4 m apart).
- Routes from the lists are fixed shapes; other shapes are drawn by hand on the field. No coverage or zone shapes, no video, no sharing with athletes, no version history, no other sports' templates.
- The animation has no acceleration, reaction, contact or ball; it is a drawing of the plan.
