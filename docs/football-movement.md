# Football movement scenarios (P03-M02)

_Written 2026-12-11. Sources checked 2026-12-11._

P03-M02 gives phantom athletes **synthetic** American-football movement: warm-ups, conditioning, receiver routes, 7-on-7 passing, a defensive coverage drill and an 11-on-11 scrimmage. Each scenario is simulated once, deterministically from the seed. Its ground-truth motion then feeds the P03-M01 device model (`docs/simulator.md`), and the device sends it through the **production ingestion API**, like any real device.

- **Code:** `packages/simulator/src/football/`
  - `world.ts`: the movement model;
  - `params.ts`: the sourced parameters and the assumptions;
  - `geometry.ts`: field and NFHS geometry;
  - `plays.ts`: formations, coverages and routes;
  - `scenarios.ts`: the six drills;
  - `index.ts`: `buildScenario`.
- **Tests:**
  - `football/football.test.ts` (44 unit tests);
  - `e2e/tests/football.spec.ts` (each scenario through the real API and PostgreSQL).

> **What this is not.** It is not a football game and has no contact, tackling, ball physics, play-calling intelligence or score. Its movement comes from published ranges for groups of college players; it does not describe any real athlete. Nothing here is validated against tracking data of real players. Every athlete is labelled "Synthetic …", and every sample is stored with `synthetic: true`.

## Contents
1. Field and rules
2. The movement model
3. Play and rest timing
4. Formations, routes and coverages
5. The scenarios
6. Tests and measured results
7. Limitations
8. Sources

## 1. Field and rules

From the NFHS 2021 football rules book:
- Field 360 × 160 ft, including 10-yard end zones.
- Hash marks 53 ft 4 in (16.256 m) in from each sideline.
- 11 players a side.
- 2-14-1: at least five offensive players on the line of scrimmage. 7-2-5a: at most four backs.
- 3-6-1a: the play clock is 40 s after a normal down and 25 s otherwise.
- 3-7-1: substitutes may enter between downs.

The internal field frame is unchanged: +x along the length, from 0 to 109.728 m, end zones included; +y across the width, from 0 to 48.768 m. The offense moves toward +x. The team area (bench) is drawn at y = −3 m. That position is an illustrative assumption; the rules place the team box behind the sideline.

The scrimmage checks these rules at every snap (tested): 11 per side, ≥ 5 on the line, ≤ 4 backs, offense behind the ball, defense beyond it, everyone on the field.

## 2. The movement model

Each athlete is a point mass, stepped every `DT` = 0.05 s (20 Hz, the fastest device rate).

**Acceleration from rest** follows the mono-exponential sprint model (Samozino et al. 2016, eq. 1 and 3):

- v(t) = vmax · (1 − e^(−t/τ))
- x(t) = vmax · (t + τ · e^(−t/τ)) − vmax · τ
- At speed v, the available forward acceleration is (vmax − v) / τ. Its maximum, at v = 0, is F0 = vmax / τ (in N/kg, which equals m/s²).

**Individual athletes** are drawn from the horizontal force–velocity profiles of collegiate players by position group (Hill et al. 2024; 81 players in the abstract, group sizes 27, 21 and 30):

| Group | Positions here | V0 (m/s) | F0 (N/kg) |
|---|---|---|---|
| Big | OL, DL | 8.6 ± 1.0 | 5.5 ± 1.3 |
| Big skill | LB, TE, RB, FB | 9.1 ± 0.9 | 6.6 ± 1.5 |
| Skill | QB, WR, CB, S | 9.3 ± 0.9 | 6.8 ± 1.1 |

- vmax = V0 and τ = V0 / F0. FB is placed in "big skill"; the paper does not list fullbacks.
- Values are drawn within ±1.5 SD of the mean (**assumption**, to keep out implausible extremes).
- **Ceiling:** no athlete exceeds 10.39 m/s (23.24 mph), the fastest ball-carrier speed in NFL Next Gen Stats for 2016.
- Hill et al. filmed sprints on an iPad with marker sticks every 5 m up to 30 m, so these are field estimates, not lab measurements.
- **Collegiate values are used for high school players**, who are probably slower on average. We found no open high school force–velocity data. McKay 2020 (high school 40-yard times) is paywalled and was not read.

