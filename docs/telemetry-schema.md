# Telemetry schema `kinetics.telemetry/1`

**Status:** P01-M02, 2026-12-11. Source of truth: `packages/telemetry/src/schema.ts` (zod) and `packages/telemetry/src/api.ts` (response types). This page explains them; if they disagree, the code wins and this page is a bug.

All units are SI. All times are ISO 8601 with an offset and are stored as UTC. Unknown is `null` (or omitted, which becomes `null`). Unknown is never `0` (D-008).

## 1. Versioning

Every telemetry batch names its schema: `"schema": "kinetics.telemetry/1"`. The server accepts exactly one version. A breaking change bumps the number. `/0` (P01-M01) is no longer accepted: its device registration had no athlete identifier.

## 2. Session and device registration

Telemetry is accepted only from a device registered to an open session (D-016).

`POST /v1/sessions` (token required) creates a session. Besides `name`, `sport` and `field` (`originLat`, `originLon`, `bearingDeg`), it takes:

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

## 3. Telemetry batch

`POST /v1/telemetry` with `Authorization: Bearer <token>`. One request carries 1–500 samples from one device.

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
- 409: the session has ended.
- 401: bad token.

### Handling imperfect telemetry

| Case | Behaviour |
|---|---|
| **Missing** values | Stored as `NULL`. Rendered as "—" with a reason: "no sensor" (not capable), "no reading", "not reported" (battery not capable), or "! no fix" (no position). |
| **Duplicate** (same session, device and `seq`) | Ignored (`ON CONFLICT DO NOTHING`) and counted in the device's `duplicates`. Stored data and metrics are unaffected. |
| **Delayed / out-of-order** (`t` older than the newest stored sample from that device, or older than an earlier sample in the same batch) | Stored, flagged `late = true`, counted in `late`. It is never shown as the current live position. Replay orders by `device_time, seq`. Detection runs under a row lock on the device, so concurrent batches are counted exactly. |
| **Stale** | No data for more than 3× `expectedIntervalS`: the device is `stale`. After 10× it is `offline`. Its last-known position is drawn hollow and dashed, and its values are marked "last known", never as live. |
| **Invalid** | Rejected as above. A phantom drops a rejected batch instead of retrying it forever. |

Response: `202 {"accepted": n, "duplicates": m}`.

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
| `snapshot` | First message on every (re)connect. Holds every device's registration, counters, state (`live` / `stale` / `offline`), `lastReceivedAt` and newest sample. |
| `updates` | Coalesced every ~100 ms. It holds one entry per device that sent data: the newest *current* sample (or `null` if only late samples arrived), the counters and `lastReceivedAt`. One message serves 22 athletes, whatever the sensor rate. |
| `connection` | A device changed state. |
| `device_registered` | A device joined the session. |
| `session_ended` | The session ended. Pending updates are flushed first. |

## 6. Replay (`GET /v1/sessions/:id/trajectory`)

Returns every stored sample per device, ordered by device time, then `seq`. `truncated: true` means the 200 000-row limit was reached. The result is then the complete time-ordered prefix of the session for every device, and the replay view says so. The replay view steps between stored samples without interpolating. It applies the same stale (3×) and offline (10×) thresholds to gaps in device time (D-019).

Measured payload (2026-12-11, Docker stack): 262 772 bytes for 855 samples (about 307 bytes per sample, uncompressed JSON). Extrapolated, 22 athletes at 1 Hz produce about 24 MB per hour, which is too much for a long session on an iPad. A compact format or windowed loading is a P10 item once measured on real hardware.

## 6a. Export (`GET /v1/sessions/:id/export?format=csv|json`, P03-M04)

Every stored sample of a session, ordered by device and sequence number; needs the ingestion token. Units are in the CSV column names. Unknown values are empty (CSV) or `null` (JSON), never 0. Every row carries `synthetic` and its provenance (`position_source`, `hr_source`). The JSON format `kinetics.export/1` adds the session, the devices, a notice and, for Simulation Lab sessions, the full run specification. See [`simulation-lab.md`](simulation-lab.md) §4.

## 7. Known limitations
- The stale (3×) and offline (10×) multipliers, the 5-minute clock tolerance and the 100 ms coalescing interval are assumptions. Tune them with real devices.
- "Last seen" ages in the browser compare server receive time with the browser clock. Clock skew between the two shifts the displayed age.
- Phantom heart rate is **synthetic**, from the P03-M03 physiology model (`source.hr = "synthetic.hr-model/1"`; `docs/physiology.md`). It is illustrative, never measured, and not for medical use. Sessions recorded before P03-M03 carry the older test signal (`phantom.test-signal`). Stored and live samples expose this provenance as `hrSource`, and `hrProvenance()` classifies it.
- Authentication is a single development token until P07.
