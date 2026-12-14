# Team analytics (P05-M03)

Summaries of a group of athletes, built from stored telemetry only. Code:
- `packages/metrics/src/team.ts`: the analysis, version `p05-m03`.
- `apps/server/src/team.ts`: the API.
- `apps/web/src/components/team/`: the pages `/sessions/<id>/team` (one session) and `/team` (across sessions).

Decision record: D-035.

These rules apply to every part:

- **Every aggregate shows n, the missing count with reasons, and its uncertainty.** n is the number of athletes with a value. The interval appears once there are enough athletes for one.
- **Values measured differently are never combined.** The P05-M02 comparison groups apply: sensor class for movement, heart-rate source for heart rate. A group measured two ways is shown as two splits, each with its own n.
- **Nothing is ranked.** Groups are listed in a fixed order (position groups, then labels) and athletes in roster order. Dots on a chart are identified only on hover. Each chart has a table with the same values. Showing the spread and the uncertainty with every summary follows the advice for presenting monitoring data to coaches [S47]. There are no top lists and no comparison with other teams (design guide §8).
- **Nothing is a medical, injury or fitness assessment.** Heart rate from the simulator is labelled SIMULATED wherever it appears.

## Inputs

The per-athlete window entries of P05-M02 (`historyEntries`): for each device in a session and each window (the whole session and every drill), the P05-M01 metrics with flags and null reasons, data quality, sensor class, team label and position as recorded in that session. Nothing new is stored.

## Groups

| Group by | Key |
|---|---|
| Position group | Backs (QB RB FB HB), Receivers (WR TE), Offensive line (OL C G T), Defensive line (DL DE DT NT), Linebackers (LB ILB OLB MLB), Defensive backs (CB S FS SS DB), Specialists (K P LS). Any other position is its own group; no position is "No position". |
| Team | The team label registered with the device in that session (for example Offense / Defense in a lab scrimmage). |
| Everyone | All athletes in the session. |

The position groups are the live view's position filter groups. They are a football convention chosen for this project, not a published standard.

## Metrics summarised

Distance, high-speed distance, maximum speed, sprints, accelerations, mean and maximum heart rate (P05-M01 definitions, `docs/metrics.md`), and two derived rates:

### Distance per minute — `distance.rate` v0; high-speed distance per minute — `hsr.rate` v0
- **Definition:** distance (or high-speed distance) in the window divided by the *measured* time in the window.
- **Formula:** `total ÷ (coverage × window length / 60)`. **Units:** m/min (shown as yd/min).
- **Required sensors:** as for distance (position or device speed).
- **Sampling requirements:** at least 60 s of measured time (`RATE_MIN_COVERED_S`). Otherwise the value is null with the reason "too little measured data".
- **Why measured time:** a device that dropped out for part of a drill does not look less intense. This assumes the missing time was like the measured time. Below 90 % coverage the value is flagged PARTIAL, like the total.
- **Limitations:** the rate depends on the window length. Peak running intensity is higher over shorter periods, and a whole-period average hides peaks [S42, S43]. Rates of windows of different lengths are therefore compared with care. Published football values (for example NCAA Division II yd/min relative to games [S26]) are not used as references: no high school practice values were found [S27].
- **Tests:** `packages/metrics/src/team.test.ts` (measured time, partial coverage, the 60 s minimum, drills).

Load is not summarised: it needs each athlete's maximum heart rate, which the coach enters per browser (D-031).

## Statistics

- **Median and interquartile range** (Hyndman & Fan type 7: linear interpolation between order statistics). These are used instead of mean ± SD because a few unusual athletes move a mean a lot in a small group. The IQR is shown from 4 values. Below that, only the median and range are shown.
- **95 % interval for the median:** distribution-free, from order statistics [S44, S45]. The interval is `[x(j), x(n−j+1)]` with the largest `j` such that `1 − 2·P(B ≤ j−1) ≥ 0.95`, where `B ~ Binomial(n, ½)`. It assumes nothing about the shape of the distribution, and its actual coverage is shown (for example 96.9 % for n = 6). For n < 6 no such interval exists, and the page says "n < 6: too few for an interval" instead of showing a narrower one.
- **What the interval does not include:** measurement error. Between GPS units, distance differs by about 10 % at 5 Hz [S33] and by 1–2 % at 10 Hz, more for high-speed bands [S46]. A small difference between two groups or sessions can be device noise.
- **Missing values** are counted by reason (no usable position or speed, no heart-rate sensor, too little measured data, …) and never as 0.