**Braking, turning and steering:**

| Parameter | Value | Source |
|---|---|---|
| Maximum deceleration dmax | 4–6 m/s² per athlete | **Assumption**; no verifiable football source found |
| Maximum lateral (turning) acceleration | 3.5–5 m/s² per athlete | **Assumption** |
| Planned stop | uses 0.6 × dmax, so speed ≤ √(2 · 0.6 · dmax · distance) | **Assumption** (athletes do not brake at their limit to stop at a cone) |
| Reaction delay | 0.3–0.5 s | **Assumption**, for defenders reacting to a receiver, a throw or a hand-off |
| Ball speed | 15 m/s | **Assumption**, used only to time the catch |
| Walk | 1.4 m/s | Murtagh et al. 2021: usual walking 1.31 m/s, medium 1.47 m/s |
| Jog | 3.0 m/s (10.8 km/h) | **Assumption**, inside Wellman et al.'s moderate band (10.1–16 km/h) |

Every step, the athlete's velocity moves toward the velocity its current order wants:
- Speed along the direction of travel rises by at most (vmax − v)/τ · DT and falls by at most dmax · DT.
- The change across the direction of travel is limited by the lateral acceleration.
- Near a sideline or end line the athlete brakes in time: it keeps the speed at which it can still stop 1 m before the line.

**Orders** are `go` (to a point, at a speed, stopping or not), `wait` and `chase`. `chase` follows another athlete after a reaction delay, aiming at where that athlete will be. It can keep an offset, such as a cushion that closes over time.

**Two Wellman et al. 2016 bands** are used for checks, not for driving the model:
- Speed bands: low 0–10, moderate 10.1–16, high 16.1–23, sprint > 23 km/h.
- Acceleration bands: moderate 1.5–2.5, high 2.6–3.5, maximal > 3.5 m/s².

Wellman et al. report that average maximum speed is higher for WR, RB and QB than for TE and OL, and highest on defense for DBs. Their table values were not in the copy we read, so we compare only the order, not the numbers.

## 3. Play and rest timing

| Source | Level | Play | Rest |
|---|---|---|---|
| Rhea, Hunter & Hunter 2006 | High school games | 5.6 ± 2.0 s | work:rest 1:5.5 |
| Gleason et al. 2017 | High school scrimmage, N = 25 | 5.7 ± 2.1 s | 33.4 ± 13.6 s (1:5.9) |
| Iosia & Bishop 2008 | College games | 5.23 ± 1.7 s | 36.1 ± 6.7 s |

The scrimmage is built from these:
- **The snap** comes 22–34 s after the previous whistle and always within the NFHS 40 s play clock.
- **The huddle breaks** 10 s before the snap. Players walk to their spots, or jog or run when far away, and the snap waits until everyone is set.
- **A run play** goes until contact (within 1.2 m of a defender), then continues 1.5–2.5 s (**assumption**: the tackle and pile-up).
- **An incomplete pass** is whistled 1–2 s after the throw.
- **Play mix (assumptions):** 45% passes, a 60% completion rate and 12% quarterback scrambles.

The resulting mean play is shorter than the sources (4.6 versus 5.6 s). The rest is in the observed range but less variable, because practice scrimmages here have no time-outs, penalties or injuries. See §6.

## 4. Formations, routes and coverages

**No reputable public source was found** that gives exact alignment depths, route depths or coverage landmarks. These shapes are simplified versions of common coaching descriptions. They are good enough for plausible movement, not for teaching football.

- **Formations:**
  - I-formation (21 personnel);
  - Shotgun doubles 2×2 (11);
  - Shotgun trips right 3×1 (11);
  - Singleback (11).
  - Linemen line up 0.4 yd behind the ball and backs 1.2 yd behind; the line counts as ≤ 0.6 yd.
- **Defense:** a 4-3 front.
  - Corners at 5 yd (Cover 1 and 2) or 7 yd (Cover 3 and 4).
  - Two high safeties in Cover 2 and 4, one in Cover 1 and 3.
