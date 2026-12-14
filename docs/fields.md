# Venues, fields and GPS-to-field calibration (P07-M03)

Status: **implemented in P07-M03, approved by the owner 2026-12-13** ([D-043](../DECISIONS.md#d-043--p07-m03-venues-fields-and-gps-to-field-calibration), [ROADMAP P07-M03](../ROADMAP.md#p07-m03--field-configuration)). Code: `packages/field/src/calibration.ts` (geometry and fit), `apps/server/src/fields.ts` (API), `apps/server/migrations/010_fields.sql`, screens `/venues`, `/venues/:id`, `/fields/:id` (`design/fields.md`). Tests: `packages/field/src/calibration.test.ts`, `apps/server/test/fields.test.ts`, `apps/server/test/security.test.ts`, `apps/web/src/lib/fields.test.ts`, `e2e/tests/fields.spec.ts`, `e2e/tests/a11y.spec.ts`.

## 1. What it does

- An organization has **venues** (places it plays or practises), each with **fields**.
- A field has a **kind and size**: American football (always 120 × 53⅓ yd including end zones), soccer (within IFAB Law 1), or a custom rectangle (10–300 m a side).
- A field's **calibration** says where it lies on the Earth: the WGS84 position of corner A (the field-frame origin) and the bearing of its length. A coach gets it in one of two ways:
  - **From measured corners** (two to four): typed, pasted, or measured with the browser's location on the corner ("Measure here", up to five fixes averaged). A least-squares fit finds the field and reports how well the corners agree.
    Values are decimal degrees with a point for decimals (an optional ° is accepted); "39,1" is refused with an explanation, never read as a pair or as 391. A "latitude, longitude" pair pasted into either box fills both, in both methods; a malformed pair fills neither (#140). A check or save describes exactly the entries shown: they are read-only while it is sent, and any change clears an earlier result (#138). A measurement can be stopped; a change to that corner, a method switch or leaving the page cancels it, and Check fit and Save wait for it (#139).
  - **By hand**: corner A's position and the bearing, for example from a map. Nothing checks it.
- A **session can start on a calibrated American football field** (start page and a season's practice and game form). The session copies the calibration, so recalibrating later never moves an earlier session's positions. The live view links to the field.
- Soccer and custom fields are stored and calibrated, but **sessions cannot use them yet**: the coaching field draws American football only. This is stated on every screen that shows them.

## 2. Coordinate frame

As in `architecture.md` §6.6 (unchanged): metres; origin at corner A; +x along the length; +y across, 90° clockwise of +x seen from above (the coaching field draws x to the right and y down). Corners:

| Corner | Field position | On the coaching field |
|---|---|---|
| A | (0, 0) | top left (origin) |
| B | (length, 0) | top right |
| C | (length, width) | bottom right |
| D | (0, width) | bottom left |

For American football, A and D are the back line of one end zone; B and C the back line of the other.

## 3. The fit

**Input:** k ≥ 2 points with known field position pᵢ = (xᵢ, yᵢ) and measured WGS84 position.

1. Project each measured position to east–north metres qᵢ around a reference point, with exactly the projection `geoToField` uses (local tangent plane, WGS84 meridian and prime-vertical radii at the mid-latitude).
2. Find the rotation b and translation t that minimise Σ |M(b)pᵢ + t − qᵢ|², where M(b) maps field (x, y) to east–north for bearing b: e = x sin b + y cos b, n = x cos b − y sin b (a mirrored frame, determinant −1, because +y is clockwise of +x). With centred points the optimum is closed-form:
   b = atan2(Σ (eᵢ xᵢ − nᵢ yᵢ), Σ (eᵢ yᵢ + nᵢ xᵢ)), t = q̄ − M(b) p̄.
   This is the two-dimensional rigid case of the least-squares solution of Kabsch and Umeyama [S50].
3. Corner A = t, converted back to WGS84 with the inverse projection. The fit runs twice: first around the first point, then around the fitted corner A, so the projection is the one `geoToField` uses at run time.
4. **Scale is not fitted:** the field's size is known. The scale that would fit best (Σ (fᵢ − f̄)·(pᵢ − p̄) / Σ |pᵢ − p̄|², with fᵢ the fitted field positions) is reported as a check only.

**Output and diagnostics:**

| Value | Definition | Units |
|---|---|---|
| `originLat`, `originLon` | corner A, WGS84 | degrees |
| `bearingDeg` | direction of +x (A toward B), clockwise from true north, [0, 360) | degrees |
| residual (per corner) | distance between `geoToField(measured)` and the corner's known position | m |
| `rmsM` | root mean square of the residuals; **null with two points** (the fit is then exact in direction and cannot check itself) | m |
| `maxResidualM` | largest residual | m |
| `scale` | best-fitting scale (check only) | — |
| `spreadRatio` | RMS distance of the measured positions from their centroid ÷ the same for the known positions (independent of the rotation; 0 when all measured positions coincide) | — |
| `quality` | `no_bearing`: `spreadRatio` < 0.1, the bearing is undefined (checked first); `consistent`: every residual ≤ 4.9 m; `check_points`: one is larger; `unchecked`: two points, or entered by hand | — |

The 4.9 m threshold is GPS.gov's figure for a typical smartphone under open sky [S49]. It is a screen threshold, not a guarantee: a fit with residuals under it can still be off by that much everywhere (a shared bias moves the whole field and leaves no residual, which the tests show).

**Undefined bearing (#130):** when the measured positions are (almost) in one place, for example corners A and B both entered at the same coordinate, their spread carries no direction and the fitted rotation is arbitrary (atan2(0, 0) = 0°). A fit with `spreadRatio` below 0.1 (a screening threshold chosen for this check, not a sourced figure) is `no_bearing`: a dry run returns it with its residuals and scale so the coach can see why, but saving it is refused (`422 calibration_failed`) and leaves any saved fit unchanged. A fit saved before this check is re-examined from its stored corners: it shows as `no_bearing`, is not usable for sessions, is not offered in the field picker, and starting a session on it returns `field_not_calibrated`. Swapped corners (same spread, wrong shape) and a short practice field entered as a full one (about half the spread) are not affected; the residuals and the scale check flag them.

**Projection domain (P08-R01, audit #133):** the local projection divides by cos(latitude) and treats the meridians across a field as parallel, so it degrades toward the poles and fails at them. Kinetics maps a field only when corner A **and every corner of the rectangle** lie between **80° S and 80° N** (`MAX_FIELD_LAT_DEG`), all values are finite, and each corner maps back onto its field position within 1 mm (`ROUND_TRIP_TOLERANCE_M`). Measured positions outside the band are refused before fitting, and the fitted or entered calibration is checked the same way, for a preview (dry run) and for a save alike: `422 outside_projection_domain` with a message naming the corner and its latitude; nothing is saved and any saved fit stays. Nothing is clamped into the band. Measured against GeographicLib (2026-12-14, `calibration.test.ts`): at 80° a football field's corners are within 1 cm and the largest custom area (300 m × 300 m) within 10 cm; at 89° the errors would be about 7 cm and 0.9 m. The band includes Longyearbyen, Svalbard (about 78.2° N, a town with a school; that no school lies further north is not confirmed); a field crossing a pole is outside it. Fields across the antimeridian (±180°) are supported. A calibration saved before this check that is outside the band is not usable for sessions, not offered in the field picker, and starting a session on it returns `field_not_calibrated`.

**Refused:** fewer than two points; known positions under 10 m apart (cannot happen with distinct corners); a position outside WGS84 ranges; a corner given twice; synthetic positions on a real venue or real ones on a synthetic venue.

## 4. Accuracy and limitations

- The fit is **exact for exact inputs**: tested against GeographicLib's WGS84 geodesics at six locations (equator to 61°, both hemispheres, across the antimeridian) and against a hand-computed field on the equator. Corner A within 5 cm, bearing within 0.03°, residuals under 5 cm.
- **The result is only as good as the measured positions.** Phone positions are typically good to a few metres in the open [S49] and worse near buildings and trees. A 3 m error at one corner moves the field by about a metre and tilts it by up to about a degree; the residuals show it (tested).
- **Averaging fixes:** "Measure here" averages up to five fixes taken within 15 s. Fixes seconds apart share most of their error, so the reported accuracy is the median of the fixes' own figures, **not divided by √n**.
- **Two corners** fix the field but nothing checks them. Four is best.
- **Altitude is ignored** (as in `geoToField`). Fields are treated as flat rectangles.
- **Size is taken as given.** A field that is not the size its kind says (a short practice field) shows as a scale below 1 and larger residuals; use a custom area for it (sessions on custom areas come later).
- **Not survey-grade** unless the positions are. Nothing here is a professional or tactical-grade accuracy claim.
- A coach's browser asks for location permission and needs HTTPS (or localhost) for "Measure here". The position goes only to the organization's own Kinetics server.

## 5. Size rules (sources checked 2026-12-12)

| Kind | Rule | Source |
|---|---|---|
| American football | 360 × 160 ft (120 × 53⅓ yd) including two 10-yd end zones | NFHS Football Rules, as cited by secondary sources and a third-party copy of the 2011 rules book; the current NFHS rules book was not read [S48] |
| Soccer | touchline 90–120 m, goal line 45–90 m, touchline longer than goal line; international matches 100–110 × 64–75 m | IFAB Laws of the Game, Law 1.3 and 1.4, read on theifab.com ("latest"; season shown not confirmed, likely 2026/27) [S51] |
| Custom | 10–300 m a side, either way round | Project limit (assumption): a practice grid to a large multi-field area |

Kinetics does not check any field against competition rules: it records a size, it does not certify one.

## 6. API (`telemetry-schema.md` §6j)

| Route | Access | Notes |
|---|---|---|
| `GET /v1/venues` | viewer | venues with fields and calibrations |
| `POST /v1/venues` | coach | `{name, notes?, synthetic}` |
| `GET/PUT/DELETE /v1/venues/:id` | viewer / coach / coach | delete removes its fields; sessions keep their copied calibration. Venues carry a `revision`; `DELETE ?revision=` deletes only the venue as reviewed (409 `venue_changed`, P08-R01 #132) |
| `POST /v1/venues/:id/fields` | coach | `{name, kind, lengthM?, widthM?}`; American football size is fixed |
| `GET /v1/fields` | viewer | calibrated American football fields, for pickers |
| `GET/PUT/DELETE /v1/fields/:id` | viewer / coach / coach | rename only; size cannot change. `DELETE ?revision=<calibrationRevision>` (409 `calibration_changed`, #132) |
| `PUT /v1/fields/:id/calibration` | coach | `{method: "corners", points[2..4], dryRun?, expectedRevision}` or `{method: "manual", originLat, originLon, bearingDeg, source, dryRun?, expectedRevision}`; `expectedRevision` (the field's `calibrationRevision`, 0 before the first) is required to save; a newer calibration is never replaced silently: 409 `calibration_changed` with the field as it is (#131) |
| `POST /v1/sessions` | coach | now takes `field` **or** `fieldId` (exactly one) |

**Concurrency (P08-R01, audits #134–#137).** A field is read with its reference points in one statement, and venue
reads (one venue or the whole list) run on one read-only snapshot in a fixed number of statements, whatever the number of
venues; a save answers with the revision it committed. Limits (`FIELD_LIMITS`: 100 venues per organization, 20 fields per
venue) are counted and written in one transaction: venues under the advisory lock 7310441 keyed by organization, fields
under the venue's row lock, so two creates at the last slot give one 201 and one 409 (`too_many_venues`,
`too_many_fields`); a same-name create below the limit stays a 409 name conflict. A save, corner set or field create whose
field or venue was deleted first answers 404; a session started on a field reads it under a share lock in its own
transaction, so a deletion either waits (and then only clears the session's `field_id`; the copied calibration stays) or
wins first (404 `field_not_found`).

Every route names its access and the owner of the record in its path; another organization's venue or field answers 404 and is audited as `access.other_organization`. Each change commits together with its audit event (P08-R01 #87). Audit actions: `venue.create`, `venue.update`, `venue.delete`, `field.create`, `field.update`, `field.delete`, `field.calibrate` (method, point count and quality; **never coordinates**).

## 7. Sources

[S48] NFHS football field dimensions (360 × 160 ft): coversports.com high school field guide citing NFHS rules; Wikipedia "American football field" citing NFHS Rules 2012 p. 14; a third-party copy of the 2011 NFHS rules book. Search summaries, 2026-12-12. The NFHS rules book itself was not read.
[S49] GPS.gov, "GPS Accuracy": smartphones typically accurate to within 4.9 m (16 ft) under open sky (attributed to the Institute of Navigation); the page notes it has not been updated since February 2025. Search summary, 2026-12-12.
[S50] S. Umeyama (1991), "Least-squares estimation of transformation parameters between two point patterns", IEEE TPAMI 13(4):376–380, doi:10.1109/34.88573 (citation details confirmed by search, 2026-12-12; full text not read). The rotation-only special case is the Kabsch algorithm.
[S51] IFAB, Laws of the Game, Law 1 "The Field of Play", §1.3 and §1.4, https://www.theifab.com/laws/latest/the-field-of-play/ (read 2026-12-12).