## One session (`/sessions/<id>/team`)

- **Participation:** athletes registered, athletes with any movement data, athletes with data for at least 90 % of the window, and the median coverage. Gaps are listed by number with their coverage.
- **Groups:** for the chosen metric and grouping, a strip chart (one dot per athlete, IQR band, median bar, interval bracket) and a table: athletes (n of total), median (IQR), 95 % interval, range, missing with reasons, and flag counts.
- **Every metric, all athletes together:** one row per metric and way of measuring.
- **Drill intensity:** one row per drill in session order: length, athletes with data, distance per minute, high-speed distance per minute and mean heart rate, each as median (IQR). Shorter drills show higher rates at the same effort.

## Across sessions (`/team`)

- **Selection:** a team label (or every athlete), an activity (whole sessions or one drill, by name), a position group, a metric, and the way of measuring.
- **Sessions read:** the 12 newest sessions with that team label (`MAX_TEAM_SESSIONS`). For a drill, its first occurrence in each session is used. The page says how many sessions were read, how many had the activity, and how many older ones were not read.
- **One point per session**, oldest first, per way of measuring (never mixed): median, IQR, 95 % interval and n. No line is fitted and no trend is claimed.
- **Sessions without values stay (#13).** A session in which athletes of the series took part but none has a value keeps its row: n = 0 of the total, the missing count, and no median, interval or range (never a zero). The chart marks it "no values" without a dot. A series with no value in any session is kept the same way (for example a metric the devices cannot measure).
- **Caveats against the previous session with values.** Each point is compared with the previous session of the same series that has at least one value; the table names that session. The point is drawn hollow with "!" and the table says why when:
  - the window length differs by more than 20 % (totals and rates);
  - there are fewer than half as many athletes;
  - fewer than 75 % of the athletes are in common (of the larger of the two sessions);
  - there are too few athletes for an interval;
  - sessions without values lie in between (the comparison skips them, and says how many).
  
  The 20 % and 75 % limits are assumptions, like the P05-M02 limits.
- **Participation:** for each athlete in roster order, in how many of the sessions they had movement data, and in how many with full coverage.

## API

- `GET /v1/sessions/:id/team?vHsr=&vSprint=` returns `{ version, metricsVersion, computedAt, session, windows, params, entries, truncated }`. `entries` has one entry per device and window. Errors: 400 `invalid_session_id`, invalid thresholds (as for the metrics endpoint, including `sprint_below_hsr`); 404 `session_not_found`.
- `GET /v1/team/sessions?team=&activity=` returns `{ version, metricsVersion, computedAt, params, team, teams, activity, activities, sessions, entries, sessionsOmitted }`.
  - `teams` lists every team with its session and athlete counts. A managed team (devices bound to a season's roster) is one group under its stable `teamId`, labelled with its current full name, whatever it was called when each session ran; devices without a roster keep their free-form label (`teamId: null`). Choose a managed team with `teamId=`, a free-form label with `team=` (not both). P08-R01 #110.
  - `entries` holds one window per device of that team in each session read.
  - `sessions` lists each session read, with `found` (whether it had the activity) and `truncated`.
  - Errors: 400 `invalid_team` (over 40 characters, or both `team` and `teamId`), `invalid_team_id` and `invalid_activity`.

Both are computed on request within the P05-M01 sample budget. When a session has more samples than one request reads, its newest samples are left out and the response says so.

## Limitations

- **Teams are labels, not records.** Two sessions belong to the same team when the label matches exactly. Real team rosters, sign-in and consent come with P07.
- **Synthetic data only.** All values shown so far are simulated. Nothing here has been checked against real athletes or devices.
- **The comparisons are descriptive.** A change between sessions can come from different athletes, drills, weather or devices as much as from development. The page says so and suggests no cause.
- **Thresholds are those of P05-M01** (college-derived high-speed and sprint speeds [S14]). No high school values were found.
