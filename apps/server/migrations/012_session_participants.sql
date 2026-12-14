-- Audit #106: who belongs to a season's practice or game, kept apart from the season's roster, which keeps
-- changing. A session's record (attendance totals, the sheet, notes, substitutions, corrections) is about its
-- participants: the roster while the session runs, frozen when it ends. Someone added to the roster later is
-- not counted in finished sessions unless a coach adds them to that session's record explicitly ('late').
-- The jersey and positions are kept as they were, so later roster edits do not rewrite history. Deleting an
-- athlete's record (administrators) still deletes these rows with everything else about them.
CREATE TABLE session_participant (
  session_id  text NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  athlete_id  text NOT NULL REFERENCES roster_athlete(id) ON DELETE CASCADE,
  jersey      text CHECK (jersey IS NULL OR jersey ~ '^[0-9]{1,3}$'),
  positions   text[] NOT NULL DEFAULT '{}' CHECK (cardinality(positions) <= 4),
  -- 'roster': on the season's roster while the session ran; 'late': added to a finished session by a coach;
  -- 'recorded': named in the session's records when this table was created (migration backfill).
  source      text NOT NULL CHECK (source IN ('roster', 'late', 'recorded')),
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, athlete_id)
);
CREATE INDEX session_participant_athlete ON session_participant (athlete_id);

-- Backfill from what is known. Roster entries have no history: a finished session takes the entries added
-- before it ended; a running one takes the whole roster.
INSERT INTO session_participant (session_id, athlete_id, jersey, positions, source)
SELECT x.id, e.athlete_id, e.jersey, e.positions, 'roster'
FROM session x JOIN roster_entry e ON e.season_id = x.season_id
WHERE x.ended_at IS NULL OR e.added_at <= x.ended_at
ON CONFLICT DO NOTHING;
-- Anyone the session's records already name (attendance, notes, substitutions, devices bound to them).
INSERT INTO session_participant (session_id, athlete_id, source)
SELECT r.session_id, r.athlete_id, 'recorded' FROM (
  SELECT session_id, athlete_id FROM attendance
  UNION SELECT session_id, athlete_id FROM session_note WHERE athlete_id IS NOT NULL
  UNION SELECT session_id, athlete_in FROM substitution WHERE athlete_in IS NOT NULL
  UNION SELECT session_id, athlete_out FROM substitution WHERE athlete_out IS NOT NULL
  UNION SELECT d.session_id, d.athlete_id FROM session_device d JOIN roster_athlete a ON a.id = d.athlete_id
) r JOIN session x ON x.id = r.session_id
WHERE x.season_id IS NOT NULL
ON CONFLICT DO NOTHING;

-- Audit #107: deleting a team or season deletes the attendance of its sessions (docs/teams.md). Earlier
-- versions left it behind, attached to sessions that no longer have a season. Attendance can only be recorded
-- for a session of a season, so attendance on a session without one is exactly that leftover: delete it.
DELETE FROM attendance a USING session x WHERE x.id = a.session_id AND x.season_id IS NULL;
