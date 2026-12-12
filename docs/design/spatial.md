# Spatial analytics (P06-M02)

_Written 2026-12-12. Status: **approved** by the owner with P06-M02, 2026-12-12 (D-038). The additions to the approved design are listed in §5._

The spatial view at `/sessions/<id>/spatial` shows where a group of athletes spent time, covered ground and ran fast; how far apart they were over time; and the paths of chosen athletes. It works on the whole session, one drill, or a time range chosen in the replay. Definitions, formulas and the accuracy rules are in [`../spatial.md`](../spatial.md).

## Screenshots

From synthetic Simulation Lab runs served by the Docker stack (28 athletes; 10 Hz vest-class devices unless noted).

| | |
|---|---|
| ![Heatmap, 5-yard squares](../screenshots/p06-m02-heatmap.webp) | ![Regions, distance](../screenshots/p06-m02-regions.webp) |
| Desktop 1366 px, default theme: heatmap of time, 5-yard squares, the accuracy rule under the field | Regions: share of distance in each of the 21 regions, with the table |
| ![Routes of three athletes](../screenshots/p06-m02-routes.webp) | ![Spacing over time](../screenshots/p06-m02-spacing.webp) |
| Routes of three athletes in one drill: line pattern, ○ start, ■ end, the ± accuracy band | Spacing and spread over time: width, depth, nearest teammate, centre; summary table |
| ![Watch-class devices: coarser squares, spacing withheld](../screenshots/p06-m02-ipad-dark.webp) | ![Phone, outdoor theme](../screenshots/p06-m02-phone-outdoor.webp) |
| iPad 1194 px, dark: a watch-class session; 5-yard squares are unavailable (with the reason) and spacing is withheld | iPhone, outdoor theme |

## 1. Requirements and where they are

| P06-M02 requirement | Where | Mouse / touch | Keyboard / screen reader |
|---|---|---|---|
| Heatmaps / movement density | **Show: Heatmap** with **Measure: Time / Distance / High-speed distance**. Squares of 5, 10 or 20 yd, lighter = more, share written in the larger ones | Radios | Radios; the field's label summarises; Regions table and athletes table give values |
| Field coverage | Under the field: squares with time in them, of how many; per athlete **Area visited** (squares and sq yd) | — | Text and table |
| Player spacing | **Spacing and spread** card: width, depth, outline area, nearest teammate over time (one panel each), summary table (median, 10–90 %), possible error. Per athlete: median distance to the nearest teammate | Hover reads values | Summary table; hover line is also announced as text |
| Route visualization | **Show: Routes**; up to four athletes chosen with **Show** in the athletes table. Line pattern + label per athlete, ○ start, ■ end, ± accuracy band, gaps left open | Buttons | Buttons (`aria-pressed`), route legend |
| Regional activity | **Show: Regions**: 21 regions (end zones, 20-yard bands, hash-mark thirds) with share; Regions table with time, distance and high-speed distance | Radios | Table |
| Team spatial distribution | **Group** (everyone or a team); centre of the group along and across over time; typical area per athlete ("mostly along left 20 to right 40") | Select | Select, tables |
| Expose measurement limitations | Under the field: the grid rule with the group's worst accuracy; unavailable grids say why; spacing says its possible error or why it is withheld; route bands; per-athlete accuracy, positions left out and coverage; "What these views can and cannot tell you" | — | Text |

## 2. Layout

Top to bottom, as the other analysis pages (team report, observations): header with theme; one paragraph on what the page is; controls in one row (Window, Group, Show, Measure, Squares); a status line (window, time, athletes with positions, version); the field card with its note; the Regions table (in Regions); the Spacing card; the Athletes table in roster order; the limits; links to Replay (same drill or range, with the drawn athletes), Metrics, Team report, Live view.

The view is kept in the URL (`window` or `start`/`end`, `group`, `mode`, `measure`, `grid`, `routes`), so a refresh or a shared link opens the same view.

## 3. Rules

- **The field is the approved field** (D-023, D-028), drawn whole; nothing is drawn finer than the accuracy allows.
- **Sequential, one hue:** heat and region shading use the coverage ink (`--r-cover`) at rising opacity, as the approved live coverage mode (D-029). Values are always written as text too (share in squares and regions; tables).
- **Never colour alone:** routes differ by line pattern and label; the start is ○ and the end ■.
- **No ranking:** athletes are in roster order; nothing is sorted by value.
- **One measure per chart panel**, one shared time axis, a hover line and a text read-out; the same numbers are in the summary table.
- **Unavailable options stay visible and say why** (the 5-yard grid when accuracy does not allow it), as elsewhere (P04-M02).

## 4. Measured

- Response sizes and times: `../spatial.md` §Measured. 5-minute, 28-athlete 10 Hz session: 47 KB gzipped, about 0.7 s on the development container.
- The page itself was checked in headless Chromium only (not on an iPad or Chromebook).

## 5. Design additions for approval

1. A new **Spatial** page and its links (replay, metrics, team report, observations, live view).
2. **Heatmap with an accuracy-limited grid**: 5 / 10 / 20 yd, finer grids unavailable with the reason.
3. **Regions**: 21 regions by 20-yard bands and hash-mark thirds, with shares and a table.
4. **Routes**: up to four athletes, line patterns, ○ start, ■ end, the ± accuracy band.
5. **Spacing and spread over time**: four panels (width, depth, nearest teammate, centre along) and a summary table, or a plain statement of why spacing is withheld.

## 6. Limitations

- Synthetic data only; the accuracy limits (grid, 5 m spacing, 75 % of the group) are assumptions, not validated.
- `hAcc` is used as each device reports it; devices define it differently.
- Over a whole session, routes of 10 Hz devices pile up into a dense scribble (1 m noise is kept, not smoothed); a drill or a replay range is readable.
- On a phone the field is small and the route labels are small; the tables carry the same information.
