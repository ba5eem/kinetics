# Live session — refined design (P02-M03)

_Written 2026-12-11. Status: **approved by the owner on 2026-12-11** (P02-M03, D-023). This is the approved design for the production live screen (P04)._

This is the owner's P02-M02 selection, **A + B**, refined into one screen: Concept A's structure (attention strip, roster tower, detail) around Concept B's rich field, large markers and optional trails. It builds on the approved Direction D guide (`README.md`); where it differs from that guide, the difference is listed in §10 and needs the owner's approval.

- **Working preview:** open any in-progress session → **Design preview**, or `/concepts/<session>/live`. It runs on the real pipeline (phantoms → ingestion API → PostgreSQL → WebSocket). Data in every screenshot is synthetic.
- **Code:** `apps/web/src/components/concepts/LiveRefined.tsx`; pure helpers with tests in `apps/web/src/lib/field-layout.ts`; tokens in `apps/web/src/app/globals.css`, checked by `apps/web/src/lib/tokens.test.ts`.

## Screenshots

iPad = Playwright's "iPad Pro 11" emulation in Chromium (1194 × 834 landscape), not Safari on a real iPad. 22 phantoms with injected faults; athlete #7 selected.

| iPad · light | iPad · outdoor |
|---|---|
| ![](../screenshots/p02-m03-live-ipad-light.webp) | ![](../screenshots/p02-m03-live-ipad-outdoor.webp) |
| **iPad · dark** | **iPad · trails and speed labels on** |
| ![](../screenshots/p02-m03-live-ipad-dark.webp) | ![](../screenshots/p02-m03-live-ipad-light-trails.webp) |
| **Desktop 1440 × 900** | **Chromebook 1366 × 768** |
| ![](../screenshots/p02-m03-live-desktop-light.webp) | ![](../screenshots/p02-m03-live-chromebook-light.webp) |

iPad portrait (single column): [p02-m03-live-ipadportrait-light.webp](../screenshots/p02-m03-live-ipadportrait-light.webp)

## 1. Layout

```
┌ header: Kinetics · session · SYNTHETIC · ● LIVE m:ss · connection · Light/Dark/Outdoor ┐
├──────────────────────────── field column ──────────────────────────┬─ roster ─┤
│ attention strip: "! Needs attention · N" + one chip per athlete     │ # status │
│ ┌ rich field (fills the column width) ──────────────────────────┐   │ mph  60 s│
│ │ markers · selected plate · attention tags · (trails)           │   │ bpm      │
│ └────────────────────────────────────────────────────────────────┘   │ 22 rows  │
│ legend                                                              │ (scrolls │
│ [No trails | Trails 10 s] [Numbers | + Speed] [Everyone | Needs att.]│ inside)  │
│ detail: #, name · big speed · status/HR/accuracy/last seen/rate · 3 min trace │
└─────────────────────────────────────────────────────────────────────┴──────────┘
```

| Width | Columns | Roster | Field share of width (measured) |
|---|---|---|---|
| ≥ 1280 px | field column + roster | 380 px | 71% at 1440 |
| 1024–1279 px (iPad landscape, Chromebook) | field column + roster | 340 px | 68% at 1194, 69% at 1366 |
| < 1024 px (iPad portrait, phone) | one column: strip, field, controls, detail, roster | full width | 96% at 834 |

- The field never drops below 60% of the viewport width at 1024 px and above (README §3 rule 1).
- The field's height is capped at `100dvh − 330 px` (min 240 px). When the cap applies, the drawing keeps its proportions and the surround fills the space.
- The roster is sticky beside the field and scrolls inside itself (max `100dvh − 80 px`).
- On iPad landscape, the header, strip, field, controls and detail fit in 834 px. The links between design previews sit below the fold; they are not part of the design.
- Spacing: 16 px page gutters, 12 px between the column and the roster, 8 px between stacked blocks. Cards: 14 px radius, 1 px border (2 px in Outdoor). Pills: full radius.

## 2. Typography

- **Inter** (variable) for UI text and marker numerals. **IBM Plex Mono** (400, 600 and 700) with tabular figures for every changing number: speeds, clocks, ages, rates, roster values.
- Both fonts are **self-hosted** from npm packages (`@fontsource-variable/inter`, `@fontsource/ibm-plex-mono`, SIL Open Font License 1.1). Next bundles them, so the app never fetches fonts from a third party at run time.

