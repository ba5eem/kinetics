-- P08-R01 (audit #154): a roster athlete's device that was removed from a session (or whose permission expired) can
-- be replaced by a new device in the same session. The replaced device keeps its row, samples and athlete id (the
-- athlete's history stays whole) and is marked replaced; only one device per athlete and session is current.
ALTER TABLE session_device ADD COLUMN replaced_at timestamptz;
ALTER TABLE session_device ADD COLUMN replaced_by text;
ALTER TABLE session_device DROP CONSTRAINT session_device_athlete_unique;
CREATE UNIQUE INDEX session_device_athlete_current ON session_device (session_id, athlete_id) WHERE replaced_at IS NULL;
