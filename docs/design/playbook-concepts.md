# P06-M03 — Digital playbook: research and three functional concepts

_Written 2026-12-12. Status: **direction chosen by the owner** on 2026-12-12: "Go with your recommendation: whiteboard editor, card table, timeline lanes" (D-039). The production editor built from it is specified in [`playbook.md`](playbook.md); the three previews described here were removed once it replaced them. This page is the record of the research and the concepts._

The milestone asks for: create formations, position athletes, draw movement routes, annotate plays, animate intended movement, save play collections. A playbook is a new production screen, so the design approval process applies (CLAUDE.md): research, three substantially different functional concepts, previews, strengths and weaknesses, the owner's choice, then the production build.

All three concepts are **working previews on the real model and API**: the same play document (`kinetics.play/1`), the same editing operations (`apps/web/src/lib/playbook-edit.ts`), the same timing and animation (`@kinetics/playbook`), saved through `/v1/playbook` with version checks. A play drawn in one concept opens in the other two. Only how the coach works differs. Model, timing and API: [`../playbook.md`](../playbook.md).

- Open **Playbook** from the home page (`/playbook`): collections, plays with thumbnails, and links to open each play in **A Whiteboard**, **B Play card** or **C Timeline** (`/playbook/plays/<id>/whiteboard | card | timeline`).
- Every concept has the same header: play name, **CONCEPT X · NAME · PREVIEW**, links between the concepts, the theme switch (light, dark, outdoor), undo, redo, save state and Save (Ctrl/⌘ S; Ctrl/⌘ Z, Y). Closing or reloading the page with unsaved changes asks first. A save over a newer version is refused, and the coach can load the saved version or save theirs as a copy.
- Every concept shows planned speeds as "planned, not a measurement", in mph with m/s stored. Status is never colour alone (offense ○, defense △; routes end in an arrow, blocks in a T, motions are wavy). Every control has an explanation on hover, focus and long press (D-034).
- The example plays in the screenshots are **examples** drawn for this review, not a recommended scheme.

Screenshots: the Docker stack (`docker compose up`), three example plays seeded through the API, Playwright Chromium at deviceScaleFactor 2 (iPad and iPhone are emulated sizes, not real devices). "Light" is the name of the default dark-green theme.

## 1. Research (sources checked 2026-12-12)

What coaches already use, from vendor pages and app listings (features as advertised; not tested by us):

| Product | What it does that matters here | Source |
|---|---|---|
| Hudl (FastDraw / Play Tools) | Draw and animate plays in the browser with keyboard shortcuts to place players and start drawing; attach video clips; folders and tags; an iPad app for the sideline. Play Tools keeps a template of each card so nothing is drawn twice. | hudl.com/blog/how-fastdraw-elevates-your-playbook, hudl.com/sports/football/playtools |
| FirstDown PlayBook | Play cards; formations, routes and concepts saved as templates ("stencils"). | firstdown.playbooktech.com |
| Football Play Card | 75+ built-in actions (routes, blocks, motions, coverages); animation. | footballplaycard.com/football-play-designer |
| Tackle Football Playmaker X (iOS) | One-tap animation; adjustable animation speed "for route timing". | apps.apple.com/us/app/id1466963180 |
| Football Playbook+ (iOS) | Preset formations (singleback, shotgun, I, wishbone, goal line); routes, blocks and motions drawn on a full field. | apps.apple.com/us/app/id6753875808 |
| Pro Quick Draw | Long-standing play-card and playbook drawing tool for football staffs. | proquickdraw.com/product/playbook |
| chalktalk (open source) | A Python football play designer in the browser; plays stored as JSON. The only open-source web play designer the search found; its licence was not stated on the listing. | pypi.org/project/chalktalk |