| Use | Size / weight |
|---|---|
| Big live number (detail speed) | 44 px Plex Mono 600 |
| Detail athlete number | 28 px Plex Mono 700 |
| Session title, brand | 17 px Inter 600/700 |
| Roster speed | 15 px Plex Mono 600 |
| Body, controls, roster # | 14 px |
| Labels, legend, roster status | 12–13 px (nothing smaller on iPad) |
| On the field (metres; ≈ 6.9 px per metre on iPad) | marker numeral 2.0 m Inter 800 (≈ 14 px); selected plate 1.45 m Plex Mono 800; tag 1.2 m Inter 800; speed label 1.35 m Plex Mono 700 with a surround-coloured halo |

## 3. Colour

The field is **identical in every theme** (README §4); the P02-M02 dark-field variant is dropped. UI tokens come from README §5. New tokens for this screen:

| Token | Light | Dark | Outdoor | Use |
|---|---|---|---|---|
| `--sel` | `#2563EB` | `#60A5FA` | `#0033CC` | roster selection bar, chip outline |
| `--attn` | `#C2410C` | `#FB923C` | `#A12A00` | "needs attention" text and roster bar |
| `--r-sel` | `#FFFFFF` | same | same | selection ring on the field |
| `--r-plate-bg` / `--r-plate-fg` | `#FFFFFF` / `#0A0A0A` | same | same | selected athlete's broadcast plate |
| `--r-attn` | `#FDBA74` | same | same | dashed outline and numeral of a stale, offline or no-fix marker |
| `--r-acc` | `#FACC15` | same | same | position-accuracy ring |
| `--trail` | `#FACC15` | same | `#FFE500` | trails |

**Measured contrast** (WCAG ratio, computed from the stylesheet on 2026-12-11; enforced by `tokens.test.ts` — text ≥ 4.5:1, ≥ 7:1 in Outdoor; meaningful graphics ≥ 3:1):

| Pair | Light | Dark | Outdoor |
|---|---|---|---|
| text on surface | 17.7 | 16.0 | 21.0 |
| secondary text on surface | 7.6 | 8.1 | 17.4 |
| live (up) on surface | 5.5 | 9.2 | 7.7 |
| attention on surface | 5.2 | 7.8 | 7.4 |
| warning text on warning fill | 6.4 | 9.6 | 8.6 |
| selection on surface | 5.2 | 6.9 | 9.0 |
| marker numeral on marker | 19.8 | 19.8 | 19.8 |
| plate text on plate | 19.8 | 19.8 | 19.8 |
| marker ring on turf | 6.4 | 6.4 | 6.4 |
| attention outline on turf | 3.8 | 3.8 | 3.8 |
| accuracy ring on turf | 4.2 | 4.2 | 4.2 |
| trail on turf | 4.2 | 4.2 | 5.0 |

## 4. The field

Drawing follows README §4 (turf, 5-yard lines, high-school hash marks, yard numbers, end zones), with these rules for athletes:

- **Marker:** 1.9 m radius, black fill, white ring, white Inter numeral. An invisible 3.2 m touch target (≈ 44 px on an iPad field) surrounds each marker.
- **State by shape, glyph and text, not colour alone:** live = filled; stale, offline or no fix = hollow, dashed `--r-attn` outline and numeral, plus a tag with the reason ("offline", "stale 12 s", "no position fix"). A last-known position is never drawn as live.
- **Selected athlete:** a white ring, a dashed yellow ring at the real reported accuracy radius (for example ±3.0 m, drawn only while live), and a plate `#7 · 6.2 MPH` (or `#7 · offline`).
- **Draw order:** live athletes, then those needing attention, then the selected one on top.
- **Labels never overlap.** One label per athlete, placed in priority order: selected plate, attention tags, then speed labels (when "+ Speed" is on). Each label tries below, above, right, then left of its marker, and never covers a marker, another label or a painted yard number. A label with no free spot is left out, and the legend says how many ("2 labels hidden where athletes overlap — see the roster"). Markers themselves can still overlap when athletes stand together; the roster always lists everyone.
- **Not drawn:** an athlete with no position yet, or with a position outside the drawn area, appears in an edge chip on the field: "◀ Not on the field: #19 no position yet".
- **Trails:** off by default. When on, they show the last 10 s of *received* positions as straight segments (nothing interpolated or smoothed), fading from 95% to 25% opacity with age. A missing position or a gap of more than 3 s breaks the trail. The legend says "not a prediction".
- **Field controls** sit below the field, never on it (README §3 rule 3): Trails (No trails / Trails 10 s), Marker labels (Numbers / + Speed), Show (Everyone / Needs attention, which dims everyone else to 30%).

## 5. Navigation and interaction

