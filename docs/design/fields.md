# Venues and field calibration screens (P07-M03)

Additions within the approved Direction D (D-028), in the walking-skeleton styling of the team screens (`teams.md`): light theme, Direction D type, cards, 44 px targets, every control with a `data-tip`, status never by colour alone. Status: **approved by the owner with P07-M03, 2026-12-13** ([D-043](../../DECISIONS.md#d-043--p07-m03-venues-fields-and-gps-to-field-calibration), [ROADMAP P07-M03](../../ROADMAP.md#p07-m03--field-configuration)).

## Screens

| Screen | Path | Purpose |
|---|---|---|
| Venues | `/venues` | The organization's venues, each with its fields, kind and calibration badge. Add a venue (synthetic by default), or a ready-made synthetic demo venue. |
| Venue | `/venues/:id` | Table of fields: kind and size, calibration badge, orientation ("Runs ENE–WSW"), whether sessions can use it. Add a field (kind as a radio group; size only for soccer and custom, with the allowed range as a hint). Rename, notes, delete (two presses). |
| Field | `/fields/:id` | **Where this field lies:** a north-up plan, the fit verdict, typical error, size check, bearing and corner A, and a table of the measured corners with their residuals. **Calibrate:** method radio (measured corners / corner A and bearing by hand); the corner key; a table of corners A–D with latitude, longitude, source, reported accuracy and "Measure here"; "Check fit" (shows the result without saving) and "Save calibration". Rename, delete. |
| Start forms | `/`, `/seasons/:id` | A "Field" select: the built-in demo field (fictional) or a calibrated American football field; a link to Venues. |
| Live view, session list | `/sessions/:id`, `/` | The venue and field the session started on (link to the field from the live view). |

## Decisions

- **The plan is north-up, the corner key is field-up.** The plan answers "where is it and which way does it run"; the corner key answers "which corner is A" in the orientation the coach sees on the coaching field. Both are needed: a coach standing on the field knows the compass, and knows the drawing.
- **Verdict as symbol and words:** ✓ Consistent, ! Check the corners, ○ Not checked / Entered by hand, – Not calibrated. Colour only reinforces.
- **Check before save.** "Check fit" shows the full result, labelled "not saved", so a swapped corner is caught before it reaches a session. Saving states that earlier sessions keep their position.
- **Residuals shown as numbers and as lines on the plan.** Under a metre they are too small to see on the plan, which the caption says; the table always has them.
- **Coordinates in decimal degrees.** A pasted "lat, lon" pair (the form web maps copy) fills both boxes. Degrees–minutes–seconds are not read.
- **"Measure here" is disabled on synthetic venues** (they take synthetic positions only), with the reason in its tip.
- **Narrow screens:** the corners and residuals tables scroll sideways inside their card (the residuals region is focusable); the page never does.

## Not done

A map background (would need a tile provider: a third-party request from the coach's browser, against the no-tracking principle unless self-hosted; deferred); drawing soccer and custom fields in sessions; editing a field's size; importing coordinates from a file.

## Screenshots

`docs/screenshots/p07-m03-venues.webp`, `p07-m03-venue.webp`, `p07-m03-field.webp`, `p07-m03-check.webp`, `p07-m03-start.webp`, `p07-m03-live.webp` (Docker stack, synthetic demo organization, simulator container on the venue field).
