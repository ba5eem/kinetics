-- P01-M01: sessions, registered devices and raw telemetry samples.
-- Units are SI. Unknown measurements are NULL, never 0 (DECISIONS.md D-008).

CREATE TABLE session (
  id                 text PRIMARY KEY,
  name               text NOT NULL,
  sport              text NOT NULL DEFAULT 'american_football',
  synthetic          boolean NOT NULL,
  field_origin_lat   double precision NOT NULL,
  field_origin_lon   double precision NOT NULL,
  field_bearing_deg  double precision NOT NULL,
  started_at         timestamptz NOT NULL DEFAULT now(),
  ended_at           timestamptz
);

CREATE TABLE session_device (
  session_id           text NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  device_id            text NOT NULL,
  athlete_label        text NOT NULL,
  capabilities         jsonb NOT NULL,
  expected_interval_s  double precision NOT NULL CHECK (expected_interval_s > 0),
  synthetic            boolean NOT NULL,
  registered_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, device_id)
);

CREATE TABLE telemetry_sample (
  session_id        text NOT NULL,
  device_id         text NOT NULL,
  seq               bigint NOT NULL,
  device_time       timestamptz NOT NULL,
  received_at       timestamptz NOT NULL,
  lat               double precision,
  lon               double precision,
  x_m               double precision,
  y_m               double precision,
  h_acc_m           double precision,
  speed_mps         double precision,
  speed_acc_mps     double precision,
  heading_deg       double precision,
  heading_acc_deg   double precision,
  hr_bpm            double precision,
  battery           double precision,
  source            jsonb NOT NULL,
  synthetic         boolean NOT NULL,
  -- Idempotent ingestion: a resent sample is a duplicate, never a second row.
  PRIMARY KEY (session_id, device_id, seq),
  FOREIGN KEY (session_id, device_id) REFERENCES session_device(session_id, device_id) ON DELETE CASCADE
);

-- Replay reads samples in device-time order (out-of-order arrivals are sorted at read time).
CREATE INDEX telemetry_sample_replay_idx ON telemetry_sample (session_id, device_id, device_time, seq);