- **Selecting an athlete** works from a field marker, a roster row or an attention chip. All three stay in sync. Tapping the selection again, the ✕ on the detail card, or **Escape** clears it.
- **Keyboard:** Tab reaches the attention chips, the field controls, the roster's athlete buttons and the detail close button. In the roster, **↑ / ↓** move the selection and focus. Field markers are pointer targets only. The roster is the keyboard and screen-reader path to the same data (README §9).
- **Header:** brand, session name, SYNTHETIC (or DEVELOPER TEST) chip, preview label, `● LIVE m:ss` elapsed since the session started (or `ENDED hh:mm:ss`), connection state, theme switch. The per-state counts were removed from the header; the attention strip carries that information with names.
- **Theme:** `?theme=` overrides, then the device's saved choice, then system settings (`prefers-contrast: more` → Outdoor, `prefers-color-scheme: dark` → Dark).

## 6. Charts

- **Roster speed line:** last 60 s, shared 0–18 mph (0–8 m/s) scale for every athlete, 1.5 px line, stretches to the column width, baseline in the border colour. Greyed for athletes needing attention.
- **Detail trace:** last 3 min, same scale, 44 px tall.
- **Gaps:** a missing value or more than 3 s without a sample breaks the line. Nothing is bridged or smoothed. History starts when the page opens.
- **No** area fills, gradients, rank numbers, averages or targets. Comparing an athlete with their own history (README §5 "▲ vs own average") needs a defined metric in `docs/metrics.md` first; it is not in this preview.

## 7. Detail card

`#7 · Synthetic athlete 07` · speed (44 px) · Status · Heart rate ("— no sensor" / "— no reading" / "86 bpm") · Position (accuracy, or "no fix") · Last seen (age) · **Received** rate (1 / median interval of the last 30 samples received, for example "1.0 Hz"; this is what reached the page, not the sensor's sampling rate, D-007) · 3-minute speed trace · close.

## 8. Motion

- Positions **step** from sample to sample. There are no transitions on markers, numbers or lines (D-007).
- Nothing animates on its own. The only change over time is new data arriving and the trails' age fade.
- With `prefers-reduced-motion` nothing changes, because nothing is animated.

## 9. Accessibility

- Every control is a real button or radio group with a visible 3 px focus ring. Theme and toggles use `role="radiogroup"` / `role="radio"`; roster athlete buttons use `aria-pressed`.
- The field SVG is `role="img"` with a summary label that is rebuilt with the data, for example "Field. 22 of 22 athletes drawn. Needs attention: #22 offline. The roster lists every athlete with the same values."
- The roster has a caption that explains its columns and the arrow keys. The connection state is `aria-live="polite"`.
- Text contrast is checked automatically (§3). Not done yet: a screen-reader pass with VoiceOver on a real iPad, and a full WCAG audit.

## 10. Differences from the approved Direction D guide (need owner approval)

1. **The athlete list is a roster tower on the right, not a horizontal strip along the bottom** (README §3 rule 2). This is from Concept A. It shows all 22 athletes without sideways scrolling and keeps the field at 68–71% of the width.
2. **The detail card sits under the field** instead of in a right-hand rail, and "Biggest changes" is left out until a metric for it is defined.
3. **Roster rows are about 33 px tall**, below the 44 pt touch guideline (README §9), so that 22 athletes fit on an iPad. Each row is full-width (≥ 300 px) and the whole row is the tap target. The alternative is 44 px rows that scroll.
4. **Trails are off by default** (README §4 says they are toggleable, without a default).
5. **The P02-M02 dark-theme field colours are dropped**, so the field is identical in all themes, as README §4 already requires.

## 11. Limitations of this preview

- **Devices and conditions:** Chromium emulation only; no Safari, no real iPad, no sunlight test.
- **Data:** synthetic data only, and history starts when the page opens.
- **Validation:** no coach has used it.
- **Chromebook (1366 × 768):** the page scrolls by about 70 px to reach the bottom of the detail card.
- **Overlapping athletes:** markers still overlap when athletes stand together; only labels are kept apart.
- **Not designed yet:** offense/defense marker styles, drill zoom, the mini-map, line of scrimmage and target lines (README §4). They need roster roles and drill set-up that the data model does not have yet.
- **Performance:** rendering has not been measured on older iPads or low-end Chromebooks.

## 12. Addition in P03-M03: simulated heart rate

P03-M03 requires that simulated physiology is visibly identified. Two small additions keep the approved layout:

- **A "sim" tag after every simulated heart-rate value**, in the roster and the detail card. It is small uppercase text in the secondary colour, so it does not rely on colour, and it has a screen-reader description. The roster's bpm column was widened from 48 to 72 px to fit it; the speed sparkline column absorbs the difference.
- **A one-line SIMULATED HEART RATE notice under the header** whenever a synthetic session has heart-rate devices. It states that the values are simulated, unvalidated, and not for medical, clinical or safety decisions.

Screenshot: `docs/screenshots/p03-m03-live-refined-hr.webp`. Specification: `docs/physiology.md` §1.

