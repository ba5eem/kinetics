# Field interactions (P04-M02)

_Written 2026-12-11. Status: **approved by the owner 2026-12-11** (P04-M02, D-029)._

This adds the P04-M02 interactions to the live field of the production view (`/sessions/<id>`, [`live-coaching.md`](live-coaching.md)). Everything is drawn from the live pipeline. Additions to the approved design are listed in §8; the owner approved them with the milestone.

## Screenshots

From synthetic 28-athlete scrimmages in the Simulation Lab, served by the Docker stack: vest-class devices at 10 Hz (no heart rate), and watch-class devices at 5 Hz with simulated heart rate for the heart-rate view.

| | |
|---|---|
| ![Zoomed in with speed labels and 10 s of history](../screenshots/p04-m02-field-zoom.webp) | ![Two compared athletes isolated, speed bands on 1 minute of history](../screenshots/p04-m02-field-speed.webp) |
| Fit to everyone, one zoom step in, speeds on markers, 10 s history (iPad, light) | Two compared athletes isolated, speed bands on 1 minute of history (desktop, light) |
| ![Coverage of the defense](../screenshots/p04-m02-field-coverage.webp) | ![Spacing of the offense](../screenshots/p04-m02-field-spacing.webp) |
| Defense coverage over 3 minutes, others hidden (iPad, light) | Offense spacing with accuracy rings, others hidden (iPad, outdoor) |
| ![Heart-rate bands, defense](../screenshots/p04-m02-field-hr.webp) | |
| Simulated heart-rate bands on 10 s of history, defense only (iPad, dark) | |

## 1. Requirements and where they are

