# Digital playbook (P06-M03): model, timing and API

_Written 2026-12-12. The model and API behind the play editor (`docs/design/playbook.md`); the research and design concepts are in [`design/playbook-concepts.md`](design/playbook-concepts.md)._

A play is a coach's **intended** movement. Nothing in it comes from telemetry. Its speeds and waits are planned values typed or dragged by the coach, and the app labels them "planned, not a measurement". Comparing a plan with what was recorded is P06-M04.

Code: `packages/playbook` (`@kinetics/playbook`: document, checks, templates, timing), `apps/server/src/playbook.ts` (API), `apps/server/migrations/006_playbook.sql` (tables), `apps/web/src/lib/playbook-edit.ts` (editing operations used by all three concepts).

## 1. Play document (`kinetics.play/1`)

| Field | Meaning |
|---|---|
| `schema` | `"kinetics.play/1"` |
| `name` | 1–60 characters |
| `notes` | Coaching notes for the staff, ≤ 1000 characters |
| `formation` | Name of the template the play started from (reference only), or `null` |
| `hash` | `left`, `middle` or `right`: where the ball is when the play is drawn on the field |
| `players[]` | `id`, `side` (`offense`/`defense`), `label` (1–3 characters: QB, X, LT, M…), `x`, `y` |
| `actions[]` | `id`, `playerId`, `kind` (`route`, `block`, `motion`), `points[]`, `speedMps`, `delayS` |
| `notesOnField[]` | `id`, `x`, `y`, `text` (≤ 80 characters) |

**Play frame** (metres, SI): origin at the ball on the line of scrimmage; +x downfield (the direction the offense attacks; offense at x < 0, defense at x > 0); +y the offense's right. A play is therefore independent of where the ball is spotted. On the field it is placed with the line of scrimmage on the offense's own 40-yard line in the field previews and the ball on the chosen hash (high-school hashes, 53 ft 4 in from each sideline; `HASH_Y_M`). Yards appear only at the display edge.

**Limits** (`PLAY_LIMITS`, enforced by `validatePlay` in the app and the API): 11 players per side; 60 actions; 40 points per action; 20 notes on the field; points from 25 yd behind the line to 60 yd beyond it and at most a field width either side of the ball; planned speed 0.5–12 m/s; wait 0–10 s. Player, action and field-note ids must each be unique (a repeated note id is refused, naming both notes; plays saved before this check get later duplicates renamed on read, keeping their text and position). The API stores documents rounded to the centimetre and checks coordinates as stored: a value is inside the play area when its centimetre-rounded value is within the limits taken outward to the next centimetre (48.768 m → 48.77 m), so a document returned by the API is always accepted again unchanged. The API returns every problem in one list.

**Defaults** (`DEFAULT_SPEED_MPS`): route 6 m/s, block 2 m/s, motion 3 m/s. They are starting values so the animation moves, not typical or recommended speeds; the coach changes them per action.

**Templates** (`FORMATIONS`, `ROUTES`): five offensive formations (2×2 and trips from the gun, I-form, singleback, empty) and three defensive fronts (4-3, 4-2-5, 3-4) as starting points, and fifteen movement shapes (go, hitch, slant, out, in, curl, post, corner, flat, wheel, block, pass set, drop, rush, motion across). Route numbering differs between teams, so routes are named, not numbered. Every shape is drawn from the player's position toward their own side of the ball; a route redrawn after a motion or a move keeps its shape.

## 2. Timing of the animation

`playTiming(doc)` gives every action a start and end in seconds from the snap (t = 0):

- A player's **motions** run one after another and the last one ends exactly at the snap. Each motion's wait comes before it. So the first motion starts at −(sum of motion times and waits).
- **Routes and blocks** start at the snap and run one after another, each after its wait.
- An action moves along its path at its planned constant speed: duration = path length ÷ `speedMps`. Each action starts where the player is when it begins (their alignment or the end of their previous action).
- Between actions, and after the last one, a player stands where they are.

`positionsAt(doc, timing, t)` gives every player's position at time t. Playback runs at ½×, 1× or 2× of these planned times, and the slider, the moment buttons (Snap, +1 s, …) and keyboard steps go to any time.

This is a drawing of the plan, not a prediction: there is no acceleration, reaction, contact or ball model, and no claim that an athlete can or should run at a given speed.

## 3. API (P06-M03)

Reads are open like the rest of the API; changes need the development token until P07 (D-012). The web app changes plays through Next server actions, which hold the token on the server.

| Method and path | Body | Result |
|---|---|---|
| `GET /v1/playbook` | — | Collections with play counts, newest change first |
| `POST /v1/playbook/collections` | `{ name, description? }` | 201, the collection |
| `GET /v1/playbook/collections/:id` | — | The collection and its plays, in order |
| `PUT /v1/playbook/collections/:id` | `{ name, description? }` | The collection |
| `DELETE /v1/playbook/collections/:id` | — | 204; its plays are deleted with it |
| `PUT /v1/playbook/collections/:id/order` | `{ playIds }` (every play, new order) | The collection's plays |
| `POST /v1/playbook/collections/:id/plays` | `{ document }` | 201, the stored play (version 1) |
| `GET /v1/playbook/plays?q=&after=&limit=` | — | Every play without its drawing (id, collection, name, players, version), collections most recently changed first, then the play order; 200 a page (at most 500), `next` is the cursor; `q` searches play and collection names. Plays run and the Simulation Lab choose plays from it (audit #81). |
| `GET /v1/playbook/plays/:id` | — | The stored play |
| `PUT /v1/playbook/plays/:id` | `{ document, version }` | The stored play, version + 1; **409** `version_conflict` with `current` when `version` is not the stored one |
| `POST /v1/playbook/plays/:id/move` | `{ collectionId }` | The play, last in the other collection |
| `DELETE /v1/playbook/plays/:id?collectionId=&version=` | the collection and version the coach confirmed (required) | 204; **409** `play_changed` with `changed` (`collection`, `version`) and `current` when the play was moved or edited since, and the play is kept |

An invalid document is refused with 400 `invalid_play` and `problems` (sentences from `validatePlay`). Limits: 200 collections, 300 plays per collection, names ≤ 60 characters, descriptions ≤ 300. Since P08-R01 (audit #59) both limits hold on every write path and under concurrent requests: creating a collection is serialized per organization (409 `too_many_collections`), and creating a play or moving one into a collection is checked under that collection's lock (409 `collection_full`, with a `message` saying what to do); a refused move changes neither collection. Moving a play into the collection it is already in changes nothing.

**Two editors at once:** every save names the version it replaces. A stale save is refused (409) and the app offers "Load the saved version" or "Save mine as a copy"; nothing is overwritten silently.

## 4. Privacy and limits

- A play holds positions, labels and notes, not athletes. Labels are positions (QB, X), never names; nothing links a play to a roster yet (P07-M02).
- Plays are kept until deleted; there is no history of versions beyond the current one.
- Not done in P06-M03: video, sharing with athletes, printing more than one card per page, play recognition, the comparison with recorded movement (P06-M04), and other sports' fields (the model's frame does not depend on football, the templates do).
