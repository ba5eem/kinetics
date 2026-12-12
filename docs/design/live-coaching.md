# Live coaching view — production (P04-M01)

_Written 2026-12-11. Status: **approved** by the owner on 2026-12-11 with P04-M01 (D-028)._

This is the production live screen at `/sessions/<id>`. It builds the approved P02-M03 design ([`live-session.md`](live-session.md), D-023) and adds what P04-M01 requires. Where it adds to or changes that design, the change is listed in §9; the owner approved these with the milestone.

- **Code:** `apps/web/src/components/live/` (`LiveView.tsx`, `LiveField.tsx`, `Panels.tsx`, `SessionLog.tsx`). Pure helpers with tests: `apps/web/src/lib/live-view.ts`, `live-state.ts`.
- **Data:** the real pipeline. Phantoms or Simulation Lab runs → ingestion API → PostgreSQL → WebSocket. Every screenshot shows SYNTHETIC data.
- The P01 device table moved to `/sessions/<id>/data` ("Device data table"). The design previews stay at `/concepts/<id>/…`.

## Screenshots

Simulation Lab scrimmage: 28 synthetic athletes of the virtual team "Synthetic Hawks" on two sides, vest profile at 10 Hz, 1% packet loss. One device has an outage for good at 45 s, and one has repeated position gaps. Headless Chromium, not Safari on a real iPad.

| iPad landscape · light | iPad · dark |
|---|---|
| ![](../screenshots/p04-m01-live-ipad-light.webp) | ![](../screenshots/p04-m01-live-ipad-dark.webp) |
| **iPad · outdoor** | **iPad · Offense only, accuracy for everyone, trails** |
| ![](../screenshots/p04-m01-live-ipad-outdoor.webp) | ![](../screenshots/p04-m01-live-ipad-filter.webp) |
| **Desktop 1440 × 900** | **Chromebook 1366 × 768** |
| ![](../screenshots/p04-m01-live-desktop-light.webp) | ![](../screenshots/p04-m01-live-chromebook-light.webp) |

## 1. What P04-M01 requires, and where it is

| Requirement | Where | Unavailable data |
|---|---|---|
| Athlete locations | Field markers, from the newest received position. A last-known position is drawn hollow and dashed (§2). | No position yet, or outside the drawn area: the "Not on the field" line under the field |
| Jersey numbers | Marker numeral, roster, detail, comparison | — |
| Team membership | Marker fill (dark or light) for the first two teams, a legend swatch, roster swatch, "Offense · QB" in the detail. Group filter. | No team given: dark marker, "— not given" |
| Movement direction | A pointer on the marker ring, from the device's **reported heading** while live and moving ≥ 0.5 m/s. Detail: "177° S". | "— not reported by this device", "— no reading", "— standing or slow", "— not live". Never inferred from positions. |
| Current speed | Roster, selected plate, "+ Speed" labels, detail (44 px) | "—" |
| Available heart rate | Roster, detail, comparison; simulated values tagged "sim", with the SIMULATED HEART RATE notice | "— no sensor", "— no reading" |
| Movement trails | "Trails 10 s": every received position (straight segments, fading, broken at gaps > 3 s; not smoothed, not a prediction) | Gaps break the trail |
| Accuracy | Dashed ring at the reported accuracy radius: selected athlete by default, everyone with "Accuracy: all". Detail "±2.8 m". | No ring when accuracy is not reported; "no fix" |
| Device connection state | Marker shape, attention strip, roster status, detail status and "last seen", data counters (stored · late · repeats), battery | — |
| Session duration | Header `● LIVE m:ss` (wall clock since the session started), `ENDED hh:mm:ss` | — |
| Drill information | Header chip "Drill 7-on-7 · 4:03" (time on the data clock since the drill started); session log | "No drill running" |
| Contextual athlete inspection | Detail card: select on the field, in the roster or in the attention strip | — |
| Group filtering | "Show": team, position, needs attention. Others are dimmed to 30% on the field and left out of the roster, with "Showing 14 of 28 · Offense · Show everyone". | — |
| Player comparisons | "Compare" in the detail adds up to three athletes to the Comparison card | "no sensor" |
| Event marking | Session log: "Mark moment" with an optional note, about the selected athlete or nobody; start and end drills | After the session ends nothing more can be recorded |
| Stale vs live | Shape (filled vs hollow dashed), glyphs (● ◌ ✕ ?), words ("stale 12 s"), dimmed values, no direction pointer or accuracy ring for a last-known position | — |

