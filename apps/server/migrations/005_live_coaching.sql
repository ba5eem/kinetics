-- P04-M01: live coaching experience.

-- Team membership and playing position of the athlete a device is bound to.
-- Both optional: NULL means not given (never guessed).
ALTER TABLE session_device ADD COLUMN team text CHECK (team IS NULL OR char_length(team) BETWEEN 1 AND 40);
ALTER TABLE session_device ADD COLUMN playing_position text
  CHECK (playing_position IS NULL OR char_length(playing_position) BETWEEN 1 AND 8);

-- Session events: moments a coach marks, and drills starting and ending.
-- t is the moment on the session's data timeline (device time) the event refers to;
-- created_at is when the server recorded it.
CREATE TABLE session_event (
  id          bigserial PRIMARY KEY,
  session_id  text NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('mark', 'drill_start', 'drill_end')),
  t           timestamptz NOT NULL,
  label       text CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 80),
  device_id   text,
  source      text NOT NULL CHECK (source IN ('coach', 'simulator')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'drill_start' OR label IS NOT NULL),
  FOREIGN KEY (session_id, device_id) REFERENCES session_device (session_id, device_id) ON DELETE CASCADE
);
CREATE INDEX session_event_session_t ON session_event (session_id, t, id);