| P04-M02 requirement | Where | Mouse | Touch | Keyboard |
|---|---|---|---|---|
| Pan and zoom | Field; zoom row under it (− level + · Whole field · Fit shown · Centre on #n) | Drag when zoomed; Ctrl/⌘ + scroll; buttons | Pinch; one-finger drag when zoomed; buttons | Focus the field: arrows pan, + / − zoom, 0 whole field, C centre on selected; buttons |
| Athlete selection | Markers, roster, attention strip | Click | Tap (a drag never selects) | Field: `]` / `[` next and previous athlete (announced); roster: arrow keys |
| Position-group filtering | "Show" row: Position list with groups (Backs, Receivers, Offensive line, Defensive line, Linebackers, Defensive backs, Specialists) and single positions; others dimmed or hidden | Select | Select | Select (native) |
| Athlete isolation | Detail: **Isolate**; Comparison: **Isolate on field**; note above the field with **Show everyone** | Buttons | Buttons | Buttons |
| Movement history | "No history · 10 s · 1 min · 3 min"; loaded from storage when the page opens | Radios | Radios | Radios |
| Speed visualisation | Mode **Speed**: history coloured and thickened by speed band, speeds on markers | ✓ | ✓ | ✓ |
| Heart-rate visualisation | Mode **Heart rate**: history by HR band, bpm on markers | ✓ | ✓ | ✓ |
| Field coverage | Mode **Coverage**: time per 5-yard square, with % written in squares ≥ 2% and a text summary | ✓ | ✓ | ✓ |
| Accuracy indicators | Rings (selected or all), and a line under the field: median, best and worst reported accuracy, devices reporting none | ✓ | ✓ | ✓ |
| Formation spacing where supported | Mode **Spacing**: outline, width and depth brackets in yards, nearest-teammate median, with the error those accuracies allow | ✓ | ✓ | ✓ |
| Modes only when measurements exist | Unavailable modes stay in place, struck through, with the reason in their accessible name, tooltip and a "Not available now" line | | | |

## 2. Pan and zoom

- Zoom 1× (whole field) to 6× (about 21 × 10 yd on an iPad). The visible box keeps the field's aspect ratio, so the layout never jumps, and it never leaves the drawn field.
- Markers, labels and lines keep their size on screen while zooming: zooming separates athletes standing together, and labels hidden by overlap reappear.
- At 1× a touch drag scrolls the page as before (`touch-action: pan-y`); once zoomed the field takes the drag. A plain mouse wheel scrolls the page; Ctrl/⌘ + wheel (and a trackpad pinch) zooms at the pointer.
- A pointer that moves less than 6 px is a tap or click; a longer move is a drag and never selects.
- Code: `apps/web/src/lib/field-view.ts` (pure, tested) and `LiveField.tsx`.

## 3. Modes

Exactly one mode at a time: **Positions** (as in P04-M01), **Speed**, **Heart rate**, **Coverage**, **Spacing**.

- **Availability:** a mode needs a device that can report its measurement and at least one reading (speed, heart rate, positions), or at least 3 live athletes with a position (spacing). Accuracy rings for everyone need at least one reported accuracy. Otherwise the option is struck through and says why ("No device in this session reports heart rate."). If a mode's data disappears, for example when everyone goes stale, the field returns to Positions.
- **Speed and heart rate** draw on the movement history (10 s is chosen if none is). Five **display bands** each have a colour and a line width (thicker = higher), so the order reads without colour. Bands are equal steps, not training or heart-rate zones; the legend says so. A missing reading is a thin dashed grey line. Simulated heart rate keeps its "sim" tag everywhere it is shown as a number.
- **Coverage** uses the history window (3 min when none is chosen) and the shown group. Brighter = more time; the share is written in squares with 2% or more; a summary names the busiest square by yard lines. Definition: `docs/metrics.md` `field.coverage.v0`.
- **Spacing** measures one team: with two teams shown it asks to choose one. It draws the outline, width and depth, and gives the median nearest-teammate distance, with the error the reported accuracies allow. Geometry only: no formation is recognised, nothing is judged. Definition: `docs/metrics.md` `spacing.*.v0`.

## 4. Isolation and filtering

- **Isolate** (detail) shows only that athlete; **Isolate on field** (comparison) shows only the compared athletes. A note above the field names them, with **Show everyone**. The roster still lists everyone.
- With a group filter, **Others dimmed** (P04-M01 behaviour) or **Others hidden**. The selected athlete stays drawn.
- Modes measure the group: isolated athletes, or the athletes in the filter.

## 5. Movement history from storage

The live view now loads the last 3 minutes of stored samples when it opens (`GET /v1/sessions/:id/trajectory?since=…&stepMs=500`, new parameters), so history, coverage and traces are complete at once. P04-M01 started them empty. The load keeps one stored sample per athlete per 0.5 s (the first in each step; nothing averaged); live samples stay the source for anything newer, at full rate. Long histories are thinned to at most 360 points per athlete for drawing (unsmoothed, never interpolated).

Measured on 2026-12-11 (28 athletes, 3 minutes, local API):

| Devices | Unthinned | Loaded (0.5 s steps) |
|---|---|---|
| vest-gnss-10hz, 10 Hz | 42,297 samples, 13.8 MB | 8,460 samples, 2.8 MB, 0.23 s |
| watch-gnss-hr, 5 Hz | 24,079 samples, 8.3 MB | 9,640 samples, 3.3 MB, 0.19 s |

The API does not compress responses; that and the size on school networks are open (§9).

## 6. Accessibility

- Every interaction has a keyboard path; the focused field announces its keys in its accessible name, and keyboard selection is announced in a polite live region.
- Touch targets: zoom buttons, isolation and mode controls are at least 44 px; markers keep their 44 px invisible target at every zoom.
- Bands are told apart by line width as well as colour; coverage shares are written as numbers; every band colour, the spacing outline and coverage are ≥ 3:1 on the turf (`tokens.test.ts`).
- Unavailable options stay focusable and say why (no silent disabled controls).

## 7. Live-data and API changes

- `GET /v1/sessions/:id/trajectory?since=<ISO time>` returns only samples at or after that device time (400 `invalid_since` otherwise); `stepMs=<50–60000>` keeps the first sample of each device in every step of device time (400 `invalid_step` otherwise).
- Client action `backfill` in `live-state.ts` merges stored samples older than the live history, in order, without repeats, within the 3-minute window.

## 8. Additions to the approved design (approved by the owner with P04-M02)

1. Zoom row under the field (−, level, +, Whole field, Fit shown/isolated, Centre on #n) and its keyboard/gesture hint.
2. **Mode** row (Positions, Speed, Heart rate, Coverage, Spacing) and the "Not available now" line; struck-through unavailable options.
3. Movement history control "No history · 10 s · 1 min · 3 min" (replaces "No trails / Trails 10 s").
4. Band colours and widths on the history; the band legend.
5. Coverage squares and the spacing outline, brackets and summary card.
6. Position groups in the Position list; "Others dimmed / Others hidden".
7. Isolate buttons (detail and comparison) and the isolation note above the field.
8. The accuracy line under the field.

## 9. Limitations

- **Devices:** Chromium only (desktop and emulated iPad); touch gestures were tested with synthesised pointer events and Playwright taps, not on a real iPad or iPhone. Safari is not tested.
- **Data:** synthetic only. Accuracy values come from the simulator's device profiles.
- **Coverage** is not accuracy-gated yet; positions near an edge can spill into a neighbouring square.
- **Spacing** uses the latest positions, up to one transmission old, and is only as good as the devices' accuracy (shown with it). Phone-class positions make short distances unreliable.
- **History from storage** loads once when the page opens; after a long disconnection the gap is not filled in.
- **Load:** opening the view loads about 3 MB for 28 athletes (§5), uncompressed; not measured on school networks or older iPads. Response compression would cut this several times but adds a dependency; not done.
- **Noise:** the simulated watch-class devices' positions jump by metres between samples, so 1- and 3-minute histories of a whole team become a tangle (see the heart-rate screenshot, drawn with 10 s). Isolation, filters and shorter windows keep it readable. Whether the simulator's position noise is realistic sample to sample is a question for the simulator (P03), not changed here.
- **Fit** frames the group's positions and drawn history at the moment it is pressed; athletes move on.
