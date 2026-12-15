# Telemetry schema `kinetics.telemetry/1`

**Status:** P01-M02, 2026-12-11. Source of truth: `packages/telemetry/src/schema.ts` (zod) and `packages/telemetry/src/api.ts` (response types). This page explains them; if they disagree, the code wins and this page is a bug.

All units are SI. All times are ISO 8601 with an offset and are stored as UTC. Unknown is `null` (or omitted, which becomes `null`). Unknown is never `0` (D-008).

## 1. Versioning

Every telemetry batch names its schema: `"schema": "kinetics.telemetry/1"`. The server accepts exactly one version. A breaking change bumps the number. `/0` (P01-M01) is no longer accepted: its device registration had no athlete identifier.

## 2. Session and device registration

Telemetry is accepted only from a device registered to an open session (D-016).

`POST /v1/sessions` (coach or administrator, [`security.md`](security.md)) creates a session. Besides `name`, `sport` and `field` (`originLat`, `originLon`, `bearingDeg`), it takes:

| Field | Type | Notes |
|---|---|---|
| `synthetic` | boolean, default `true` | Synthetic sessions accept only synthetic devices and samples. |
| `purpose` | `synthetic_demo` (default) or `developer_test` | Since P01-M04 (D-020). `synthetic_demo` must be synthetic; `developer_test` must not be. |
| `adultDeveloperConsent` | `true` | Required for `developer_test`: an adult developer testing on themselves. Any real session without it is rejected (400). Real athlete data remains out of scope until P07. |

Session responses include `purpose`.

`POST /v1/sessions/:id/devices`

| Field | Type | Notes |
|---|---|---|
| `deviceId` | id | `[A-Za-z0-9_-]{1,64}`. Unique per session. |
| `athleteId` | id | Opaque athlete identifier, unique per session. **No personal data** (no names or emails). One device per athlete per session. |
| `athleteLabel` | string 1–80 | Display label. Synthetic sessions use "Synthetic athlete NN". |
| `marker` | string 1–3 | Short marker drawn on the field, e.g. a jersey number. |
| `team` | string 1–40 or `null` (default) | Since P04-M01. The team or unit the athlete belongs to in this session, e.g. `Offense` or a team name. `null` = not given; never guessed. |
| `playingPosition` | string 1–8 or `null` (default) | Since P04-M01. Playing position, e.g. `QB`. `null` = not given. |
| `capabilities` | `{position, speed, heading, hr, battery}` booleans | What the device can ever report. It distinguishes "not capable" (no sensor) from "capable, no reading". |
| `expectedIntervalS` | number > 0 | Expected seconds between transmissions. It drives the stale and offline states. |
| `synthetic` | boolean | Must match the session. Synthetic and real data never mix. |

Errors:
- 400: invalid body.
- 404: unknown session.
- 409 `session_ended`.
- 409 `device_already_registered`.
- 409 `athlete_already_registered`.
- 422 `synthetic_mismatch`.

New registrations are pushed to live viewers as `device_registered`.

