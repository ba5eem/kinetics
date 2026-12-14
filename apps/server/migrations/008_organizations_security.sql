-- P07-M01: organizations, accounts, sign-in sessions, API tokens, device credentials and the access audit.
-- Every session, Lab team and playbook collection belongs to exactly one organization; data never crosses
-- organizations. Secrets are never stored: only SHA-256 digests of random tokens and scrypt password hashes.

CREATE TABLE organization (
  id          text PRIMARY KEY,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Data recorded before P07 belongs to one organization, claimed by the first administrator at setup.
INSERT INTO organization (id, name)
SELECT 'org_default', 'Kinetics'
WHERE EXISTS (SELECT 1 FROM session) OR EXISTS (SELECT 1 FROM lab_team) OR EXISTS (SELECT 1 FROM play_collection);

ALTER TABLE session ADD COLUMN org_id text REFERENCES organization(id);
UPDATE session SET org_id = 'org_default';
ALTER TABLE session ALTER COLUMN org_id SET NOT NULL;
CREATE INDEX session_org_started ON session (org_id, started_at DESC);

ALTER TABLE lab_team ADD COLUMN org_id text REFERENCES organization(id);
UPDATE lab_team SET org_id = 'org_default';
ALTER TABLE lab_team ALTER COLUMN org_id SET NOT NULL;

ALTER TABLE play_collection ADD COLUMN org_id text REFERENCES organization(id);
UPDATE play_collection SET org_id = 'org_default';
ALTER TABLE play_collection ALTER COLUMN org_id SET NOT NULL;

CREATE TABLE account (
  id                   text PRIMARY KEY,
  org_id               text NOT NULL REFERENCES organization(id),
  -- Sign-in name, unique across the install (no email address is needed).
  username             text NOT NULL CHECK (username ~ '^[a-z0-9][a-z0-9._-]{2,39}$'),
  display_name         text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 80),
  -- scrypt$<log2 N>$<r>$<p>$<salt>$<hash> (base64url)
  password_hash        text NOT NULL,
  role                 text NOT NULL CHECK (role IN ('admin', 'coach', 'viewer')),
  disabled             boolean NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  password_changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX account_username ON account (username);
CREATE INDEX account_org ON account (org_id);

-- A browser's sign-in. The cookie holds a random token; only its digest is stored.
CREATE TABLE auth_session (
  token_hash    bytea PRIMARY KEY,
  account_id    text NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz
);
CREATE INDEX auth_session_account ON auth_session (account_id);

-- Tokens for scripts and tools (the phantom simulator, tests). A token acts as its account,
-- with at most the role it was issued with.
CREATE TABLE api_token (
  id            text PRIMARY KEY,
  org_id        text NOT NULL REFERENCES organization(id),
  account_id    text NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  role          text NOT NULL CHECK (role IN ('admin', 'coach', 'viewer')),
  token_hash    bytea NOT NULL UNIQUE,
  -- Last four characters, to recognise a token in a list.
  hint          text NOT NULL,
  -- Issued by the server for its own work (a Simulation Lab run), not by a person; not listed for administrators.
  internal      boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz,
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
CREATE INDEX api_token_org ON api_token (org_id, created_at DESC);

-- A device's permission to send telemetry for one device in one session. It stops working
-- when the session ends (checked on every batch) or when revoked.
CREATE TABLE device_credential (
  token_hash   bytea PRIMARY KEY,
  org_id       text NOT NULL REFERENCES organization(id),
  session_id   text NOT NULL,
  device_id    text NOT NULL,
  issued_by    text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  FOREIGN KEY (session_id, device_id) REFERENCES session_device(session_id, device_id) ON DELETE CASCADE
);
CREATE INDEX device_credential_device ON device_credential (session_id, device_id);

-- Access audit: sign-ins, administrative changes, credentials, exports and reads of athlete history.
-- Never holds a password or a token.
CREATE TABLE audit_event (
  id           bigserial PRIMARY KEY,
  org_id       text REFERENCES organization(id),
  at           timestamptz NOT NULL DEFAULT now(),
  actor_id     text,
  actor_label  text NOT NULL,
  action       text NOT NULL,
  outcome      text NOT NULL CHECK (outcome IN ('ok', 'denied', 'failed')),
  target_type  text,
  target_id    text,
  detail       jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_event_org_at ON audit_event (org_id, at DESC, id DESC);
CREATE INDEX audit_event_signin ON audit_event (action, target_id, at) WHERE action = 'auth.signin';