- **Coverages** (Human Kinetics excerpt, "Zone coverage techniques"):
  - Cover 1: man with a deep free safety;
  - Cover 2: two deep halves;
  - Cover 3: three deep thirds, with the free safety in the middle third;
  - Cover 4: four deep quarters.
  - Zone defenders drop to landmarks, then break on the ball after the reaction delay.
- **Routes:** hitch, slant, out, in, curl, comeback, corner, post and go, plus flat and wheel for backs. Their names come from the Wikipedia "Route (gridiron football)" list; route numbering is not standardised, so we use names only.
  - Breaks are run at a reduced speed; sharper breaks are slower.
  - Routes stay 4 m inside the sidelines. After the route, the receiver turns upfield for 5 yd and stops.

## 5. The scenarios

List them with `--list-scenarios`.

| Name | Title | Default athletes | Default length | What happens |
|---|---|---|---|---|
| `warmup` | Warm-up lines | 22 (any number) | 8 min | Five lanes across the field: jog, shuffle pace (2.2 m/s), build-ups at 60/75/90% of top speed, walk back, rests |
| `conditioning` | Conditioning | 22 (any) | 12 min | Gassers (four field widths at 68–78% of top speed, 60–90 s rest), then 40-yard sprints, walking back |
| `routes` | Receiver routes on air | 12 (any) | 10 min | Quarterbacks take 3- or 5-step drops; three lines of receivers run routes; throw on time |
| `passing` | 7-on-7 passing | 14 (fixed) | 15 min | C, QB, RB, TE and three WR against two CB, two S and three LB; Cover 1–4; pursuit after the catch; walk back |
| `coverage` | Defensive coverage drill | 7 (fixed) | 10 min | Corners, safeties and linebackers align, drop to Cover 2/3/4 landmarks and break on a coach's throw |
| `scrimmage` | 11-on-11 scrimmage | 28 (fixed) | 20 min | Runs and passes from four formations against Cover 1–4; play clock, series, downs, substitutions |
| `play` | Play from the playbook (P06-M04) | one per drawn player (fixed) | 5 min | A drawn play run rep after rep from the offense's own 35: align on the drawing, motions, snap, routes and blocks with small deliberate differences, walk back, huddle. Simulation Lab only (needs a play); see [`execution.md`](execution.md) §6 |

**Scrimmage squad:** 14 offense (including a spare OL and WR, and an FB and a third WR who swap by personnel) and 14 defense (spare DL, LB and CB). Substitutes rotate in at each new series. Players coming off go to the team area near where they were. Players coming on walk or jog to the huddle.

**Positions** come from the scenario. In "open" scenarios, the squad is a mix of positions, so the speed profiles vary.

### Examples

These play diagrams are drawn from the simulated ground truth. They show the scrimmage and 7-on-7 drill (seed 1), with offense moving left to right.

![Dropback pass against Cover 4](screenshots/p03-m02-play-pass.webp)

![Inside run](screenshots/p03-m02-play-run.webp)

![Pass against Cover 2](screenshots/p03-m02-play-pass-cover2.webp)

![7-on-7 against Cover 1 man](screenshots/p03-m02-play-7v7-cover1.webp)

Speed over time, showing walking, jogging, play bursts and rest:

![Speed timeline](screenshots/p03-m02-speed-timeline.webp)

Scenarios in the live view, received through the real API from `lps-20hz` phantom devices, with trails on (iPad landscape):

![Scrimmage, set before the snap](screenshots/p03-m02-live-scrimmage-set.webp)

![Scrimmage, pursuit after a catch](screenshots/p03-m02-live-scrimmage-pursuit.webp)

![7-on-7, Cover 1](screenshots/p03-m02-live-passing-cover1.webp)

![Warm-up lines](screenshots/p03-m02-live-warmup-lines.webp)

### Running a scenario

Docker:

```bash
docker compose run --rm simulator --scenario scrimmage
```

```bash
docker compose run --rm simulator --scenario warmup --athletes 11 --profile vest-gnss-10hz --minutes 5
```

Host toolchain:

```bash
pnpm simulate -- --scenario passing --seed 3
```

