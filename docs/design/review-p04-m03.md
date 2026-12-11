# Visual and accessibility review (P04-M03)

_Done 2026-12-11. Status: **approved by the owner 2026-12-11** (P04-M03, D-030)._

This review covers the coaching screens built so far: the live view (`/sessions/<id>`) in its three themes, the device data table (`/sessions/<id>/data`), replay (`/sessions/<id>/replay`), the Simulation Lab (`/lab`) and the start page (`/`). The P02 design previews (`/concepts/…`) are the design record and were not reviewed. Their shared controls received the same fixes.

Every finding below was reproduced in Chromium before it was fixed. The check that found it now runs in the end-to-end suite (`e2e/tests/a11y.spec.ts`).

## Screenshots (Docker stack, 28-athlete synthetic scrimmage, athlete #1 selected)

| Form factor | Size (CSS px) | Theme | Image |
|---|---|---|---|
| Desktop | 1440 × 900 | Light | [p04-m03-desktop-light](../screenshots/p04-m03-desktop-light.webp) |
| Laptop / Chromebook | 1366 × 768 | Dark | [p04-m03-laptop-dark](../screenshots/p04-m03-laptop-dark.webp) |
| iPad landscape | 1194 × 834 | Outdoor | [p04-m03-tablet-landscape-outdoor](../screenshots/p04-m03-tablet-landscape-outdoor.webp) |
| iPad portrait | 834 × 1194 | Light | [p04-m03-tablet-portrait-light](../screenshots/p04-m03-tablet-portrait-light.webp) |
| Phone | 390 × 844 | Dark | [p04-m03-phone-dark](../screenshots/p04-m03-phone-dark.webp) (full page) |

The automated check also takes 65 full-page captures: every screen at every form factor, and the live view in each theme and state. To write them out, set `REVIEW_OUT=<dir>` before running the suite.

## 1. How it was checked

| Check | Tool | Pass rule |
|---|---|---|
| Automated accessibility | axe-core 4.14 via `@axe-core/playwright` (new e2e dev dependency) | No violations of the WCAG 2.0, 2.1 and 2.2 A/AA rules or the axe best-practice rules, at every form factor and theme |
| Touch targets | Bounding boxes of every link, button, input, select and radio | At least 44 × 44 px on the three touch form factors (CLAUDE.md). Exempt: links inside running text (the WCAG 2.5.8 inline exception), and checkboxes inside a larger label |
| Layout | `scrollWidth` against the viewport | The page never scrolls sideways; a wide table scrolls inside its own region |
| Reduced motion | `reducedMotion: "reduce"`, `document.getAnimations()` | No running animations |
| Keyboard efficiency | Playwright keyboard | One tab stop per option group; arrow keys, Home and End choose; unavailable options are skipped |
| Small-screen selection | Playwright touch tap on a 390 px phone | A tap 15 px from a marker selects that athlete |
| Contrast | axe (text); `tokens.test.ts` (field bands, markers, turf: P04-M02) | 4.5:1 for text; 3:1 for field graphics |
| Visual consistency | Screenshots, read by eye | See §3 |

The states checked were:
- the live view with 14 athletes on two teams;
- the same view with one athlete selected and compared, Speed mode, 1 min of history and the field zoomed;
- an ended session with stale and offline markers and the attention strip;
- the data table, replay, the Lab and the start page.

## 2. Problems found and fixed

