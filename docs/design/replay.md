# Advanced replay (P06-M01)

_Written 2026-12-12. Status: **awaiting owner approval** with P06-M01 (D-037). The additions to the approved design are listed in §6._

The replay at `/sessions/<id>/replay` plays back a session's **stored** telemetry on the approved live field (D-028, D-029, D-034) and adds what the D5 "Session report and replay" screen pointed at: a timeline with drills and coach marks, a time range, and charts that move with the playhead. The research note in `research.md` §"A timeline of labelled instances" ("drills as bands, events as ticks", 2026-12-11) is the pattern used.

## Screenshots

From a synthetic 28-athlete 11-on-11 scrimmage in the Simulation Lab (10 Hz vest-class devices, no heart rate, one battery failure), served by the Docker stack. The three coach marks were added through the events API during the run, as a coach would, and are labelled "Demo mark".

| | |
|---|---|
| ![Desktop: range 0:40–1:10, speed trails, two athletes charted](../screenshots/p06-m01-replay.webp) | ![iPad, dark: two athletes isolated, trail over the range](../screenshots/p06-m01-ipad-dark.webp) |
| Desktop 1366 px, default theme: Speed mode, trail over the range, #15 and #28 charted | iPad 1194 px, dark: the charted athletes isolated |
| ![Playback, timeline strip and range](../screenshots/p06-m01-timeline.webp) | ![Synchronized speed chart](../screenshots/p06-m01-charts.webp) |
| Playback card: drill band, three ▲ marks, the range and the playhead | Speed of two athletes over the range, line pattern and direct label per athlete, the playhead in lime |
| ![Phone, outdoor theme: charts](../screenshots/p06-m01-phone-outdoor.webp) | |
| iPhone, outdoor theme | |

## 1. Requirements and where they are

| P06-M01 requirement | Where | Mouse / touch | Keyboard / screen reader |
|---|---|---|---|
| Uses persisted telemetry | `GET /v1/sessions/:id/replay` (every stored sample, as columns, §5) and `/events` | — | — |
| Event markers | Timeline strip: ▲ per coach mark, ticks at drill starts and ends. "At this moment" strip names the drill and a mark from the last 10 s. **◀ Event / Event ▶** jump between them. "Coach marks" list with **Go to m:ss** | Click | Buttons and list |
| Drill segmentation | Strip: one labelled band per drill (dashed edge when it has no end event). "Drills" list: start–end, length, **Select drill** makes the drill the range | Click | Buttons |
| Time-range selection | Drag across the strip; **Start here / End here / Whole recording**; Select drill; `?from=&to=` in the URL (kept on refresh, shareable). Playback, the slider, ±5 s, the range trail and the charts keep to the range | Drag, buttons | Buttons, slider |
| Movement trails | The field's trail options plus **Range**: the recorded positions from the start of the range up to the playhead. Speed and Heart-rate modes colour the trail by band, as live | Radios | Radios |
| Athlete isolation | Detail **Isolate**; **Isolate charted**; `?focus=` from links. The note above the field says who is isolated, with **Show everyone** | Buttons | Buttons |
| Synchronized charts | Speed and heart rate (separate panels, one axis each) of the selected athlete, or up to three compared ones, over the range or the whole recording: the same playhead, hover line and tooltip on both panels, drills shaded, marks ▲. A click moves the playhead | Hover, click | "Chart values as a table": values at the playhead and the highest in the shown part |

Everything else of the live field works unchanged: pan and zoom, modes (coverage over the trail period, spacing at the playhead), filters, labels, accuracy rings, the roster and detail as they would have been at that moment, the field size.

## 2. Layout

Top to bottom, as the live view (D-034), with the roster on the right on wide screens:

