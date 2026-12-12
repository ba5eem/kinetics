-- P06-M03: digital playbook. Plays are the coach's intended movement (a drawing),
-- not telemetry: no athlete is named in them, only positions (QB, X, M…).

CREATE TABLE play_collection (
  id          text PRIMARY KEY,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 300),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE play (
  id            text PRIMARY KEY,
  collection_id text NOT NULL REFERENCES play_collection(id) ON DELETE CASCADE,
  -- Order of the play in its collection (0 first).
  position      integer NOT NULL CHECK (position >= 0),
  -- The play document (packages/playbook, schema "kinetics.play/1"), validated by the API.
  document      jsonb NOT NULL,
  -- Incremented on every change; a change must name the version it replaces.
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX play_collection_position ON play (collection_id, position, id);
