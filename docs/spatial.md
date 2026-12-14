# Spatial analytics (P06-M02)

Status: **implemented in P06-M02, awaiting owner approval** (definitions version `p06-m02`, D-038). Code: `packages/metrics/src/spatial.ts`; API: `GET /v1/sessions/:id/spatial` (`telemetry-schema.md` §6g); screen: `/sessions/:id/spatial` (`design/spatial.md`). Tests: `packages/metrics/src/spatial.test.ts`, `apps/server/test/api.test.ts` ("spatial analytics"), `apps/web/src/lib/spatial-view.test.ts`, `e2e/tests/spatial.spec.ts`.

The rules in [`metrics.md`](metrics.md) apply: SI units inside (m, s, m², m/s), yards and mph only on screen; unknown is `null`, never 0; computed on request from stored telemetry; nothing here is a medical, injury or tactical-quality judgement. Nothing recognises formations or plays.

## What "where accuracy permits" means here

Positions come from the athletes' devices. A consumer GNSS position is typically good to a few metres outdoors and can drift [S34]; dedicated 10 Hz trackers do better but are not exact either [S1][S3]. Three rules follow, all applied automatically and all stated on screen:

| Rule | Limit | Basis |
|---|---|---|
| Positions worse than `maxAccuracyM` are left out and counted | 10 m (the P05-M01 value) | Assumption, as for metrics |
| **Heatmap squares are never narrower than the worst typical accuracy in the group**: the finest grid of 5, 10 or 20 yd whose side is at least the largest per-athlete median `hAcc` of the positions the squares rest on (the ends of the counted intervals, `areaHAcc`). The median is compared at full precision (only floating-point error is allowed), never after rounding for display (P08-R01, audit #37). When any athlete's accuracy is mostly not reported, 5-yard squares are not offered | 5 yd = 4.572 m, 10 yd = 9.144 m (a median of 4.573 m gets 10-yard squares) | **Assumption.** A square narrower than the error radius would mostly show where the error put the athlete. The coach can choose a coarser grid, never a finer one |
| **Spacing is withheld** when any athlete's median `hAcc` of the fixes used as snapshots (`trackHAcc`) is worse than `spacingMaxAccuracyM`, or unknown. Exactly 5 m is allowed; 5.004 m is not (full precision, audit #37). Otherwise every distance between athletes is shown with its possible error: the sum of the two worst of those median accuracies, rounded up to the centimetre | 5 m | **Assumption.** A distance between two athletes carries both errors; at 5 m each it can be off by about 10 m (11 yd), which is already large next to typical spacing |
| **Routes** are drawn with a band as wide as the athlete's median accuracy (± `hAcc`) | — | Shows the uncertainty instead of hiding it |

`hAcc` is what each device reports. Devices differ in how they define it (often a radius holding about 68 % of fixes); it is used as reported, not converted. Simulated devices report about 2.8 m (10 Hz vest class), 6.4 m (phone class) and 7.8 m (watch class), so in the Simulation Lab a vest session gets 5-yard squares and spacing, and a watch session gets 10-yard squares and no spacing.

## Input preparation

As for metrics (`series.ts`): sorted by device time, duplicates dropped, accuracy gating, and the gap rule `max(2 s, 3 × expected interval)`. Only samples with a position are used. The gap rule is applied to consecutive positions alone: samples that carry only a speed never join two runs of positions (P08-R01, audit #33). An **interval** is two consecutive used positions no further apart than the gap rule, clipped exactly to the window. Each interval counts at one **location**: the point on the straight line between its ends at the middle time of its admitted (clipped) part (P08-R01, audit #36: before, the midpoint of the unclipped ends was used, so 0.4 s admitted at x = 11.4 m counted in the end zone at x = 9 m). Time, distance, high-speed distance, squares, regions, the centroid and the 10–90 % ranges all use that location. An interval counts even when both its ends lie just outside the window (a short range between two fixes, audit #42); it never invents a position inside the window for routes or snapshots. Nothing is interpolated across a gap: a gap adds no time, distance or path.

**Covered time and accuracy of the area values (audit #42):** `quality.coveredS` is the admitted time of all counted intervals, on and off the field; `quality.positions` counts only stored positions inside the window, so a range between two fixes can have covered time and no positions. `areaHAcc` is the accuracy (median, unknown count, n) of the positions that are ends of counted intervals, each once; the grid rule uses it, and an athlete takes part in the heatmap, regions and grid rule when it has a counted interval.

## Definitions

### Time on and off the field — `onFieldS`, `offFieldS`
- Σ admitted interval durations whose location is on the playing surface (end zones included), and off it (sideline, team area). Units: s.
- Limitation: an athlete standing on a sideline with a 3 m error can be counted on or off the field.

### Time, distance and high-speed distance per square and per region — `cells`, `regions`
- **Time:** Σ interval durations in the square (region).
- **Distance:** Σ duration × the mean of the speeds at the interval's ends (linear between them, as the P05-M01 distance), placed in the square of the interval's location. Speed is the device's own (GNSS Doppler) speed or, when it is missing, the central difference of positions over ±0.5 s within the same unbroken run of positions (`series.ts`), never across a missing-position stretch. Position noise therefore adds no distance. Intervals with no speed at either end add time but no distance (`noSpeedS`).
- **High-speed distance:** the same, for intervals whose mean speed is at or above `vHsr` (default 16.1 km/h, the P05-M01 value; not validated for high school).
- **Squares:** 5-yard squares aligned with the yard lines, 24 along × 11 across (the last row is 3⅓ yd). 10- and 20-yard squares are exact unions of them.
- **Regions (21):** seven bands along the field (each end zone; goal line to 20; 20 to 40; between the 40s; 40 to 20; 20 to goal line) × three across, divided by the high-school hash marks (53 ft 4 in from each sideline, so exact thirds). Regions are wide enough (≥ 16 m) for every device the accuracy gate lets through.
- **Group values** (heatmap, regions): sums over the athletes in the group. Shares are of the group's total.
- **Precision:** per-square, per-region and athlete times are exact to the millisecond (device times are whole milliseconds) and distances are carried to the millimetre, so square, region and athlete totals agree; values are rounded only for display (P08-R01, audit #34; before, each square was rounded to 0.1 s and 0.1 m and twenty squares could add up to 16 s for a 15 s track).
- Limitation: distance placed in squares is on-field distance from positions with a known interval; it can be a little lower than the metrics distance, which also counts samples that have speed but no position.

### Field coverage — `visitedArea`
- Squares (of the chosen grid) with any time in them (any positive, unrounded duration, however short), and their area (m², shown in square yards; squares in the last row are smaller).
- Depends on the grid: always read it with the grid size, which is shown with it. A noisy device visits more squares than a precise one for the same movement.

### Typical area — `centroid`, `rangeX`, `rangeY`
- Time-weighted mean position on the field, and the 10th and 90th time-weighted percentiles along (x) and across (y). Shown as "Mostly along: left 20 to right 40" (yard lines from the left goal line).
- The 10–90 % range ignores the briefest excursions, so one noisy fix does not widen it.

### Snapshots — `track`
- One position per `stepS` (1 s) from the window start: the stored used position nearest that time, within half a step; `null` otherwise. Never interpolated. Only positions inside the window are candidates, from its start up to and including its end (the last step is at the end, and a fix stamped exactly then is used for it). The samples read a few seconds either side of the window (for speeds at its edges) never become snapshots (P08-R01, audit #35).
- `trackHAcc`: the median reported accuracy of the fixes used as snapshots, how many had none, and how many there are. Spacing rests on these fixes, so its accuracy rule and possible error use them.
- An athlete with no used position in the window gets an empty `track` (`[]`), not one `null` per step. Work budget (P08-R01, audit #43): snapshots for the window, counted as steps × athletes with a position in it, must be at most 1 296 000 (6 h of 1 s steps for 60 athletes; an **assumption**, not a measured limit). The check applies to every window (the whole session, a drill, a range) before any track is built. A window over it is refused as a whole with 422 `window_too_large` (`steps`, `athletes`, `maxAthleteSteps`, `maxSpanS`, `message`); the app tells the coach to choose a shorter range in the replay. Nothing is cut short silently.

### Spacing and spread of a group — `groupSpacing`
- A snapshot counts when at least 3 athletes **and** at least 75 % of the group (athletes with any position in the window) have an on-field position at it (75 % as in D-035).
- Per counted snapshot: **width** = max y − min y; **depth** = max x − min x; **outline area** = area of the convex hull (monotone chain, shoelace), m²; **nearest athlete** = the median over athletes of the distance to the nearest other athlete in the group; it is called **nearest teammate** only when every athlete of the group has the same known team (`nearestOf: "teammate"`). In a mixed group (Everyone with two teams) or one with unassigned athletes the nearest may be an opponent or of unknown team, so it is labelled nearest athlete everywhere (chart, tooltip, summary, athlete table) (P08-R01, audit #40); **centre** = mean position.
- Summary over counted snapshots: median and 10th–90th percentiles (linear interpolation between order statistics). Per athlete: median distance to the nearest other athlete of the group (teammate when `nearestOf` is "teammate"). Computed in one pass: each athlete's distances are appended in place and the medians taken after the scan, so the cost is linear in the number of snapshots (audit #41: the earlier copy per snapshot was quadratic, about 1.4 s for 22 athletes × 7,200 snapshots on the test machine).
- Possible error of a distance between two athletes: up to the sum of the two worst median accuracies in the group (`uncertaintyM`), shown with every spacing value.
- Withheld (with the reason shown) for fewer than 3 athletes, accuracy worse than 5 m, or accuracy not reported (both judged on the fixes used as snapshots, `trackHAcc`).
- Limitations: positions within one snapshot can differ in time by up to half a second (at 7 m/s, about 3.5 m); only athletes with devices are in the group, so it says nothing about opponents or anyone untracked.

### Routes — `route`
- Each run of used positions without a gap, simplified with Douglas–Peucker so that no stored position is further than `routeToleranceM` (0.25 m) from the drawn line. Distances are measured to the finite segment between kept points (clamped projection), not to the infinite line through them, so a turn back along the same line (an out-and-back, an overshoot) is kept (P08-R01, audit #32). Points are sent rounded to 1 cm, so the simplification uses 0.25 m − 0.71 cm to keep the guarantee after rounding. Returned only for the athletes asked for (at most 4): routes are most of the data.
- Drawn with ○ at the start, ■ at the end, a line pattern per athlete (solid, dashed, dotted, dash-dot) and the ± accuracy band. A gap ends the line; the next run starts a new one.

## Measured (2026-12-12, development container, local database)
| Session | Response (gzip) | Time |
|---|---|---|
| Lab, 28 vests at 10 Hz, 4:50 | 47 KB (58 KB with one route) | 0.6–0.7 s |
| Lab, 28 vests at 10 Hz, 12 min | 104 KB (130 KB with one route) | 1.5–1.7 s |

Without the `routes` parameter a 5-minute response would carry every athlete's route: 344 KB gzipped (1.1 MB uncompressed), most of it route points, because 1 m position noise at 10 Hz leaves little to simplify at 25 cm. Hence routes on request.

## Not done (and why)
- **Smoothing of routes or positions:** would hide the measurement error the band is meant to show.
- **Formation or play recognition, "correct position" judgements, opponent or ball positions:** not in the data (P06-M04 compares planned and recorded movement, where accuracy permits).
- **Heatmaps across sessions:** a later milestone (P09-M02 longitudinal development) can add them.
