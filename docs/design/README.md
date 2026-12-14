# Cyclebyte design guide — Direction D

**Status:** The owner approved the Direction D screen set on 2026-12-11 (DECISIONS.md D-014). The refined live-session screen (P02-M03, D-023, approved 2026-12-11) is specified in [`live-session.md`](live-session.md); where it differs from D1 below, `live-session.md` wins. These rules apply to every coaching-app, website and iOS screen from now on. A change to them needs owner approval, as CLAUDE.md requires for major visual changes.

**What the images are.** They are static mockups with synthetic data. Nothing in them is working software. They were captured by rendering the mockup HTML locally in headless Chromium, not in the canvas viewer. Web fonts may not have loaded for the capture, so some type is a system fallback. The source mockups are in [`source/`](source/), and the canvas is at https://claude.ai/artifact/XzvvreNXrGDkKChgZTbZDf (page d), which is private to the owner.

---

## 1. Who we design for

- **The coach on an iPad, outdoors, first.** Most coaches will run sessions on an iPad held in landscape. Design D1 Live at 1194 × 834 (iPad Air/Pro 11") first, then check it at 1366 and at 1024 widths.
- **Any laptop or Chromebook, second.** Many schools have no iPads. The coaching app is a responsive web app, so every screen must work in Chrome on a Chromebook (1366 × 768) with keyboard and trackpad. No feature may depend on an iPad.
- **The athlete's iPhone, third.** These are the D6 and D7 screens: one hand, a short glance, at least 44 pt targets.
- **The public website and report printouts.** These are D2 and D5. Reports must print legibly in black and white.

## 2. The screens

| ID | Screen | Light | Dark | Outdoor |
|---|---|---|---|---|
| D1 | Live session (iPad landscape) | [img](screens/D-Live.png) | [img](screens/D-Live-dark.png) | [img](screens/D-Live-hc.png) |
| D2 | Public landing | [img](screens/D-Landing.png) | [img](screens/D-Landing-dark.png) | [img](screens/D-Landing-hc.png) |
| D3 | Coach sign-in | [img](screens/D-Login.png) | [img](screens/D-Login-dark.png) | [img](screens/D-Login-hc.png) |
| D4 | Session setup | [img](screens/D-Setup.png) | [img](screens/D-Setup-dark.png) | [img](screens/D-Setup-hc.png) |
| D5 | Session report and replay | [img](screens/D-Report.png) | [img](screens/D-Report-dark.png) | [img](screens/D-Report-hc.png) |
| D6 | iPhone: join session | [img](screens/D-Join.png) | [img](screens/D-Join-dark.png) | [img](screens/D-Join-hc.png) |
| D7 | iPhone: recording | [img](screens/D-Recording.png) | [img](screens/D-Recording-dark.png) | [img](screens/D-Recording-hc.png) |

### D1 Live session: the field is the product

![D1 Live, light](screens/D-Live.png)

| Dark | Outdoor (high contrast) |
|---|---|
| ![D1 dark](screens/D-Live-dark.png) | ![D1 outdoor](screens/D-Live-hc.png) |

### D5 Report and replay

The replay uses the same field as Live. The P06-M01 replay (timeline, range, drills, marks, synchronized charts) is specified in [`replay.md`](replay.md) (approved 2026-12-12). The P06-M02 spatial view (heatmap, regions, spacing over time, routes) is specified in [`spatial.md`](spatial.md) (approved 2026-12-12). The P06-M03 play editor (Field view with timing lanes, Card view; direction chosen by the owner 2026-12-12) is specified in [`playbook.md`](playbook.md); the research and the three concepts it came from are in [`playbook-concepts.md`](playbook-concepts.md).

![D5 report](screens/D-Report.png)

### D4 Setup · D3 Sign-in · D2 Landing

![D4 setup](screens/D-Setup.png)

| D3 sign-in | D2 landing |
|---|---|
| ![D3](screens/D-Login.png) | ![D2](screens/D-Landing.png) |

### D6 and D7: athlete iPhone

| Join | Join (outdoor) | Recording | Recording (dark) |
|---|---|---|---|
| ![](screens/D-Join.png) | ![](screens/D-Join-hc.png) | ![](screens/D-Recording.png) | ![](screens/D-Recording-dark.png) |

P08-M02 designed the whole athlete-app workflow from these two screens. The **approved design** is the refined direction (A · Guided steps as the base, with B's pass card and C's full-screen recording state): working preview **`/athlete-app/refined`** (`/athlete-app` opens it), specified in [`athlete-app-concepts.md` §7](athlete-app-concepts.md#7-refined-direction-owners-choice-and-approval-2026-12-13--the-current-design), approved by the owner with P08-M02 on 2026-12-13 ([D-046](../../DECISIONS.md#d-046--p08-m02-iphone-athlete-app-design-guided-steps-with-a-pass-card-and-a-full-screen-recording-state)). The research and the three initial concepts (Guided steps, Session pass, Glance) in the same document are the historical comparison it came from.

---

## 3. Layout rules

1. **The field is the main surface on every live and replay screen.** On iPad landscape it takes about 70% of the width and the full available height. Side rails and strips must never shrink the field below 60% of the viewport width at 1024 px and above.
2. **Live layout:** header bar → field (with the selected-athlete rail on the right) → horizontal athlete strip along the bottom.
   - The strip scrolls sideways. It does not wrap.
   - The rail carries one athlete in detail plus "Biggest changes".
3. **Field controls sit off the playing surface.** The mini-map and the view buttons (Drill zoom / Full field / Trails) go in the sideline or team-area band below the field, never over the hash marks.
4. **One primary action per screen**, filled dark or green, such as Start session, Mark event or Allow location & join. Other actions use outline pills.
5. **The pattern borrowed from prediction-market apps:** a card list, a big number, its change from the athlete's own history, time-range tabs and a "biggest changes" list. We borrow only that pattern. See the guardrails in §8.
6. **Density:** 16 px gutters on iPad, 20–24 px on desktop. Cards use 14–16 px radius, pills use full radius. Do not nest cards.

## 4. The field: drawing specification

The field is SVG in a field-fixed frame: x runs 0–120 yd along the field, including the end zones, and y runs 0–53⅓ yd across it. The mockups use 10 SVG units per yard. Telemetry stays in metres internally (D-006); only the renderer converts to yards.

**Markings to draw (US high school, NFHS):**

| Element | Spec |
|---|---|
| Turf | Mowing stripes every 5 yd, alternating `#2E6B3C` / `#34763F`. The surround is `#16331F`. |
| Yard lines | Every 5 yd, white `#FEFEFE`, 2 units wide. Goal lines are 5 units wide. |
| Hash marks | 1-yard ticks at the high-school position: inbound lines dividing the field width into thirds (17.77 yd and 35.55 yd from the sideline). NFL/college hash positions are a per-sport config, not hard-coded. |
| Sideline ticks | 1-yard ticks just inside both sidelines. |
| Yard numbers | 10, 20, 30, 40, 50, bold. They read upright from each sideline, so the far-side numbers are rotated 180°. A direction triangle sits on the goal-line side of each number, except at 50. |
| End zones | Team colour (school-configurable; default navy `#1E3A5F`) with the school wordmark. |
| Pylons | Orange `#F97316` at the 4 goal-line/end-line corners. |
| Midfield logo | Optional, school-configurable. |
| Team area | Dashed line and label outside the sideline. |
| Line of scrimmage | Blue `#2563EB`, with a chip label such as "LOS · OPP 40". |
| Target / first-down line | Yellow `#FACC15`, with a chip label. Coach-set. It is a drill marker, not a game-state claim. |

**Athletes and data on the field:**

- **Offense marker:** filled `#0A0A0A` with white number and white outline. **Defense marker:** white fill with dark number and dark outline. Groups differ by fill and shape, not by colour alone.
- **Selected athlete:** a larger marker, a dashed GPS-accuracy ring drawn at its real radius (for example ±3.1 m), a speed vector arrow, and a broadcast-style name tag (`11 OKAFOR 14.9 MPH`).
- **Trails** fade with age, from 25% to 95% opacity, over the last few seconds only. They are toggleable.
- **Stale device:** a dashed marker outline plus the label "stale Ns". **Offline:** ✕ with "offline". A last-known position is never drawn as if it were live.
- **Athletes out of view:** an edge chip such as "◀ 8 LINEMEN OFF VIEW", so zooming never hides that people exist.
- **Zoom:** Drill zoom shows only the drill area; Full field shows all 120 yd. The mini-map always shows the whole field with the viewport box in yellow.

**The field is identical in all three themes.** Its colours are deliberately not remapped. Grass with white lines already reaches 5.5–6.3:1 contrast, and a coach should not have to relearn the field when switching theme.

## 5. Themes and tokens

Every screen ships in three themes, chosen by a Light / Dark / Outdoor segmented switch in the header. **"Light" was restyled by the owner on 2026-12-12 (D-033)** as a Node.js-inspired developer-tool theme: a near-black green page, dark green panels and lime reserved for primary actions, selected states and keyboard focus. It is the default theme and also styles the screens that have no theme switch (start page, Lab, replay, athlete list). The table keeps the original Light values for the record; the current default values are in the second table. Outdoor is a high-contrast mode for iPads in direct sun. The app should also respect `prefers-color-scheme` and `prefers-contrast: more` (which maps to Outdoor) as defaults.

| Token | Light | Dark | Outdoor (HC) |
|---|---|---|---|
| page | `#F9FAFB` | `#0B0E13` | `#FFFFFF` |
| surface (card) | `#FFFFFF` | `#141922` | `#FFFFFF` |
| subtle fill | `#F3F4F6` | `#1E2530` | `#E8E8E8` |
| border | `#E5E7EB` 1 px | `#2A3240` 1 px | `#000000` **2 px** |
| text | `#111827` | `#F3F4F6` | `#000000` |
| text secondary | `#4B5563` | `#A8B0BD` | `#1A1A1A` |
| up / better than own avg | `#047857` | `#34D399` | `#00602E` |
| down / below own avg, problems | `#C2410C` | `#FB923C` | `#A12A00` |
| warning text on warning fill | `#92400E` on `#FEF3C7` | `#FCD34D` on `#3A2A0A` | `#6B2A00` on `#FFE58A` |
| synthetic-data chip | warning colours | warning colours | warning colours |

**Default ("Light") theme since 2026-12-12 (D-033):**

| Token | Value | Use |
|---|---|---|
| page | `#121711` | background |
| surface (panel) | `#1B231A` | cards, panels |
| subtle fill | `#222C21` | control backgrounds |
| border | `#384636` 1 px | thin borders |
| text / text secondary | `#ECF2E9` / `#9AAB96` | |
| accent (lime) | `#A8E77C`, text `#121711` on it | primary actions, selected states, keyboard focus only |
| up / down | `#7FD6C4` / `#F2A66A` | own-history changes; down is also the destructive-button fill (dark text) |
| warning | `#F2D27F` on `#332D14` | |
| radii | controls 6 px, panels 8 px | |

Contrast on surface (computed 2026-12-12): text 14.2, secondary 6.6, up 9.5, down 8.0, lime 11.1, warning pair 9.4, text on lime 12.4. The guard is `apps/web/src/lib/tokens.test.ts`. Borders are 1.6:1 against panels, as in the original Light theme; controls are also told apart by their fill.

**Measured contrast** (WCAG ratio, computed 2026-12-11 from the hex values):

| Pair | Light | Dark | Outdoor |
|---|---|---|---|
| text on surface | 17.7 | 16.0 | 21.0 |
| secondary on surface | 7.6 | 8.1 | 17.4 |
| up on surface | 5.5 | 9.2 | 7.7 |
| down on surface | 5.2 | 7.8 | 7.4 |
| warning pair | 6.4 | 9.6 | 8.6 |

Field: white line on turf 5.5–6.3; marker number 19.6; target chip 11.2; LOS chip 5.1.

All text pairs must reach at least 4.5:1, or 7:1 in Outdoor. Outdoor also uses 2 px borders and black dividers. It has not yet been tested in real sunlight; that test is an open item (§10).

## 6. Typography

- **Inter** for UI text. **IBM Plex Mono** with tabular figures for every number that changes: speeds, distances, clocks and counts. That way digits do not jitter as values update.
- **Default ("Light") theme since 2026-12-12 (D-033):** IBM Plex Mono also for headings, tabs, option groups, labels, table headers and command inputs; Inter for longer text. A terminal command is shown as one wide read-only input row with a `$` prompt (`CommandLine`). Dark and Outdoor keep Inter for headings and labels.
- **Sizes:** big live number 44–48 px; screen title 28–32 px; body 14–15 px; labels 12–13 px. Nothing below 12 px on iPad.
- **Units are always shown next to the number** (mph, yd, bpm, ±m). Display uses US units for US football; internal values are SI.

## 7. Status semantics

Status is never conveyed by colour alone.

| State | Glyph and text | Colour |
|---|---|---|
| Better than own average | ▲ + value | up |
| Below own average | ▼ + value | down |
| Unknown / unavailable | — (em dash) and a reason ("too little data", "not tracked") | secondary |
| Stale | ◌ dashed outline + "stale 12 s" | down |
| Offline | ✕ + "offline" | down |
| Needs attention | ! + reason | warning pair |
| Live | ● LIVE + clock | up |

Unknown is never shown as 0 (D-008). Untracked periods, such as contact drills, show as shaded "not tracked" bands, not as zero lines.

## 8. Content guardrails

- **No odds, probabilities, predictions, betting language or "win chance"** anywhere, despite the prediction-market influence on the layout.
- **Compare an athlete only with their own history** ("▲ 2.1 vs his period avg"). There are no leaderboards and no published rankings of minors. Tables are sorted by roster order or by the metric the coach chooses, with no rank numbers.
- **No medical language.** No injury risk, readiness, fatigue or concussion claims. Heart rate is shown as a measurement only.
- **Every screen with fake data carries a visible SYNTHETIC chip.**
- **Safety copy appears where devices are carried:** "Non-contact drills only" on the athlete screens and the setup checklist.
- **Report footers state the metric's definition and its limits**, for example: "Sprint ≥ 15.7 mph is a configurable default from adult soccer research."

## 9. Interaction and accessibility

- **Touch targets** at least 44 × 44 pt (pills are 44 px tall; the theme switch is 38 px inside a 44 px band).
- **Every control is a real `<button>`, `<a>` or form input** with keyboard focus and a visible focus ring. Tabs use `role="tab"` and `aria-selected`; toggles use `aria-pressed`.
- **The field SVG has `role="img"`** and an `aria-label` that summarises the situation, plus an accessible athlete list (the strip) with the same data. Screen-reader users never depend on the picture.
- **Reduced motion:** with `prefers-reduced-motion`, no trail animation and no number tweening; positions update in steps.
- **Rendering rate is separate from data rate** (D-007). The UI must show the device's real rate (for example "1.0 Hz") and must not interpolate in a way that implies more precision.

## 10. Open items (not yet verified)

- Outdoor theme legibility in real sunlight on a real iPad has not been tested. Plan a check during the first non-contact outdoor pilot.
- The far-side upside-down yard numbers and the dense hash marks need to be checked for legibility at Full field zoom on an 11" screen.
- Rendering performance has not been measured. A 22-athlete field at 10 Hz in SVG on an older iPad and a low-end Chromebook must be measured before any optimisation (CLAUDE.md: measure first).
- Team colours and wordmarks are school-configurable. A contrast check is needed whenever a school picks its colours.