- `--scenario NAME`: one of the six scenarios.
- `--minutes N`: the length, 0 < N ≤ 180 (default: the scenario's own length).
- `--athletes N`: open scenarios only; fixed squads refuse it.
- `--list-scenarios`: list the scenarios.
- Every device profile and impairment from `docs/simulator.md` still applies.
- With a scenario, `--faults` defaults to `none`, and the run stops when the scenario ends.
- The session is named "&lt;title&gt; (synthetic)". The CLI prints each athlete's label and role, such as "Synthetic CB 1 (#1) — CB: left corner".
- After the scenario ends, athletes stand still.

## 6. Tests and measured results

`football.test.ts` checks every scenario at its default length:

- **Determinism:** the same seed gives the same trajectories.
- **Speed:**
  - speed ≤ vmax for every athlete at every step;
  - vmax ≤ 10.39 m/s;
  - forward acceleration ≤ vmax/τ;
  - deceleration ≤ dmax.
- **Field:** everyone stays on the field within a 2 m apron (athletes at speed may run past a line, as real ones do). Only scrimmage substitutes use the team area.
- **Activity mix:** standing (≥ 10 s still), walking, moderate and high speed, and hard acceleration and deceleration (> 2.6 m/s², Wellman's "high" band). Sprints above 23 km/h are required except in routes and coverage.
- **Device consistency:** the reported speed matches the displacement, and heading is `null` when nearly still.
- **Sprint model:** simulated 40-yard times match eq. 3 within 0.15 s and lie between the slowest and fastest profiles. Warm-up build-ups peak at 85–90% of vmax.
- **Routes:** receivers exceed 0.8 vmax; quarterbacks stay below 0.65 vmax.
- **Coverage:**
  - Cover 1 corners are within 5 yd of their receivers at the throw;
  - in ≥ 80% of throws, defenders close on the target after the throw.
- **Scrimmage:**
  - the rules in §1;
  - at least 3 formations and 3 coverages, with both runs and passes;
  - mean play 3.6–7.7 s; every rest ≤ 40 s; mean rest 19.8–40 s;
  - substitutes go on and off (the player who went off is in the team area at the next snap);
  - linemen cover less distance and reach lower top speeds than WR, CB and S (Gleason et al.; Wellman et al.).
- **End to end** (`e2e/tests/football.spec.ts`): each scenario runs through the real API into PostgreSQL. Every sample is accepted, the stored field x/y matches the simulated motion, and `synthetic` is true.

**Measured, seed 1, default lengths** (2026-12-11, P03-M02, before P03-M03 added fatigue; with fatigue, top speeds late in hard drills are lower):

| Scenario | Low / moderate / high / sprint share of time | Mean top speed per group (km/h) |
|---|---|---|
| warmup | 89 / 6 / 3 / 1% | skill 31.2 · big skill 28.8 · big 25.0 |
| conditioning | 84 / 2 / 7 / 6% | skill 32.1 · big skill 31.3 · big 28.7 |
| routes | 96 / 2 / 2 / 1% | skill 26.7 · big skill 29.8 |
| passing | 95 / 2 / 2 / 1% | skill 26.8 · big skill 28.4 · center 8.6 |
| coverage | 92 / 4 / 3 / 1% | skill 29.6 · big skill 27.5 |
| scrimmage | 92 / 5 / 3 / 0.5% | skill 27.1 · big skill 27.7 · big 22.0 |

- **Scrimmage, seed 1:**
  - 36 plays (16 passes) and 28 substitutions in 20 min;
  - play 4.59 ± 0.96 s; rest 28.7 ± 3.2 s (maximum 33.9 s).
  - Seeds 2 and 3 are similar. Seeds 2–13 of every scenario were also checked against the field, speed, formation, offside and play-clock rules, with no violations.
- **Comparison:**
  - Mean play is shorter than the high school observations (5.6–5.7 ± 2.0 s), and less variable.
  - The rest fits Gleason et al.'s 33.4 ± 13.6 s, but varies much less.
  - The scrimmage top speeds fall between the means in the Bayliff thesis for Division I games: OL 18.2, DL 25.1, WR 30.4 and DB 31.1 km/h. That thesis is not peer-reviewed and covers college, not high school.

## 7. Limitations

- **Synthetic, not validated.** The parameters come from group means of college players and from stated assumptions. The model has not been compared with tracking data of real players, and it must not be used as a reference for what a real athlete or team should do.
- **No contact.** Blocks are two athletes standing close together, and tackles end the run-up. There is no collision, no fall and no pile.
- **Point masses** without body orientation: there are no backpedals or hip turns as such. Heading follows the direction of travel.
- **Simplified football.** Alignments, route depths and coverage landmarks are illustrative (§4), and there is no play-calling logic. Passes have no flight physics, and catches and incompletions are drawn at random.
- **Timing:** plays are shorter and less varied than observed (§6). Practice has no penalties, time-outs or injuries.
- **Fatigue and heart rate** were added in P03-M03 (`docs/physiology.md`): top speed now falls with hard running and recovers with rest, and heart rate is synthetic.
- **The live view** in the screenshots appeared about 2 s behind the expected event times. This was not investigated.
- **Collegiate parameters** for high school players (§2).

## 8. Sources

All checked 2026-12-11. Where a value came from a source we could not read in full, the text says so.

1. NFHS. *2021 NFHS Football Rules Book.* Copy at https://clubs.bluesombrero.com/portals/50139/docs/2021%20nfhs%20football%20rules%20book.pdf (rules 1-1, 1-2, 2-14-1, 3-6-1a, 3-7-1, 7-2-5a).
2. Hill, P., Ishihara, R., Short, T., Cooke, K., Elms, J., Sackmann, T., & Yamada, P. M. (2024). Force-velocity profiles in collegiate American football players. *International Journal of Strength and Conditioning*, 4(1). DOI 10.47206/ijsc.v4i1.363. PDF: https://journal.iusca.org/index.php/Journal/article/download/363/427/5019
3. Samozino, P., et al. (2016). A simple method for measuring power, force, velocity properties, and mechanical effectiveness in sprint running. *Scand J Med Sci Sports* 26:648–658. doi 10.1111/sms.12490. Open copy: https://univ-reunion.hal.science/hal-01389134/document
4. Wellman, A. D., Coad, S. C., Goulet, G. C., & McLellan, C. P. (2016). Quantification of competitive game demands of NCAA Division I college football players using global positioning systems. *J Strength Cond Res* 30(1):11–19. Author manuscript via pure.bond.edu.au. Table values were not in the copy we read.
5. Gleason, B. H., et al. (2017). GPS and game-film study of a high school spring scrimmage. *J Strength Cond Res* 31(8):2183–2188 (PMID 28731979; title paraphrased). Abstract: https://dc.etsu.edu/etsu-works/4645
6. Rhea, M. R., Hunter, R. L., & Hunter, T. J. (2006). Competition modeling of American football: observational data and implications for high school, collegiate, and professional player conditioning. *J Strength Cond Res* 20(1):58–61. Abstract only.
7. Iosia, M. F., & Bishop, P. A. (2008). Analysis of exercise-to-rest ratios during Division IA televised football competition. *J Strength Cond Res* 22(2):332–340. Abstract only.
8. NFL (2016). Next Gen Stats leaders: who's fastest, who's most efficient. https://www.nfl.com/news/next-gen-stats-leaders-who-s-fastest-who-s-most-efficient-0ap3000000756630
9. Murtagh, E. M., et al. (2021). Outdoor walking speeds of apparently healthy adults: a systematic review and meta-analysis. *Sports Med* 51:125–141. https://pmc.ncbi.nlm.nih.gov/articles/PMC7806575
10. Bayliff (thesis, Oklahoma State University; not peer-reviewed): GPS (Catapult 10 Hz) game demands of NCAA Division I players, n = 21. https://openresearch.okstate.edu/server/api/core/bitstreams/b58e3c6c-874e-4150-a7d9-c8e20c478721/content
11. Casa, D. J., & Csillan, D. (2009). Preseason heat-acclimatization guidelines for secondary school athletics. *J Athl Train* 44(3):332–333. https://pmc.ncbi.nlm.nih.gov/articles/PMC2681206. This is background for practice structure; no number from it is used in the model.
12. Wikipedia. Route (gridiron football). https://en.wikipedia.org/wiki/Route_(gridiron_football). Used for route names only.
13. Human Kinetics. Zone coverage techniques (book excerpt). https://us.humankinetics.com/blogs/excerpt/zone-coverage-techniques