## 2. Field additions

The field follows live-session.md §4, plus:

- **Team styles.** When a session has two or more teams, the first in alphabetical order has dark markers (black fill, white ring and numeral). The second has light markers (white fill, black ring and numeral). Teams after the second keep the dark style, and the roster names them. The two styles differ in lightness and are named in the legend. They do not rely on hue. A stale, offline or no-fix marker is hollow and dashed whatever its team, because state matters more than team.
- **Direction pointer.** A white triangle on the ring, pointing along the device's reported heading (turned into the field frame with the session's calibration, `headingToField`). It is drawn only while live, with a reported heading and speed of at least 0.5 m/s. That threshold is an assumption: a device's heading while standing is noise.
- **Accuracy for everyone** (optional): a dashed ring at the reported radius for every live athlete in the filter.
- **"Not on the field"** moved from an overlay to a line under the field, because the scrimmage team area beside the sideline sits where the overlay was.
- **Contrast** (new tokens, checked by `tokens.test.ts`): light marker on turf, 6.4:1; its numeral on the fill, 19.8:1; direction pointer on turf, 6.4:1.

## 3. Layout

The column structure of live-session.md §1 is unchanged: field column plus roster tower at 1024 px and wider, one column below. Since D-034 a drag handle between them (mouse or keyboard) and the size presets set the roster width, remembered in the browser. The field column now holds, from the top:

1. Attention strip.
2. **Toolbar** (since P05-M02 revision 3, D-034): one ruled card with labelled rows. **Draw**: mode, movement history, marker labels, accuracy rings. **Show** (group filter): All teams | each team · Position (a menu) · Everyone | Needs attention · Others dimmed | hidden. **View**: zoom, whole field, fit, centre, field size (Compact / Standard / Large).
3. Field.
4. **Information panel** (D-034): one ruled card with labelled rows in fixed places: Legend, Speed or Heart-rate bands, Coverage or Spacing, Accuracy, Not on field, Labels, Unavailable, Keys. On a phone the field comes before the toolbar.
5. Athlete detail.
6. Comparison (when anyone is compared).
7. Session log: drill, mark, events, **End session**.

The header holds the brand, session name, SYNTHETIC chip, `● LIVE m:ss`, drill chip, connection and theme. It fits on one row at 1194 px, because the session name and drill are cut with an ellipsis (full text on hover). **End session** moved to the session log. **Replay** is a footer link while live, and joins the header once the session has ended.

## 4. Athlete detail (inspection)

- **Top row:** team swatch, #, label, "Team · Position"; speed (44 px, dimmed with "last value, not live" when not live); the 3-minute speed trace; **Compare**, **Mark #n** and ✕.
- **Below:** status, heart rate, direction, position accuracy, last seen, received rate, battery, and data ("2280 stored · 0 late · 0 repeats").

## 5. Comparison

- Up to three athletes, in the order they were added, one row each: status, speed now, speed over 3 min, heart rate now, heart rate over 3 min.
- Shared scales for everyone: 0–18 mph and 40–210 bpm. The card says so.
- No ranks, averages, sorting by value or targets (README guardrails). Values are what the devices measured (or simulated, tagged "sim").
- No derived metrics (distance, maximum speed, workload): they wait for P05-M01 and `docs/metrics.md`.

## 6. Events and drills