1. Header: brand, session name · Replay, data chip, stored sample count (wide screens), theme, **Session**.
2. **At this moment**: replay clock, drill and time into it, a recent mark, device time.
3. Isolation note (when isolating).
4. Toolbar (Draw · Show · View) → field → information panel.
5. **Playback** card: Play, ±5 s, ◀ Event / Event ▶, clock, speeds; the timeline strip; the slider; Range row; the explanation.
6. **Charts** card.
7. Athlete detail (without Mark: marks are recorded live).
8. **Drills and marks** lists.
9. **Athletes at this moment**: the stored values at the playhead (the table alternative to the field).

## 3. Rules

- **Nothing is interpolated.** Markers step from sample to sample; trails, coverage and sparklines use samples up to the playhead only, never later ones.
- **Charts never average.** When a series has more samples than pixels, each step keeps its lowest and highest value, so a peak or dip survives (tested). Gaps longer than 3 s and unknown values break the line. Values at the hover time or playhead are the latest sample within 3 s, or "—".
- **Athletes in charts are told apart by line pattern (solid, dashed, dotted) and a direct label**, in the text ink. Colour is not used for identity, and lime only for the playhead (the selected moment).
- **No rankings.** Up to three athletes the coach chose; "highest" is each athlete's own value in the shown part.
- Drill segments follow the metrics window rule (`windowsOf`): a drill runs from its start to the next drill event or the end of the recording, so the replay, metrics, team report and observations agree on what "the drill" is.
- A jump to a moment outside the range (a mark, an event, a click on the strip) clears the range and says so.

## 4. Links

- **Observations → Replay** (P05-M04 cards and tables): `?drill=<window>&focus=<device>` opens the drill as the range with the athlete isolated and charted.
- Live view, metrics, team report and observations already link to the replay.

## 5. Data and measured cost

`GET /v1/sessions/:id/replay` (telemetry schema §6f) returns columns with device time as millisecond offsets and values rounded to 0.01 (positions, accuracy, speed, battery) or 0.1 (heading, heart rate), gzipped when the browser accepts it. Measured 2026-12-12 in this container:

| Session (synthetic, 28 athletes, 10 Hz) | `/trajectory` | `/replay` | `/replay`, gzip |
|---|---|---|---|
| 5 min, 81,128 samples (local dev server) | 26.8 MB | 3.7 MB | 0.87 MB |
| 12 min 47 s, 214,928 samples (local dev server) | 66.2 MB, **truncated** at 200,000 | 9.9 MB, complete | 2.2 MB |
| 4 min 23 s, 72,726 samples (Docker stack) | 23.8 MB | 3.6 MB | 0.77 MB |

Playback in the Docker (production) build, headless Chromium in this container, desktop 1366 px, all 28 athletes, Speed mode, 10 s trail, two charted athletes, 4×: 53–57 frames per second; first marker drawn about 0.9 s after opening. The development server reached 25–31 frames per second. Not measured on an iPad or a Chromebook.

## 6. Additions to the approved design (for owner approval)

1. The replay uses the live field, toolbar, information panel, roster and detail, and the three themes, instead of the P01 walking-skeleton field.
2. The "At this moment" strip and the Playback card with the timeline strip (drill bands, ▲ marks, range, playhead) and the Range row.
3. The Charts card (speed and heart-rate panels with line patterns and direct labels; lime playhead).
4. The Drills and marks lists, and the stored-values table moved to the bottom.
5. The "Range" movement-trail option.

## 7. Limitations

- The replay loads the whole session at once, up to 1,000,000 samples (about an hour of 28 athletes at 10 Hz); a longer session is cut at the end and says so. A loaded 12-minute session holds about 215,000 samples in the browser.
- Marks cannot be added, edited or deleted in the replay.
- Long range trails of a whole team at 10 Hz are dense and hard to read; isolate first.
- On an iPad in landscape the toolbar pushes the field partly below the fold, as in the live view (D-034); Compact or scrolling shows it.
- The timeline strip itself is a pointer shortcut; keyboard and screen-reader users use the slider, buttons and lists, which do the same.