**Roster binding (P07-M02, `docs/teams.md` §3).** In a practice or game of a season, a device assigned on that season's roster to an active athlete is bound to the athlete: the stored `athleteId`, `athleteLabel`, `marker` (jersey; the athlete's initials when the roster has no jersey), `team` (the team's name) and `playingPosition` (first position; `null` when the roster has none) come from the roster, never from the request (audit #116). Unassigned devices, and devices of inactive athletes, register as sent. The response shows what was stored.

### Session events (P04-M01)

`POST /v1/sessions/:id/events` (coach) records a moment a coach marks, or a drill starting or ending. `GET /v1/sessions/:id/events` lists them in timeline order.

| Field | Type | Notes |
|---|---|---|
| `kind` | `mark`, `drill_start` or `drill_end` | |
| `t` | ISO 8601 time, optional | The moment on the session's **data timeline** (device time) the event refers to. Omitted: the server's receive time. More than 5 minutes ahead of the server is rejected (422 `event_time_in_future`). The web app sends the newest sample time on the coach's screen, so a mark lines up with the data the coach was watching, also in Simulation Lab sessions whose clock runs behind the wall clock. |
| `label` | string 1–80 or `null` | Required for `drill_start` (the drill's name). |
| `deviceId` | id or `null` | The athlete's device a mark is about. Only marks name a device; it must be registered (404 `device_not_registered`). |
| `source` | `coach` (default) or `simulator` | The web app always sends `coach`. The simulator CLI and the Simulation Lab record each scenario as a drill (`simulator`). |

The response adds `id`, `sessionId` and `createdAt` (when the server recorded it). Events are accepted only while the session runs (409 `session_ended` afterwards). New events are pushed to live viewers as `event`; the live snapshot carries the latest 200.

## 3. Telemetry batch

`POST /v1/telemetry` with `Authorization: Bearer <device credential>`. One request carries 1–500 samples from one device.

**Device credentials (P07-M01).** `POST /v1/sessions/:id/devices` (coach) registers a device and answers with its `credential` (`kd_…`), shown once. It is valid only for that `deviceId` in that `sessionId`, and only until the session ends. `POST /v1/sessions/:id/devices/:deviceId/credential` (coach) issues a new one and revokes the old (a phone that lost its page). Each issue is audited (`device.authorize`).

```jsonc
{
  "schema": "kinetics.telemetry/1",
  "sessionId": "ses_…",
  "deviceId": "phantom-04",
  "samples": [{
    "seq": 1042,                      // per-device sequence number, the dedupe key with session + device
    "t": "2026-12-11T15:04:05.123Z",  // device-measured time (UTC)
    // Position: EITHER geographic…
    "lat": 39.1, "lon": -95.6,        // WGS84 degrees
    // …OR local field coordinates, never both (e.g. phantoms, local positioning systems)
    // "x": 30.5, "y": 12.0,          // metres in the field frame
    "hAcc": 3.0,                      // horizontal accuracy radius, m
    "speed": 4.2, "speedAcc": null,   // m/s
    "heading": 87.0, "headingAcc": null, // degrees true [0, 360); null when stationary
    "hr": null,                       // bpm [20, 260]
    "battery": 0.82,                  // 0–1
    "source": { "position": "phantom.gnss", "hr": null }, // provenance per measurement; synthetic heart rate: "synthetic.hr-model/1"
    "synthetic": true
  }]
}
```

### Validation

The whole batch is rejected with 400 and nothing is stored if any of these is true:
- the body has unknown fields;
- `seq` is negative or not an integer;
- `t` has no timezone;
- `lat` or `lon` is out of range;
- `x` or `y` is outside ±1000 m;
- `hr` is outside 20–260;
- `battery` is outside 0–1;
- `heading` is outside [0, 360);
- the batch has half a coordinate pair (`lat` without `lon`, or `x` without `y`);
- a sample carries both geographic and local coordinates;
- the batch has no samples or more than 500;
- the schema id is wrong.

Other errors:
- 422 `sample_time_in_future`: any sample is more than 5 minutes ahead of server time (device clock fault). The response lists up to 20 offending `seq`s. Without this check, a bad clock would pin "newest" forever.
- 422 `synthetic_mismatch`.
- 404: unknown session or unregistered device.
- 409: the session has ended and **no** sample of the batch can be stored (all measured after the end or before the device's start): `{error: "session_ended", afterEnd, beforeStart}`.
- 401: missing, unknown or revoked credential.
- 403 `credential_not_for_this_device`: the credential belongs to another device or session.

### Handling imperfect telemetry

| Case | Behaviour |
|---|---|
| **Missing** values | Stored as `NULL`. Rendered as "—" with a reason: "no sensor" (not capable), "no reading", "not reported" (battery not capable), or "! no fix" (no position). |
| **Duplicate** (same session, device and `seq`) | Ignored (`ON CONFLICT DO NOTHING`) and counted in the device's `duplicates`. Stored data and metrics are unaffected. |
| **Delayed / out-of-order** (`t` older than the newest stored sample from that device, or older than an earlier sample in the same batch) | Stored, flagged `late = true`, counted in `late`. It is never shown as the current live position. Replay orders by `device_time, seq`. Detection runs under a row lock on the device, so concurrent batches are counted exactly. |
| **Stale** | No data for more than 3× `expectedIntervalS`: the device is `stale`. After 10× it is `offline`. Its last-known position is drawn hollow and dashed, and its values are marked "last known", never as live. Since P08-R01 (audit #274) the state is judged by the **older** of the last receipt and the newest *measurement*: a drained offline queue, a backlog or a retry of duplicates arrives now but was measured earlier, so it keeps the device stale or offline until a recent enough fix arrives. The measurement time on the server clock (`measuredAt`) is the device time plus the device's clock offset, estimated as the smallest receive-minus-measure difference seen (a queued fix has a larger one). For real devices it is capped at 10 s, so a device clock up to 10 s behind still counts as current, and a queued fix that is the first the server sees looks at most 10 s younger than it is; clocks ahead of the server are measured. Synthetic data may be backdated on purpose: its first receipt sets the offset. A Simulation Lab session is judged by the run's simulated clock at the run's speed. |
| **Invalid** | Rejected as above. A phantom drops a rejected batch instead of retrying it forever. |

Response: `202 {"accepted": n, "duplicates": m}`.

**Late uploads after the end (P08-R01, audit #227, #228).** A device may upload, after the session ended, what it measured while it ran (a phone that lost signal). The session's end is read under a share lock on the session row inside the insert, so a batch and the end are serialized: a sample is stored only if its device time is at or before `endedAt`, and never earlier than the device's registration minus 5 minutes (clock tolerance). The answer is then `202 {"accepted", "duplicates", "sessionEnded": true, "afterEnd", "beforeStart"}`; samples after the end or before the start are counted, not stored. Nothing is published to live viewers once the session has ended.

## 4. What the server adds

| Stored field | Meaning |
|---|---|
| `received_at` | Server receive time (UTC). Device time and receive time are both kept. |
| `x_m`, `y_m` | Field-frame metres. They come from `lat`/`lon` through the session's field calibration, or straight from `x`/`y`. |
| `position_input` | `geographic`, `field`, or `NULL` (no position). |
| `late` | Whether the sample arrived after a newer one. |
| Device counters | `accepted`, `duplicates`, `late` on `session_device`. |

## 5. Live stream (`GET /v1/sessions/:id/live`, WebSocket)

| Message | When |
|---|---|
| `snapshot` | First message on every (re)connect. Holds every device's registration, counters, state (`live` / `stale` / `offline`), `lastReceivedAt` (receipt), `measuredAt` (newest measurement, server clock; audit #274) and newest sample, and (since P04-M01) the latest 200 session `events`. The subscription is registered before the snapshot is read (audit #3): whatever is published meanwhile follows the snapshot, without what it already holds, so nothing is lost or repeated, an end during set-up included. |
| `updates` | Coalesced every ~100 ms. It holds one entry per device that sent data: the newest *current* sample (or `null` if only late samples arrived), the counters, `lastReceivedAt` and `measuredAt` (unchanged by a receipt that brought no newer measurement). Since P04-M01 each entry also has `recent`: every newly current sample since the previous update, oldest first (at most 50). Without it, a device that sends 5 or 10 samples per transmission left only one of them in the live trails and charts. One message serves the whole squad, whatever the sensor rate. |
| `event` | A session event was recorded (P04-M01). |
| `connection` | A device changed state (with `lastReceivedAt` and `measuredAt`). |
| `device_registered` | A device joined the session. |
| `session_ended` | The session ended. Pending updates are flushed first. |

## 6. Replay (`GET /v1/sessions/:id/trajectory`)

Returns every stored sample per device, ordered by device time, then `seq`. `truncated: true` means the 200 000-row limit was reached. The result is then the complete time-ordered prefix of the session for every device, and the replay view says so. The replay view steps between stored samples without interpolating. It applies the same stale (3×) and offline (10×) thresholds to gaps in device time (D-019).

Optional query parameters (P04-M02, used by the live view to load its recent history on open):
- `since=<ISO 8601 time>`: only samples at or after this **device** time. 400 `invalid_since` if not a valid timestamp.
- `stepMs=<50–60000>`: keep only the first sample of each device in every `stepMs` of device time (thinning; nothing is averaged or interpolated). 400 `invalid_step` otherwise.
- The live view asks for the last 3 minutes with `stepMs=500`: about 3 MB for 28 athletes (measured in `docs/design/field-interactions.md` §5).

Measured payload (2026-12-11, Docker stack): 262 772 bytes for 855 samples (about 307 bytes per sample, uncompressed JSON). Extrapolated, 22 athletes at 1 Hz produce about 24 MB per hour, which is too much for a long session on an iPad. A compact format or windowed loading is a P10 item once measured on real hardware.

## 6a. Export (`GET /v1/sessions/:id/export?format=csv|json`, P03-M04)

Every stored sample of a session, ordered by device and sequence number; needs a coach; every export is audited. Units are in the CSV column names. Unknown values are empty (CSV) or `null` (JSON), never 0. Every row carries `synthetic` and its provenance (`position_source`, `hr_source`). The JSON format `kinetics.export/1` adds the session, the devices (with `team` and `playingPosition` since P04-M01), the session events, a notice and, for Simulation Lab sessions, the full run specification. Since P04-M01 the CSV ends with `team` and `playing_position` columns. See [`simulation-lab.md`](simulation-lab.md) §4.

## 6b. Metrics (`GET /v1/sessions/:id/metrics`, P05-M01)

Foundational metrics computed on request from stored samples; definitions in [`metrics.md`](metrics.md). Like the trajectory, it needs a viewer of the session's organization.

| Query | Meaning | Errors (400) |
|---|---|---|
| `window` | `session` (default) or a `drill_start` event id | `invalid_window`; 404 `window_not_found` |
| `hrMax` | maximum heart rate per device: `deviceId:bpm,…`, integers 100–240 | `invalid_hr_max` |
| `vHsr`, `vSprint` | high-speed and sprint thresholds, m/s, 2–12 | `invalid_vHsr`, `invalid_vSprint`, `sprint_below_hsr` |

Response: `sessionId`, `version` (definitions, `p05-m01`), `computedAt`, `window` and all `windows` (session, then drills), `params` (every parameter used), `truncated`, and `athletes[]` with device and athlete labels, `synthetic`, `hrMaxBpm`, `quality`, `metrics[]` (`id`, `version`, `value` in SI or `null`, `unit`, `reason`, `flags`), `sprints[]` and `hrZones`. A request reads at most 1.8 million samples; `truncated: true` says some were left out. 404 `session_not_found` for an unknown session.

## 6c. Athlete analysis (`/v1/athletes…`, P05-M02)

One athlete's history across sessions, by the opaque `athleteId` of `session_device` (bound to the shared roster identity in managed season sessions); definitions and comparison rules in [`athlete-analysis.md`](athlete-analysis.md). Needs a viewer of the organization; each read is audited once it completes or fails (`athlete.history_read`, `ok` or `failed`). Roles are organization-wide (D-042): there is no per-athlete access control.

| Route | Returns | Errors |
|---|---|---|
| `GET /v1/athletes` | `athletes[]`: `athleteId`, latest `label` and `marker`, `positions`, `sessions`, `firstAt`, `lastAt`, `data` (`synthetic`, `measured`, `mixed`) | — |
| `GET /v1/athletes/:id/history?hrMax=&vHsr=&vSprint=` | `athleteId`, `version` (`p05-m02`), `metricsVersion`, `computedAt`, `params`, `hrMaxBpm`, `entries[]` (one per session window: session, window, device, labels and position as recorded, `sensor` class, `durationS`, `quality`, `metrics[]`, `sprints[]`, `truncated`), `sessionsOmitted` | 400 `invalid_athlete_id`, `invalid_hr_max` (one value, 100–240), `invalid_vHsr`, `invalid_vSprint`, `sprint_below_hsr`; 404 `athlete_not_found` |
| `GET /v1/athletes/:id/sessions/:sessionId/timeline` | `session`, `device`, `windows`, `events` (drills, and marks for this device or none), `sprints`, `timeline` (`speed[]`, `hr[]` as `{t, v}` with `v: null` at a gap, `bucketS`), `params`, `truncated` | 400 `invalid_id`; 404 `session_not_found`, `athlete_not_in_session` |

At most the 50 most recent sessions are read for a history, within the same sample budget as the session metrics.

## 6d. Team analytics (`/v1/sessions/:id/team`, `/v1/team/sessions`, P05-M03)
- `GET /v1/sessions/:id/team?vHsr=&vSprint=`: every device of the session in every window (whole session and each drill), as P05-M02 history entries (with `athleteId`), plus the windows and thresholds used.
- `GET /v1/team/sessions?team=&activity=`: one activity (`session` or `drill:<label, lower case>`) across the 12 newest sessions with that team label (all sessions when `team` is empty), the team labels and activities found, and `sessionsOmitted`.
- Both are computed on request from stored samples; nothing new is stored. Statistics are computed in the client from the same `@kinetics/metrics` code. Definitions: `docs/team-analytics.md`.

## 6e. Observations (`GET /v1/sessions/:id/observations`, P05-M04)
- The rules of `docs/observations.md`, applied on request to the same window values as the team report. Returns the rules with versions, the observations (rule, window, athlete or group, evidence in SI units with times), and per rule how many athletes or windows were checked, how many fired, and why others were not checked. Nothing is stored.

## 6f. Replay columns (`GET /v1/sessions/:id/replay`, P06-M01)
- Every stored sample of the session, for the advanced replay (`docs/design/replay.md`, D-037). Nothing is interpolated, averaged or thinned.
- `t0`: device time of the earliest sample (ISO, or `null` when nothing was recorded). `devices[]`: one entry per **registered** device, in registration order, with columns of equal length: `dt` (ms after `t0`), `seq`, `x`, `y` (field metres), `hAcc` (m), `speed` (m/s), `heading` (°), `hr` (bpm), `hrSrc` (index into `hrSources`), `battery` (0–1), and `synthetic` (true if any of the device's samples is). Unknown is `null`, never 0.
- Order: device time, then `seq`. Values are rounded for transport: positions, accuracy, speed and battery to 0.01; heading and heart rate to 0.1. Geographic position and arrival times are not included (the full form is `/trajectory` and the export).
- At most 1,000,000 samples (`limit`); the earliest ones are returned and `truncated` is true when there were more. `rows` is the number returned.
- Gzip (`content-encoding: gzip`, `vary: accept-encoding`) when the client accepts it and the body is over 1 KB, using Node's own zlib. Measured sizes are in `docs/design/replay.md` §5.

## 6g. Spatial analytics (`GET /v1/sessions/:id/spatial`, P06-M02)
- Query: `window` (`session` or a drill_start event id), or `from` and `to` (ISO 8601 device times, 1 s to 6 h; a time range from the replay); `vHsr` (m/s, 2–12); `routes` (up to 4 device ids, comma-separated).
- Per registered device, from its stored positions in the window (definitions: [`spatial.md`](spatial.md)): `quality` (positions used, left out for accuracy, without accuracy, median reported accuracy at full precision, position coverage, covered time `coveredS`, effective rate, duplicates, out of order); `onFieldS`, `offFieldS`; `distanceM`, `hsrM` (null when no speed was available), `noSpeedS`; `cells` (per 5-yard square) and `regions` (per region of 21) as `[index, seconds, metres, high-speed metres]` repeated; `centroid`; `rangeX`, `rangeY` (10th–90th percentile of on-field time); `track` (one position per `params.stepS` from `window.from`, x and y pairs, `null` when no stored position lies within half a step); `trackHAcc` and `areaHAcc` (median accuracy, unknown count and n of the snapshot fixes and of the ends of counted intervals); `route` (runs of stored positions without a gap, simplified to within `params.routeToleranceM`; empty unless the device is in `routes`).
- Also: `version` (`p06-m02`), `params` (every limit used), `window`, `windows` (whole session and drills), `steps`, `truncated`. Gzip as §6f.
- `track` is `[]` for a device with no position in the window. 422 `window_too_large` (with `steps`, `athletes`, `maxAthleteSteps`, `maxSpanS`, `message`) when steps × devices with positions in the window exceed the work budget, for any window (P08-R01, audit #43; [`spatial.md`](spatial.md)).
- Groups (team, chosen athletes) are summed by the app from these values (`groupGrid`, `groupRegions`, `groupSpacing` in `@kinetics/metrics`).

## 6h. Digital playbook (`/v1/playbook`, P06-M03)
- Collections of plays; each play is a `kinetics.play/1` document of intended movement (not telemetry). Routes, document fields, limits, timing and the version check (409 `version_conflict`) are in [`playbook.md`](playbook.md) §1 and §3. Reads need a viewer, changes a coach, of the collection's organization.

## 6i. Planned versus executed plays (`/v1/sessions/:id/plays`, P06-M04)
- `GET /v1/sessions/:id/plays`: the session's reps (newest snap last) and `windows` (whole session and drills) to search; `synthetic`.
- `POST /v1/sessions/:id/plays/suggest` (coach): `{playId, from, to}` (at most 30 min) returns snap candidates (`snapAt`, `started` of `of`: devices that started, of the devices with a speed or position within 1 s of the snap, starters included, so `started ≤ of`; audit #78) each with a suggested assignment, spot and direction (the canonical fit of those pairs, with `dirFrom`, `spotUncertaintyM` and `withoutUnconfirmed`) and `devicesAtSnap` (devices with a position at the snap); `{playId, at}` treats `at` as the snap. `minStarted` is the play's threshold.
- `POST /v1/sessions/:id/plays` (coach): `{playId, playVersion, label, snapAt, spot|null, dir|null, assignments: [{playerId, deviceId}], expectFit?: {spot, dir}}`; a null spot is fitted from the alignment (400 `cannot_fit` when it cannot be), with the coach's `dir` when given; a spot given by hand needs a direction. `playVersion` is the version the suggestion was made for (`SuggestResponse.playVersion`); when the play has changed since, 409 `play_changed` with the current `playVersion` and nothing is stored. `expectFit` (only with a null spot) is the fit the coach saw: when the server's fit differs by more than 1 cm or in direction, nothing is saved (409 `{error: "fit_changed", fit}`). The play document and version are copied into the rep.
- `GET /v1/sessions/:id/plays/:rep`: the rep, its athletes (labels, synthetic flag), the fitted placement for its assignments, the comparison and `params`. `PUT` changes label, snap, spot, direction or assignments with a version check (409 with `current`); `DELETE ?version=` removes the rep at the version the coach confirmed (never telemetry); a rep changed since is kept (409 `version_conflict` with `current`).
- Definitions and limits: [`execution.md`](execution.md). At most 500 reps per session.

## 6j. Venues, fields and calibration (`/v1/venues`, `/v1/fields`, P07-M03)
- `GET /v1/venues` (viewer): `{venues: Venue[]}`; a venue has `id, name, notes|null, synthetic, fields[], createdAt, updatedAt`. `POST /v1/venues` (coach): `{name, notes?, synthetic}`. `GET/PUT/DELETE /v1/venues/:id`.
- A field: `id, venueId, name, kind ("american_football" | "soccer" | "custom"), lengthM, widthM, usableForSessions, calibration|null, sessionCount`. `POST /v1/venues/:id/fields` (coach): `{name, kind, lengthM?, widthM?}` (400 with the size rule broken; American football is always 109.728 × 48.768 m). `GET/PUT/DELETE /v1/fields/:id` (PUT renames).
- `GET /v1/fields` (viewer): calibrated American football fields for pickers, `{fields: [{id, name, venueId, venueName, synthetic}]}`.
- `PUT /v1/fields/:id/calibration` (coach): `{method: "corners", points: [{corner: "A"|"B"|"C"|"D", lat, lon, source: "surveyed"|"walked"|"map"|"synthetic", accuracyM|null}] (2–4, each corner once), dryRun?, expectedRevision?}` or `{method: "manual", originLat, originLon, bearingDeg, source, dryRun?, expectedRevision?}`. Saving (not a dry run) requires `expectedRevision`, the field's `calibrationRevision` the coach started from (0 = not calibrated): 400 without it, 409 `calibration_changed` with the field as it is now if it no longer matches (P08-R01, #131). `DELETE /v1/venues/:id?revision=` and `DELETE /v1/fields/:id?revision=` name the venue revision / calibration revision reviewed (409 `venue_changed` / `calibration_changed`, #132). Answer: `{saved, calibration, field?}`; a calibration has `method, originLat, originLon, bearingDeg, rmsM|null, maxResidualM|null, scale|null, quality ("consistent"|"check_points"|"unchecked"|"no_bearing"), manualSource|null, points[] (with residualM), calibratedAt`. 422 `synthetic_mismatch` (synthetic positions on a real venue or the reverse), 422 `calibration_failed` (also when the measured positions cannot determine the bearing: a dry run returns that fit with quality `no_bearing`, a save is refused). 422 `outside_projection_domain` with a `message` (audit #133), for a dry run and a save alike: a measured position, corner A or any corner of the rectangle outside 80° S–80° N, or a corner that does not round-trip; nothing is saved.
- `POST /v1/sessions` takes `field` **or** `fieldId`. With `fieldId` the field's calibration is copied into the session (`session.field`) and `session.venueField` names it (`{id, name, venueId, venueName}`, null otherwise or once the field is deleted). 404 `field_not_found`, 422 `field_not_calibrated`, 422 `field_kind_not_supported` (not American football), 422 `synthetic_mismatch` (a real session on a synthetic venue).
- Definitions, fit and limits: [`fields.md`](fields.md).

## 6k. Enrollment, consent and device permissions (P07-M04)
"(coach)" means the coach role or higher (coach or administrator); viewers are refused (403), including the read of a session's enrollment, which holds consent records and device details. The screens follow the same rule ([`design/enrollment.md`](design/enrollment.md)).

- `GET /v1/sessions/:id/enrollment` (coach): `SessionEnrollmentView` — `mode` ("roster" | "participants"), `disclosureVersion`, `credentialHours`, `enrollments[]` (`id, kind, status "open"|"used"|"expired"|"revoked", athleteId|null, participantLabel|null, …, expiresAt`), `requests[]` (`id, label, marker, matchCode, clientKind, clientLabel, status, expiresAt`), `devices[]` (`deviceId, label, marker, method "coach"|"invite"|"session_code", clientKind, clientLabel, disclosureVersion, disclosureAcknowledgedAt, identityConfirmedAt, consentId, approvedBy, enrolledAt, credential "active"|"upload_only"|"expired"|"revoked"|"none", credentialExpiresAt`; `upload_only` after the session ended, P08-R01 #268). `requests[]` also carry `collectBy` (approved joins waiting for the device, #152), `roster[]` (`athleteId, displayName, jersey, synthetic, consent|null, enrolledDeviceId`). Codes are never returned here.
- `POST /v1/sessions/:id/enrollments` (coach): `{kind: "invite", athleteId | participant: {label, marker}, ttlMinutes: 5|15|60}` or `{kind: "session_code", ttlMinutes}` → 201 `{enrollment, code, path}` (the code, once). 422 `consent_missing`, `not_a_season_session`, `use_the_roster`; 404 `athlete_not_on_roster`; 409 `athlete_already_registered`, `session_ended`. `POST /v1/enrollments/:id/revoke` (coach).
- `POST /v1/enroll/lookup` (public): `{code}` → `CodeLookup` (`kind, organization, sessionName, teamName, synthetic, mode, expiresAt, invitee|null, choices[], disclosure`). `POST /v1/enroll/claim` (public): `{code, identityConfirmed: true, disclosureVersion, disclosureAcknowledged: true, adultSelfTest?, athleteId? | participant?, device: {clientKind, clientLabel, capabilities, expectedIntervalS}}` → 201 `{status: "enrolled", sessionId, deviceId, label, marker, synthetic, credential, expiresAt}` (invitation) or 202 `{status: "pending", requestId, token, matchCode, expiresAt}` (session code). `POST /v1/enroll/poll` (public): `{token}` → `pending` | `enrolled` (with the credential, once) | `denied` | `expired` (not decided in time, not collected within 10 minutes of approval, or the session ended) | `cancelled` (by the coach, or consent or the roster place is gone) | `collected`. Errors: 404 `code_not_found`; 410 `code_used`, `code_expired`, `code_revoked`; 409 `session_ended`, `disclosure_changed`; 422 `adult_self_test_required`, `athlete_not_available`; 429 `too_many_attempts` (with `Retry-After`).
- `POST /v1/sessions/:id/enrollment-requests/:requestId/approve|deny|cancel` (coach; `cancel` for a pending or approved join, releasing the place kept for it, 409 `request_<status>` otherwise). `POST /v1/sessions/:id/devices/:deviceId/revoke` (coach, also after the end) → `{deviceId, revoked}`.
- `GET|POST /v1/roster-athletes/:id/consents` (coach): `{givenBy: "athlete"|"parent_guardian", method: "paper_form"|"in_person"|"electronic"|"synthetic", givenOn, expiresOn|null, note|null, supersede?}` (synthetic athletes take `synthetic` only, 422 `synthetic_mismatch`; a period overlapping an open record answers 409 `consent_overlaps` with `current[]` unless `supersede: true`). Records add `supersededAt`, `supersededBy` and `endsAt` (24:00 UTC of the last day). `POST /v1/consents/:id/withdraw` (coach) → `{consent, credentialsRevoked, withdrawnRecords}` (athlete-wide).
- Credentials issued for a roster athlete's device (claim, collection, reissue) never outlive the athlete's current consent; reissue answers 422 `consent_missing` without one.
- Device registration by a coach (`POST /v1/sessions/:id/devices` and `…/credential`) now also returns `credentialExpiresAt`. A credential past its expiry answers 401 like a revoked one.
- Model, threats and limits: [`enrollment.md`](enrollment.md).

## 7. Known limitations
- `recent` raises the live stream's volume to the received sample rate. Measured 2026-12-11 on this machine (Simulation Lab scrimmage, 28 vest-profile devices at 10 Hz, one viewer, 15 s): 271 samples/s, 98.7 KB/s of uncompressed JSON (373 bytes per sample including the update envelope). Not measured on a school network or an older iPad; compression or a compact format is a P10 item.
- The stale (3×) and offline (10×) multipliers, the 5-minute clock tolerance and the 100 ms coalescing interval are assumptions. Tune them with real devices.
- "Last seen" ages in the browser compare server receive time with the browser clock. Clock skew between the two shifts the displayed age.
- Phantom heart rate is **synthetic**, from the P03-M03 physiology model (`source.hr = "synthetic.hr-model/1"`; `docs/physiology.md`). It is illustrative, never measured, and not for medical use. Sessions recorded before P03-M03 carry the older test signal (`phantom.test-signal`). Stored and live samples expose this provenance as `hrSource`, and `hrProvenance()` classifies it.
- Since P07-M01 every route needs a sign-in, API token or (telemetry) device credential; see [`security.md`](security.md).
