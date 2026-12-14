# Individual athlete analysis (P05-M02)

One athlete's history across sessions, built only from stored telemetry. Code: `packages/metrics/src/athlete.ts` (analysis, version `p05-m02`), `apps/server/src/athletes.ts` (API), `apps/web/src/components/athlete/` (page `/athletes/<id>`).

The rule behind every part of this page: **an athlete is compared only with their own history, and only like with like.** No other athlete is shown, ranked or used as a reference (design guide §8). Nothing here is a medical, injury or fitness assessment.

## Who is "the athlete"

The opaque `athleteId` that a device is bound to in each session (`session_device.athlete_id`). It is the only link between sessions. Labels, markers, teams and positions are taken from each session as recorded then and can change between sessions. Real athlete records, consent and identity belong to P07. Until then this works on synthetic data only.

**Synthetic athletes (P08-R01, audit #272).** A Simulation Lab team member has a stable id (`mbr_…`, assigned when the member is created, kept through renaming, renumbering and reordering, migration 016); runs cast from the team record that member as `syn-m-<id>`, so the same virtual player builds one history across runs, and two teams with the same numbers and positions never share one. Other Lab athletes (no team, a filler for a position the team lacks, or a team saved before ids existed) are scoped to the run's lineage: `syn-<lineage>-NN`, where a new run starts a lineage and its reproductions keep it (a run made before lineages gives its reproductions its own run id). Runs recorded before this fix keep the ids they stored (`syn-athlete-NN`), so their histories may still join unrelated synthetic squads; that cannot be corrected after the fact. The command-line phantom squad still uses `syn-athlete-NN`.

## History entries

For each session the athlete took part in (newest first, at most 50), and each window of that session (the whole session and every drill), the P05-M01 metrics are computed on request from the stored samples of that athlete's device. Each entry carries:

- the session, the window and the device;
- the athlete's label, marker, team and position as recorded in that session;
- the window length;
- the data quality (coverage, gaps, rate, heart-rate source);
- the **sensor class** (below);
- the maximum heart rate used, if the coach entered one;
- `truncated`, when the session had more samples than one request reads.

Nothing is stored. Every value can be traced to the session and device it came from, and the page links each one to that session's metrics and timeline.

**Lab runs (fixed in this milestone).** A Simulation Lab run stores samples with simulated device time that starts at the run's simulated start, before the session's wall-clock start. The whole-session window of a lab run now uses that data timeline: `[sim_start, sim_start + duration]`, open while the run is running or paused. Since P08-R01 (audit #271) it ends where the simulation actually got, the same in history, metrics, team, observations, spatial and plays: an ended run at its recorded elapsed simulated time (a run stopped early is shorter than planned, so quality denominators match its drill), an active run at its simulated clock now (frozen while paused). Without either (a run this process does not hold, or an older ended run without a recorded time), conservatively at the last stored sample, never past the planned end. Before this fix, lab sessions had empty whole-session metrics in P05-M01. The fix applies to the session metrics endpoint too, and is covered by a regression test in `apps/server/test/lab.test.ts`.

## Sensor class

How movement was measured. It is the grouping key for every movement metric:

| Part | Values | Why |
|---|---|---|
| Data kind | synthetic / measured | Simulated and measured values are never combined or compared. |
| Position input | GNSS (geographic) / field coordinates / none | Different error models. |
| Sampling rate band | 20, 10, 5, 1 Hz, or below 1 Hz | Short efforts (sprints, peak speed) depend on the rate. |
| Speed source | device / positions / mixed | Device (Doppler) speed and position-derived speed differ. |

Example label: "Synthetic · GNSS · about 10 Hz · device speed".

**The speed source is the one the metrics actually used in each window** (`quality.speedSource`), not what the device advertises (P08-R01, audit #11). A speed-capable device that sent positions without speed for a while gives position-derived speed in that window, so the window is in the "speed from positions" class; a window that used both is in its own "device and position speed mixed" class. Windows without movement data fall back to the device's declared capability, so they are still listed with it. Because classes are per window, a drill can be in a different class from its whole session; the device-class menu lists such drill-only classes too. Records, trends, comparisons, own-history-by-position and team splits all use this per-window class, so conflicting sources are never pooled.

The rate is **observed**: the median interval between this device's samples in this session. It is not the registered `expectedIntervalS`, because that is the *transmission* interval. A watch that samples at 1 Hz and sends a batch every 5 s registers 5 s.

The P05-M01 gap rule still uses the registered interval. That is unchanged and documented in `docs/metrics.md`.

Heart-rate metrics are grouped by data kind and heart-rate source (simulated, measured or mixed), not by movement sensor. HR load is also grouped by the maximum heart rate used.

## Comparing two windows (`compareMetric`)

For each metric, the result is one of three verdicts:

- **comparable**;
- **compare with care**, with the reasons;
- **not comparable**, with the reasons that block it.

The page shows the verdict as a glyph (✓, !, ✕) and in words, never by colour alone.

| Reason | Effect | When |
|---|---|---|
| `data_kind` | blocks | One side synthetic, the other measured. |
| `sensor` | blocks | Movement metric, different sensor classes. |
| `hr_source` | blocks | HR metric, different heart-rate sources, or a mixed source. |
| `hr_max` | blocks | HR load computed with different maximum heart rates. |
| `unknown` | blocks | A value is missing (null). It is never treated as 0. |
| `whole_session` | care | Both are whole sessions; their contents may differ. |
| `different_activity` | care | Different drills, or a drill against a whole session. |
| `duration` | care | Totals only (distance, counts, load): window lengths differ by more than 20 %. |
| `coverage` | care | Coverage below 90 % on either side. |
| `low_rate` | care | Movement metric flagged `low_rate` (fewer than 5 samples a second). |
| `mixed_speed_source` | care | Movement metric where a window mixed device and position speed (both sides are then in the "mixed" class, but not necessarily in the same proportions). |

Drills are matched by label, ignoring case and spacing. The 20 % and 90 % limits are **assumptions** chosen for this milestone, not published values.

## Over time and "vs own median"

The trend shows one metric for one comparison group and one activity: the whole sessions, or one drill. Points are evenly spaced, oldest left, and no trend line is fitted. Unknown values are listed, not plotted.

The latest value is shown against the **median of up to 4 earlier values from the same trend**. It is a reference, not a norm:

- ▲ means above the athlete's own median and ▼ means below. The up/down colours follow the approved D5 report pattern, and the glyph is always shown.
- With no earlier value, the page says "first comparable session".

There is no "better" or "worse": for some metrics (rest time, HR) a higher value is not an improvement.

## Personal records

These are the best values recorded **in whole sessions within one comparison group**:

- maximum speed (held 1 s)
- fastest sprint (peak)
- longest sprint
- most distance
- most high-speed distance
- most sprints
- most accelerations
- highest heart rate

Ties go to the earlier session. A record from one kind of device is never shown against another kind of device. Records carry the metric's flags, for example "from position, accuracy unknown". A record is a measurement, not a judgement.

## Sprint comparison

This lists every sprint detected (P05-M01 sprint definition) in whole sessions with the selected sensor class. Sprints can be sorted by date, peak speed, duration or distance, and the fastest is marked "FASTEST" in text. Detection depends on the sampling rate, so sprints from other devices are not mixed in.

## Recovery measurements

This lists the heart-rate recovery values (HRR60s, P05-M01 definition) for every window where heart rate was recorded, with the reason when a value is missing. It inherits that definition's conditions: the athlete must be resting for 60 s after the window, the value has about 25 % typical error, and the confounders are stated. It is a measurement, not a fitness or health score.

## By position played

This shows the athlete's **own** medians, grouped by the position recorded for each session, for one sensor class and activity. It covers movement metrics only.

It is not a comparison with other players at that position. Peer and group comparisons are the subject of P05-M03, under the same guardrails.

## Session timeline

This shows speed and heart rate for one session of this athlete, with:

- drills shaded;
- sprints marked at their peak;
- coach marks for this device or for no device.

Speed uses the series the metrics use (device speed first, accuracy-gated). Values are averaged into buckets of the observed sampling interval or longer, so that at most 1200 points are drawn. A gap in the data breaks the line. Speed and heart rate are in two panels, never on a shared or dual axis. A table alternative is provided.

## API

- `GET /v1/athletes`: athletes seen in stored sessions, with:
  - the latest label and marker;
  - positions;
  - session count;
  - first and last session;
  - whether their data is synthetic, measured or mixed.
- `GET /v1/athletes/:id/history?hrMax=&vHsr=&vSprint=`: history entries, parameters and versions.
  - 400: `invalid_athlete_id`, `invalid_hr_max` (100–240), `invalid_vHsr` / `invalid_vSprint`, `sprint_below_hsr`.
  - 404: `athlete_not_found`.
- `GET /v1/athletes/:id/sessions/:sessionId/timeline`: the timeline above, the windows, events and sprints.
  - 400: `invalid_id`.
  - 404: `session_not_found`, `athlete_not_in_session`.

## Limitations

- The 20 % duration and 90 % coverage limits, the rate bands and "median of 4 earlier values" are assumptions, not validated against real athletes.
- Whole sessions are compared only "with care". Training content is known only from drill labels, so two drills with the same label can still differ.
- Conditions such as weather, surface, temperature and fatigue are not recorded. They are not part of the verdict, and the page's notes say so.
- History is computed on request. The 50 most recent sessions are read, with a sample budget; a truncated session is marked. Performance has been measured only on synthetic data: one athlete, 5 lab sessions, about 0.24 s locally.
- All data so far is synthetic. Nothing here shows real-world validity.
