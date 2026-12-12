-- P06-M04: planned versus executed plays. A rep is one run of a drawn play in a session,
-- aligned by the coach (snap time, ball spot, direction, who wore which device). Comparisons
-- are computed on request from the stored telemetry; nothing here is a measurement.
CREATE TABLE play_rep (
  id            text PRIMARY KEY,
  session_id    text NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  -- The playbook play it came from; kept as a copy (document, play_version) so later edits change nothing.
  play_id       text REFERENCES play(id) ON DELETE SET NULL,
  play_version  integer NOT NULL CHECK (play_version >= 1),
  document      jsonb NOT NULL,
  label         text CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 80),
  -- Device time of the snap.
  snap_at       timestamptz NOT NULL,
  -- Ball spot in the field frame (metres) and direction of attack (+1 toward +x).
  spot_x_m      double precision NOT NULL,
  spot_y_m      double precision NOT NULL,
  attack_dir    smallint NOT NULL CHECK (attack_dir IN (-1, 1)),
  spot_source   text NOT NULL CHECK (spot_source IN ('fitted', 'coach')),
  -- [{ playerId, deviceId }]
  assignments   jsonb NOT NULL,
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX play_rep_session ON play_rep (session_id, snap_at, id);
