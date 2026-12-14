# P02-M02 — Three functional design concepts

_Written 2026-12-11. Status: **historical comparison.** The owner approved P02-M02 on 2026-12-11 and selected **A + B**
([D-022](../../DECISIONS.md#d-022--p02-m02-design-concept-previews)); the refined A + B design was approved as P02-M03
([D-023](../../DECISIONS.md#d-023--p02-m03-refined-live-session-design-a--b), [`live-session.md`](live-session.md)). No
further selection is needed for these concepts. The comparison, recommendation and limitations below are kept as they
were written before that choice._

All three concepts are **working previews on the real pipeline**: phantom devices → production ingestion API → PostgreSQL → WebSocket → the page. None of them uses mock data inside the page. They share one live-state reducer (`apps/web/src/lib/live-state.ts`, unit-tested) so they show exactly the same facts; only presentation differs.

- **How to reach them (current navigation):** on the home page, find an in-progress session and choose **Design preview**.
  It opens the refined A + B preview of that live session (`/concepts/<sessionId>/live`, P02-M03). Its footer,
  "Design previews", links to **A Coaching instrument**, **B Tactical board** and **C Session lab** for the same session
  (and back to **A+B Refined live session**); the theme is kept. Direct addresses: `/concepts/<sessionId>/instrument |
  tactical | lab | live`; `/concepts/<sessionId>` opens the refined preview. Ended sessions have no Design preview
  button: the previews need live telemetry. This path is checked by the e2e test `e2e/tests/concepts.spec.ts`. (In the
  original P02-M02 build the home-page button was called "Design concepts".)
- Every concept has the same header: session name, **SYNTHETIC DATA** label, **CONCEPT X · NAME · PREVIEW** label, a **Light / Dark / Outdoor** theme switch (kept in `?theme=` and remembered on the device), and live/stale/offline counts with the socket state. The links between the previews (they keep the theme) and the **Live view** link back to the session's working live screen are in the page footer (they were in the header when first built).
- Every concept keeps the established rules: unknown is shown as "—", never 0; positions step from sample to sample (no interpolation, no marker animation, D-007); status is never colour-only (filled vs hollow-dashed marker, glyph ✕ ◌ ? …, text label); no rankings, scores, predictions or medical language.
- Direction D (D-013/D-014, `docs/design/README.md`) is the baseline all three are compared against. Each concept is a different answer to "what does the coach look at first?".

Screenshots: 22 synthetic phantoms with injected faults (`pnpm simulate`, faults: demo), about 75 s after the pages opened. Desktop 1440×900 @2×; iPad = Playwright's "iPad Pro 11 landscape" emulation (not a real iPad). The phantom heart rate is a labelled test signal, not physiology.

---

## A — Coaching instrument

**Question it answers first:** "Is anyone not reporting?" Restrained and precise: the field is quiet (pale, thin lines), healthy athletes are small and quiet, and anything that needs attention stands out by shape and label.

- **Attention strip** at the top: "✓ All N athletes live" or "Needs attention · N" with one chip per athlete (✕ offline, ◌ stale, ? no position fix, … waiting).
- **Quiet field** with small markers; attention markers are hollow and dashed with a tag.
- **Roster tower** (right, F1-timing style): #, status, mph, a 60 s speed sparkline on a shared 0–18 mph scale, bpm. Rows that need attention carry a coloured edge bar *and* status text. Tapping a row or a marker selects the athlete.
- **Detail card** under the field: large speed figure, status, heart rate ("— no sensor" when absent), position accuracy, age of last sample, 3-minute speed trace.

| iPad · light | iPad · outdoor |
|---|---|
| ![A iPad light](../screenshots/p02-m02-instrument-ipad-light.webp) | ![A iPad outdoor](../screenshots/p02-m02-instrument-ipad-outdoor.webp) |
| **Desktop · light** | **Desktop · dark** |
| ![A desktop light](../screenshots/p02-m02-instrument-desktop-light.webp) | ![A desktop dark](../screenshots/p02-m02-instrument-desktop-dark.webp) |

**Strengths**
- Fastest answer to the safety-of-data question: problems are listed in words at the top, so nothing depends on scanning the field.
- On iPad landscape all 22 roster rows fit without scrolling; the tower is the densest *readable* view of the three.
- Typography: tabular monospace figures for numbers, sans for labels; the 44 px speed figure reads at arm's length.
- Outdoor theme (black on white, 3 px borders) was the clearest of the three in screenshots.
- Calm: no motion other than markers stepping and sparklines extending.

**Weaknesses**
- The field is small and plain; it is a locator, not the "rich, NFL-style" field the owner asked for in D-014. Spatial play reading is weak.
- Two places to look (field and tower) for one athlete; the selection ring links them but the eye travels.
- Sparklines at 60 s are small on iPad; shape is visible, values are not.
- Restrained styling may read as "admin tool" rather than sport.

## B — Tactical board

**Question it answers first:** "Where is everyone and how are they moving?" Field-first: the rich turf field (from Direction D) fills the page; everything else is a toggle or a tap.

- **Rich field** with large numbered markers (r = 1.9 m), optional **10 s trails** of received positions (labelled "not a prediction").
- Toggles: **Trails 10 s / No trails**, **Numbers / + Speed** (speed under each marker), **Everyone / Needs attention** (dim everyone else).
- **Tap a player** → one floating card (speed, status, heart rate, accuracy, age).
- Legend under the field explains filled vs hollow markers and the trail line.

| iPad · light | iPad · outdoor |
|---|---|
| ![B iPad light](../screenshots/p02-m02-tactical-ipad-light.webp) | ![B iPad outdoor](../screenshots/p02-m02-tactical-ipad-outdoor.webp) |
| **Desktop · light** | **Desktop · dark** |
| ![B desktop light](../screenshots/p02-m02-tactical-desktop-light.webp) | ![B desktop dark](../screenshots/p02-m02-tactical-desktop-dark.webp) |

**Strengths**
- Closest to the owner's request for a rich field as the main focus; the most "sport" of the three.
- Spatial reading is best here: spacing, clusters and movement direction are obvious, especially with trails.
- Large markers and numbers are good touch targets on iPad and readable outdoors.
- Progressive disclosure: one card at a time, numbers only when asked.

**Weaknesses**
- **Clutter when athletes cluster**: markers, speed labels and attention tags overlap (visible in the screenshots around #19/#22). Needs collision handling before it could be production.
- Trails of 22 phantoms zig-zag at 1 Hz and become noise; even at 10 s they dominate the field. Real GPS noise would be worse.
- Problems are on the field only (plus the header counts); there is no list of who needs attention, so an offline athlete off-screen or under another marker is easy to miss.
- The floating card covers part of the field (the right end zone).
- Comparing athletes' numbers is hard: one card at a time.

## C — Session lab

**Question it answers first:** "How do the athletes compare over the last minute?" Analytical: small multiples of every athlete on the same axis, with a small field as a locator.

- **Locator field** (quiet) top-left; hovering or focusing a card highlights that athlete.
- Toggles: **Speed / Heart rate**, **Roster order / By current value** (an ordering only — no rank numbers), **60 s / 3 min** window.
- **One card per athlete**: current value with units, position accuracy, and a trace on a shared axis (0–18 mph or 60–200 bpm) so shapes compare directly. Offline, stale and waiting athletes show "—" and their status, not a value.

| iPad · light | iPad · outdoor |
|---|---|
| ![C iPad light](../screenshots/p02-m02-lab-ipad-light.webp) | ![C iPad outdoor](../screenshots/p02-m02-lab-ipad-outdoor.webp) |
| **Desktop · light** | **Desktop · dark** |
| ![C desktop light](../screenshots/p02-m02-lab-desktop-light.webp) | ![C desktop dark](../screenshots/p02-m02-lab-desktop-dark.webp) |

**Strengths**
- Best for comparison and pattern-spotting (intervals, who has slowed); shared axes make it honest.
- Larger traces than A's sparklines; values readable.
- Natural bridge to replay and post-session review (P04), where history exists for the whole session.

**Weaknesses**
- On iPad only 16 of 22 cards fit above the fold; the coach must scroll during a live session, and an offline athlete below the fold (#22 in the screenshots) is visible only on the small locator and in the header count.
- The field is reduced to a locator: weakest spatial awareness.
- Most data-dense and most "dashboard-like"; risk of the generic SaaS look the design rules warn against, and slowest to read in a glance.
- "By current value" ordering re-sorts as values change; cards jump, which is distracting live (no ranks shown, but the ordering could still be read as a ranking of minors).
- Heart-rate mode shows the phantom test signal; it needs real sensors before it means anything.

---

## Comparison

| | A Instrument | B Tactical board | C Session lab |
|---|---|---|---|
| Desktop layout | Field + tower side by side; balanced | Field fills the page | Locator + 4-column card grid |
| iPad landscape | All 22 rows fit | Field fits; labels collide in clusters | 16 of 22 cards fit; scrolls |
| Typography | Tabular mono figures, 44 px detail | Large marker numerals, small speed labels | Mid-size figures per card |
| Motion | Stepping markers, extending sparklines | Stepping markers + moving trails | Stepping traces; optional re-sorting |
| Data density | High, readable | Low (by design), rises with toggles | Highest |
| Athlete inspection | Row or marker → detail card with 3 min trace | Tap → floating card | Every athlete always visible as a card |
| Problems visible | Listed in words at top + tower | On field only + header counts | Per card |
| Outdoor (screenshots) | Clearest | Good markers, busy trails | Good; locator numbers small |
| vs Direction D | Keeps D's tower; quieter field | Keeps D's rich field; drops the list | New direction; D's field becomes a locator |

**Recommendation (as written before the owner's choice; the owner selected A + B, D-022):** a combination led by **A**, taking **B's rich field and larger markers** and **B's trails as an option** (off by default), with C's small multiples reserved for replay/review (P04). That is closest to Direction D as approved, keeps an always-visible list of problems, and fits an iPad without scrolling.

## Limitations of these previews
- History (sparklines, traces, trails) starts when the page opens; there is no backfill from stored telemetry yet.
- An athlete with no position fix since the page opened has no known position, so it is not drawn on the field; it still appears in A's attention strip and tower and in C's cards (B has no list).
- Synthetic data only, from phantom devices; movement patterns are simple (jogs, shuttles, zig-zags).
- iPad views are Playwright emulation in Chromium, not Safari on a real iPad. No test in real sunlight; "outdoor" judgements are from screenshots.
- No coach has seen or used these. Usefulness is inferred.
- Not production code: no collision handling for labels, no virtualisation, no keyboard shortcuts beyond tab/enter on markers and rows, not audited against WCAG.