Accessibility: WCAG 2.2 SC 2.5.7 *Dragging movements* requires a single-pointer alternative to every drag (w3.org/WAI/WCAG22/Understanding/dragging-movements); SC 2.5.8 sets a minimum target size (the project's own rule is 44 px on touch).

**Lessons taken:**
1. **Templates first.** Every tool starts plays from formations and named routes; coaches rarely draw eleven players by hand. → Five offensive formations, three defensive fronts and fifteen named movements in all concepts.
2. **Name routes, don't number them.** Route-tree numbers differ between teams and levels (one staff's "7" is another's "corner"). → Routes are named; numbering can be a team setting later.
3. **Animation is about timing.** The tools that animate let the coach set speed and timing. → Planned speed and wait per movement; motion ends at the snap; ½×, 1×, 2× playback; moments (snap, +1 s…).
4. **Three working surfaces exist:** the drawing (whiteboard), the printed card with a table of assignments (wristbands, call sheets), and the install meeting where timing is talked through. → The three concepts below are those three surfaces, each a complete editor.
5. **Drag is not enough.** Everything dragged can also be done by taps (tap a player, tap the spot) and by keyboard.
6. **Plays are the school's data.** → Stored in the school's own database; JSON documents with a schema name, so they can be exported (P09-M03) without a proprietary format.

What we did **not** take: video attached to plays (needs storage and sharing decisions: P07/P09), coverage and zone drawing (defensive assignments are movements here), and play-calling or recommendation features.

## 2. Concept A — Whiteboard

**Question it answers first:** "Let me draw it." The field is the editor, like a coach at a whiteboard: everything happens on the drawing.

- The play is drawn on the approved field (turf ink), the ball on a chosen hash, 12 yards behind the line to 40 beyond.
- Tools: **Move**, **Route**, **Block**, **Motion**, **Note**, **Erase**; **+ Offense**, **+ Defense**, **Flip** (mirror), **Ball on** left/middle/right hash.
- Draw a movement by tapping points from the player; tap the last point again, press Done or Enter to finish; Esc cancels. Move a player by dragging, by tapping the player then the spot, or with the arrow keys (½ yd; Shift 5 yd). Players' movements move with them.
- An inspector beside the field edits the chosen player's label and each movement's planned speed and wait; the chosen note's text.
- Play and scrub the animation under the field.

| Desktop 1366 px, default theme: X chosen, the inspector shows the slant | iPad 1194 px, dark: Z chosen, X in motion |
|---|---|
| ![A whiteboard](../screenshots/p06-m03-whiteboard.webp) | ![A on iPad, dark](../screenshots/p06-m03-whiteboard-ipad-dark.webp) |

**Strengths:** fastest for a coach who thinks in pictures; any route shape, not only templates; notes where they belong on the field; closest to what coaches already do on a whiteboard or in Hudl.
**Weaknesses:** precise depths and splits are harder to read off the drawing; on a phone the linemen's targets overlap (a tap reaches the nearest player, 22 px); timing is hidden in the inspector; a screen-reader user edits through the inspector and keys rather than the drawing.

## 3. Concept B — Play card

**Question it answers first:** "What is every player's job?" A printable card with a table: the drawing follows from the table.

- Choose a formation and a defense and **Apply**; **Flip**; ball on a hash.
- The card shows the play upright (offense at the bottom, attacking up), with yard lines every 5 yards and the hashes.
- One row per player, offense and defense: label, **depth** (yards off the line), **split** (yards left or right of the ball), **motion** (choose one), **assignment** (choose a named route or block), planned **speed** and **wait**. Choosing changes the drawing at once.
- **Print card** prints the card and the table on one page.

| Desktop 1366 px, default theme: Doubles slant-flat | iPhone 13 emulation, outdoor theme |
|---|---|
| ![B play card](../screenshots/p06-m03-card.webp) | ![B on a phone, outdoor](../screenshots/p06-m03-card-phone-outdoor.webp) |

**Strengths:** exact and fast for installing standard plays; every value is readable text, so it is the most accessible concept and the easiest to check; prints a usable card; works the same on a phone.
**Weaknesses:** only named routes and straight motions (hand-drawn shapes need another concept); no notes on the field; a long table for 22 players; less visual and less inviting for a coach who thinks in drawings.

## 4. Concept C — Timeline

**Question it answers first:** "Who moves when?" The drawing above, a lane per player below on a shared clock from motion to the end of the play.

- A quiet field shows the play; choosing a lane dims everyone else on the field.
- Each movement is a bar on its player's lane: where it starts is when it starts, its length is how long it takes at the planned speed, a dotted lead-in shows the wait. Drag a bar sideways, or press ← → (0.1 s; Shift 0.5 s), to change when it starts; Delete removes it.
- **Moments**: Alignment, Snap, +1 s, +2 s… jump the drawing to that time; play at ½×, 1×, 2×.
- The detail beside the field sets the chosen player's assignment and motion, draws a route, block or motion by taps, and edits speed and wait. By default only moving players have lanes; one button shows the rest.

| Desktop 1366 px, default theme: Trips motion corner at +1 s | iPhone 13 emulation, default theme |
|---|---|
| ![C timeline](../screenshots/p06-m03-timeline.webp) | ![C on a phone](../screenshots/p06-m03-timeline-phone.webp) |

**Strengths:** makes timing visible (motion before the snap, a wheel after a pass set, who is open at +2 s); the clearest preparation for P06-M04 (plan against recorded movement on the same clock); good for teaching in a meeting.
**Weaknesses:** two places to look; the lanes need width (cramped on a phone); timing precision suggests a precision the plan does not have (the speeds are planned, not measured); more concepts to learn than A or B.

## 5. The collection screen (shared)

Collections (create, rename, delete), plays with a thumbnail (create from a formation and a defense, reorder with ↑ ↓, move to another collection, delete with confirmation), and links to open a play in A, B or C. This screen is the same whichever direction is chosen.

![Collection](../screenshots/p06-m03-collection.webp)

## 6. Comparison

| | A Whiteboard | B Play card | C Timeline |
|---|---|---|---|
| Create formations | Templates + add/drag players | Templates + depth/split per row | Templates (from the collection) + drag |
| Draw routes | Any shape by taps | Named routes only | Named routes + any shape by taps |
| Annotate | Notes on the field + coaching notes | Coaching notes | None in the preview (notes made in A or B are kept and drawn) |
| Animate | Play, scrub, rates | Play, scrub, rates | Play, scrub, rates, moments, lanes |
| Best on | iPad, desktop | Every size, print | Desktop, iPad landscape |
| Keyboard and screen reader | Players are buttons; arrow keys; inspector | Everything is a table row | Lanes and bars are buttons; arrow keys |

**Recommendation:** **A as the main editor, with B's table and print card as a second view of the same play, and C's lanes as the playback panel under the field.** Drawing is how coaches start a play (lesson 4), the table is the accessible, exact and printable form of the same facts, and the lanes are the best way to see timing before P06-M04. The owner may also choose one concept as it is, or another combination.

## 7. Verification of the previews

- Unit: `@kinetics/playbook` 18 tests (document checks, mirror, templates, timing); web editing operations 7 tests; server playbook API 6 tests (conflicts, order, move, limits).
- End to end (`e2e/tests/playbook.spec.ts`, 4 tests): collections and plays; A draws a route by taps, drags and key-moves a player, adds a note, animates, saves and reloads; B sets assignments, alignment and motion from the table; C shifts a movement in time by keys, uses moments, and a stale save is refused with the two choices.
- Accessibility (`e2e/tests/a11y.spec.ts`): the collection list, the collection and A, B, C at five form factors × three themes: axe (WCAG 2.2 AA and best practice), 44 px targets on touch, no sideways scroll, reduced motion.
