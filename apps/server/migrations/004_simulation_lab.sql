-- P03-M04: Simulation Lab. Virtual teams of SYNTHETIC athletes and simulation runs.
-- A lab run always owns a new synthetic session (synthetic_demo); the trigger below
-- refuses any other link, so lab data and real data can never mix.

CREATE TABLE lab_team (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  -- [{ number, name, position, topSpeedMps, accelMps2, hrMaxBpm, hrRestBpm, vo2max }], all synthetic.
  members     jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE lab_run (
  id               text PRIMARY KEY,
  name             text NOT NULL,
  session_id       text NOT NULL UNIQUE REFERENCES session(id) ON DELETE CASCADE,
  -- Everything that decides the telemetry: scenario, minutes, seed, team snapshot, device settings, failures.
  spec             jsonb NOT NULL,
  -- The team the run was cast from (id and name at the time), or NULL.
  team             jsonb,
  -- Simulated time of the first sample. Reproductions reuse it.
  sim_start        timestamptz NOT NULL,
  duration_s       double precision NOT NULL,
  -- [{ index, deviceId, athleteLabel, marker, role }]
  devices          jsonb NOT NULL,
  rate             double precision NOT NULL,
  status           text NOT NULL CHECK (status IN ('running', 'paused', 'completed', 'stopped', 'interrupted', 'failed')),
  -- Failures injected while running: [{ device, atS, durationS, wallAt }]. Reproductions replay them.
  injections       jsonb NOT NULL DEFAULT '[]',
  reproduced_from  text REFERENCES lab_run(id) ON DELETE SET NULL,
  result           jsonb,
  error            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  ended_at         timestamptz
);
CREATE INDEX lab_run_created_idx ON lab_run (created_at DESC);

CREATE FUNCTION lab_run_synthetic_only() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM session WHERE id = NEW.session_id AND synthetic AND purpose = 'synthetic_demo') THEN
    RAISE EXCEPTION 'lab runs may only use synthetic sessions (session %)', NEW.session_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER lab_run_synthetic_only BEFORE INSERT OR UPDATE OF session_id ON lab_run
  FOR EACH ROW EXECUTE FUNCTION lab_run_synthetic_only();