- **Marks.** "Mark moment" records a mark with an optional note (≤ 80 characters). It is about the selected athlete when "About #n" is ticked, which it is by default.
- **Mark time.** A mark is placed at the **newest sample time on the screen** (the data clock), not at the wall clock. It then lines up with what the coach was watching, even when data arrives late or a Simulation Lab session runs behind the wall clock. With no data yet, the server's time is used.
- **Drills.** "Start drill" (a name), "End drill". The simulator CLI and the Simulation Lab record each scenario as a drill (`source: simulator`), from its first to its last simulated second.
- **Session log.** Events newest first with time of day (data clock), glyph (⚑ mark, ▶ start, ■ end) and words. Simulator events are labelled.
- **Storage.** `session_event` (migration 005). API: telemetry-schema.md §2. Exported in the JSON export.
- **Not yet.** Marks are not shown in the replay; that belongs to P05 (review). Marks cannot be edited or deleted.

## 7. Live data changes behind the view

- The live stream now carries every newly received sample (`recent`), not only the newest per transmission. Before, a device that batches samples (every real profile) left only one sample per transmission in trails and charts. Measured volume: telemetry-schema.md §7.
- The client keeps 3 minutes of history per device (at most 1,800 samples). Charts draw at most about one point per unit of width, so a short peak between two drawn points can be hidden.
- Both changes also apply to the design previews, which share the data layer.

## 8. Accessibility

- Every control is a real button, radio group, menu (`select`), checkbox or text field, with a label and the 3 px focus ring.
- The roster stays the keyboard and screen-reader path (↑ / ↓ move the selection, Escape clears it). Its row buttons name team, position and "in the comparison".
- The field's summary names the dark and light teams.
- The session log is a `role="log"` list; errors use `role="alert"`.
- Status never relies on colour alone: shape, glyph and words (README §9).
- **Not done:** a VoiceOver pass on a real iPad and a full WCAG audit (P04-M03).

## 9. Additions and changes to the approved design (approved by the owner with P04-M01)

1. **Second-team light markers** and team swatches (§2). The P02-M03 spec left team styles "not designed yet".
2. **Direction pointer** on markers (§2).
3. **Accuracy rings for everyone**, as a third view control.
4. **Group filter row** ("Show": team, position, needs attention). It replaces the P02-M03 "Show: Everyone / Needs attention" control, and also filters the roster, which P02-M03 did not.
5. **Header:** drill chip added. End session moved to the session log; Replay in the header only after the end. Session name and drill are cut with an ellipsis.
6. **Detail card reorganised:** facts in a grid under the top row. Adds team and position, direction, battery and data counters, and the Compare and Mark buttons.
7. **New cards:** Comparison and Session log under the detail.
8. **Roster:** position after the number, team swatch, ⇄ for compared athletes, a filter note.
9. **"Not on the field"** moved under the field.

## 10. Limitations

- **Devices:** Chromium only (desktop, and emulated iPad and Chromebook sizes). No Safari, no real iPad or Chromebook, no sunlight test, no coach has used it.
- **Data:** synthetic only. Heading, accuracy and battery come from the simulator's device profiles, not from real devices.
- **History starts when the page opens.** It is not loaded from storage, so the 3-minute traces fill up over 3 minutes.
- **Trails** at 10 Hz show the device's position noise as a jittery line, honestly, because nothing is smoothed.
- **Snapshot events:** the live snapshot carries the latest 200 events. If a drill started more than 200 events ago, the header may miss it until the next drill event.
- **Volume:** about 99 KB/s per viewer for 28 devices at 10 Hz. School networks and older iPads are not measured.
- **Athletes at the field edge:** an athlete just outside the sideline, in the team area, can be drawn partly cut off, and their label hidden. The roster lists them.
- **Marks** are not shown in the replay yet, and cannot be edited or deleted.
- **No login** until P07: like every coach action, marking works only on the computer running Kinetics (loopback with the development token).
