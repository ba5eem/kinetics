-- Audit batch server-02 (P08-R01): versions for concurrent edits, stable team grouping, consent periods and
-- approved joins that wait for their device.

-- #109: every roster entry carries a version; any change takes a new value from one sequence, so an entry that
-- was removed and added again never repeats a version a stale screen still holds. Updates and removals name
-- the version they replace (409 otherwise).
CREATE SEQUENCE roster_entry_version_seq;
ALTER TABLE roster_entry ADD COLUMN version bigint NOT NULL DEFAULT nextval('roster_entry_version_seq');

-- #111: an athlete's display name is shared by every roster they are on. Renaming it is deliberate and names
-- the version the coach saw.
ALTER TABLE roster_athlete ADD COLUMN version bigint NOT NULL DEFAULT 1;

-- #110: devices bound to a managed team's roster record the team's stable id. Analytics groups them by it,
-- so a long name (team names may be 80 characters) or a rename never merges or splits a team. The label
-- column takes the full team name for them (free-form labels sent by devices stay at most 40 characters).
ALTER TABLE session_device ADD COLUMN team_id text;
ALTER TABLE session_device DROP CONSTRAINT IF EXISTS session_device_team_check;
ALTER TABLE session_device ADD CONSTRAINT session_device_team_check CHECK (team IS NULL OR char_length(team) BETWEEN 1 AND 80);
CREATE INDEX session_device_team_id ON session_device (team_id) WHERE team_id IS NOT NULL;

-- #131, #132: a field's calibration revision. 0 = never calibrated; each saved calibration adds one. A
-- calibration or deletion names the revision it replaces.
ALTER TABLE field ADD COLUMN calibration_revision integer NOT NULL DEFAULT 0;
UPDATE field SET calibration_revision = 1 WHERE calibration_method IS NOT NULL;

-- #150: a consent record replaced on purpose by a newer, overlapping one. A superseded record is history: it no
-- longer counts as current.
ALTER TABLE consent_record ADD COLUMN superseded_at timestamptz;
ALTER TABLE consent_record ADD COLUMN superseded_by text REFERENCES consent_record(id) ON DELETE SET NULL;

-- #152: an approved join waits a bounded time for its device to collect the credential. A coach can cancel it;
-- an uncollected approval expires. Both release the device registration that was reserved for it.
ALTER TABLE enrollment_request ADD COLUMN collect_by timestamptz;
ALTER TABLE enrollment_request DROP CONSTRAINT IF EXISTS enrollment_request_status_check;
ALTER TABLE enrollment_request ADD CONSTRAINT enrollment_request_status_check
  CHECK (status IN ('pending', 'approved', 'denied', 'collected', 'cancelled', 'expired'));
UPDATE enrollment_request SET collect_by = decided_at + interval '10 minutes' WHERE status = 'approved';

-- #110: devices already bound to a managed team's roster (their athlete id is a roster athlete's) take its id.
UPDATE session_device d SET team_id = se.team_id
FROM session x JOIN season se ON se.id = x.season_id
WHERE x.id = d.session_id AND EXISTS (SELECT 1 FROM roster_athlete a WHERE a.id = d.athlete_id);
