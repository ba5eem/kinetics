-- P07-M02: teams, seasons, rosters, device assignments, practices and games, attendance, notes and substitutions.
-- An organization is the school or club. Athletes are identified by an identifier the school controls
-- (never an email address); the database stores only what coaching needs: a display name, jersey and positions.
--
-- Until the owner authorizes real student data, every team and athlete record is synthetic: the CHECKs below
-- keep that visible in the data model (the same approach as session purpose, D-017). Lifting it is a later
-- migration, made only after that authorization.

CREATE TABLE team (
  id          text PRIMARY KEY,
  org_id      text NOT NULL REFERENCES organization(id),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  sport       text NOT NULL DEFAULT 'american_football',
  -- e.g. Varsity, JV, Freshman, U14. NULL = not given.
  level       text CHECK (level IS NULL OR char_length(level) BETWEEN 1 AND 30),
  synthetic   boolean NOT NULL CHECK (synthetic),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name)
);

CREATE TABLE season (
  id          text PRIMARY KEY,
  team_id     text NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  starts_on   date NOT NULL,
  ends_on     date,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  UNIQUE (team_id, name)
);
CREATE INDEX season_team ON season (team_id, starts_on DESC);

-- A person on the organization's rosters. school_ref is assigned and controlled by the school (a student
-- number, or any code the school chooses); it is unique within the organization and never an email address.
CREATE TABLE roster_athlete (
  id            text PRIMARY KEY,
  org_id        text NOT NULL REFERENCES organization(id),
  school_ref    text NOT NULL CHECK (school_ref ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$'),
  display_name  text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 60),
  synthetic     boolean NOT NULL CHECK (synthetic),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, school_ref)
);

-- An athlete on a season's roster, with the jersey, positions and tracking device for that season.
CREATE TABLE roster_entry (
  season_id   text NOT NULL REFERENCES season(id) ON DELETE CASCADE,
  athlete_id  text NOT NULL REFERENCES roster_athlete(id) ON DELETE CASCADE,
  -- Digits only; NULL = not given. Duplicate numbers are allowed (rules on them differ by sport and level).
  jersey      text CHECK (jersey IS NULL OR jersey ~ '^[0-9]{1,3}$'),
  positions   text[] NOT NULL DEFAULT '{}' CHECK (cardinality(positions) <= 4),
  -- The device this athlete wears in this season's sessions. NULL = none assigned.
  device_id   text CHECK (device_id IS NULL OR device_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season_id, athlete_id),
  UNIQUE (season_id, device_id)
);
CREATE INDEX roster_entry_athlete ON roster_entry (athlete_id);

-- Practices and games are sessions of a season.
ALTER TABLE session ADD COLUMN season_id text REFERENCES season(id) ON DELETE SET NULL;
ALTER TABLE session ADD COLUMN kind text NOT NULL DEFAULT 'other' CHECK (kind IN ('practice', 'game', 'other'));
ALTER TABLE session ADD COLUMN opponent text CHECK (opponent IS NULL OR char_length(opponent) BETWEEN 1 AND 80);
ALTER TABLE session ADD CONSTRAINT session_opponent_game CHECK (opponent IS NULL OR kind = 'game');
CREATE INDEX session_season ON session (season_id, started_at DESC) WHERE season_id IS NOT NULL;

-- Attendance a coach recorded. No row = not recorded (never assumed present or absent).
CREATE TABLE attendance (
  session_id   text NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  athlete_id   text NOT NULL REFERENCES roster_athlete(id) ON DELETE CASCADE,
  status       text NOT NULL CHECK (status IN ('present', 'late', 'excused', 'absent')),
  recorded_by  text NOT NULL,
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, athlete_id)
);
CREATE INDEX attendance_athlete ON attendance (athlete_id);

-- Coaching notes about a session, or about one athlete in it.
CREATE TABLE session_note (
  id          bigserial PRIMARY KEY,
  session_id  text NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  athlete_id  text REFERENCES roster_athlete(id) ON DELETE CASCADE,
  body        text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  author      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX session_note_session ON session_note (session_id, id);
CREATE INDEX session_note_athlete ON session_note (athlete_id) WHERE athlete_id IS NOT NULL;

-- Substitutions in a game: who came on, who went off, at a moment on the session's timeline.
CREATE TABLE substitution (
  id              bigserial PRIMARY KEY,
  session_id      text NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  t               timestamptz NOT NULL,
  athlete_in      text REFERENCES roster_athlete(id) ON DELETE CASCADE,
  athlete_out     text REFERENCES roster_athlete(id) ON DELETE CASCADE,
  author          text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (athlete_in IS NOT NULL OR athlete_out IS NOT NULL),
  CHECK (athlete_in IS DISTINCT FROM athlete_out)
);
CREATE INDEX substitution_session ON substitution (session_id, t, id);
CREATE INDEX substitution_in ON substitution (athlete_in) WHERE athlete_in IS NOT NULL;
CREATE INDEX substitution_out ON substitution (athlete_out) WHERE athlete_out IS NOT NULL;
