-- Audit batch server-03 (P08-R01): how far a Simulation Lab run's simulated clock actually got.
--
-- #271: a run that was stopped, failed or interrupted early covers less than its planned duration. Its analytics
-- (whole-session window, quality denominators) end where the simulation ended, not at the planned end.
-- #270: written in the same transaction that ends the run's session.
ALTER TABLE lab_run ADD COLUMN sim_elapsed_s double precision CHECK (sim_elapsed_s IS NULL OR sim_elapsed_s >= 0);

-- Runs that finished before this migration: the elapsed time they recorded.
UPDATE lab_run SET sim_elapsed_s = LEAST(duration_s, GREATEST(0, (result->>'simElapsedS')::double precision))
WHERE status NOT IN ('running', 'paused') AND result ? 'simElapsedS' AND jsonb_typeof(result->'simElapsedS') = 'number';

-- Ended runs without one (interrupted by a restart): conservatively, up to the last stored sample (0 without data).
UPDATE lab_run r SET sim_elapsed_s = LEAST(r.duration_s, GREATEST(0, COALESCE(
  (SELECT EXTRACT(EPOCH FROM max(t.device_time) - r.sim_start) FROM telemetry_sample t WHERE t.session_id = r.session_id), 0)))
WHERE r.status NOT IN ('running', 'paused') AND r.sim_elapsed_s IS NULL;