| # | Problem (where) | Severity | Fix |
|---|---|---|---|
| 1 | Option buttons (theme, mode, history, labels, accuracy, team, attention, others) were 36 px tall, under the 44 px rule. Affected the live view, every form factor. | Serious (touch) | Every option button is 44 px tall (`Segmented`, shared with the previews). |
| 2 | Roster rows and their number buttons were 28–35 px tall on touch screens. | Serious (touch) | On touch screens (`pointer: coarse`) the number button fills the cell and is 44 px tall. With a mouse the roster keeps its density. |
| 3 | Athlete markers on a phone were about 19 px across, so a finger could not hit them reliably. The field is about 360 px wide for 126 yd. | Serious (phone) | A click or tap selects the **nearest** shown athlete within 22 px of screen distance, or the marker's own reach if that is larger. Where markers overlap, the nearer one wins and not the one drawn on top. |
| 4 | Pinch, drag and Ctrl + scroll zoom anchored in the wrong place when the field had bands beside or above it. This happens whenever its box is not the field's shape, for example on a phone or a short laptop screen. | Bug | Screen-to-field conversion now accounts for the centred field (`preserveAspectRatio` "meet"). On phones the field no longer has a minimum height, so it fills its width with no empty bands. |
| 5 | The "Kinetics" home link was 26 px tall, on every screen. | Moderate | 44 px tall. |
| 6 | Footer links and the attention-strip buttons were 36 px. | Moderate | 44 px. |
| 7 | Stale values were shown at 50 % opacity: 3.4:1 in light, 3.9:1 in outdoor, under 4.5:1. Affected the roster, athlete detail and comparison. | Serious (contrast) | Stale values use the secondary text colour at normal weight (7.5:1 or better). "last value, not live" and the status column still say why. |
| 8 | The roster button's accessible name ("#1 Synthetic OL 1 …") did not contain its visible text "1OL", because there was no space between the number and the position. | Serious (speech input) | The visible text is "1 OL", and the name starts "#1 OL …". |
| 9 | The event list was an `<ol role="log">`, so its items were no longer list items. | Serious | A `role="log"` region wraps a plain list. |
| 10 | Scrolling tables (device data, replay, Lab run and team) could not be reached by keyboard. | Serious | Each scroll area is focusable, so arrow keys scroll it. |
| 11 | On a phone, the page scrolled sideways by 70–220 px. Three causes: the comparison table, which had no room for its sparklines; the device and replay tables, whose screen-reader-only text was positioned outside their scroll area; and the single-column grid, which grew to its widest child. | Serious (layout) | The comparison table scrolls in its own labelled region (minimum 600 px). Scroll areas contain their positioned children. The grid column is `minmax(0, 1fr)`. The athlete-detail buttons wrap. |
| 12 | Replay's "−5 s" and "+5 s" buttons were named "Back 5 seconds", which does not match what is shown, so a speech user saying "click minus 5" fails. | Serious (speech input) | The visible text is hidden from assistive technology. A screen-reader text "Back 5 seconds" supplies the name, so it is no longer a mismatched label. |
| 13 | Each option group put every option in the tab order: 26 tab stops between the field and the athlete panel. | Moderate (efficiency) | ARIA radio-group behaviour: only the chosen option is a tab stop. Arrow keys, Home and End move and choose, and skip options that are unavailable. The "Not available now" line still says why. |

**Not found:** running animations (there are none; markers step from sample to sample by design, D-007), missing labels, missing landmarks, heading-order problems, focus traps, or contrast failures on the field.

## 3. Visual consistency

- **Same structure on every screen.** The order is header, then the field, then controls, then panels, in all three themes. The outdoor theme's 2 px borders do not change the layout: no line wraps differently from the light theme at the same size.
- **iPad landscape**, the primary device: the field takes about 70 % of the width, as `docs/design/README.md` §3 requires. The roster rows are taller on touch, so a 28-athlete roster scrolls inside its sticky column.
- **Laptop at 1366 × 768**: the field is capped by height. Controls start below the fold, as before.
- **iPad portrait and phone**: one column. The roster moves below the panels. On a phone the mode and history groups wrap onto two lines.

## 4. Proposed changes that need the owner's approval

These changes are already built:
1. **44 px option buttons everywhere.** Before, they were 36 px. The control rows are now about 8 px taller each.
2. **Taller roster rows on touch screens only.** With a mouse the roster keeps its 35 px rows.
3. **Selection by nearest athlete** within 22 px, replacing selection by hitting the drawn marker.
4. **Stale values in the secondary text colour** instead of faded. The meaning is the same.
5. **Option groups behave as radio groups.** Tab enters a group, and the arrow keys choose within it.
6. **On phones, the comparison table scrolls sideways inside its own box.**

**Not built: a portrait field on phones.** The field drawn lengthwise down a portrait phone, with athletes about 3× larger. This would be a major visual change, so I have not built it. Phones are the third audience after iPad and laptop (`docs/design/README.md` §1), and with the fixes above a phone is usable, with zoom.

## 5. Limitations

- **Browsers:** Chromium only. Not tested in Safari or on a real iPad or iPhone, and not with VoiceOver, NVDA or JAWS. Automated checks find only part of accessibility problems; the rest need people using assistive technology. A screen-reader pass on a real device is still to do.
- **Outdoor readability:** checked by contrast ratio only, not in sunlight.
- **Data:** synthetic only.
- **Screens not reviewed:** the P02 design previews (the design record), and the developer publisher page (`/publish`, for an adult developer only).
- **Long phone pages:** the live view on a phone is a long page, and there is no shortcut to jump from the field to the roster.
