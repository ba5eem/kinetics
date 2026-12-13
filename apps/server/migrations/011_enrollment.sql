-- P07-M04: secure enrollment. Invitations (QR code and short code, single-use, bound to one person),
-- session codes whose joins a coach approves, consent records, each device's registration record
-- (how it was enrolled, the disclosure its person acknowledged) and expiring device credentials.
-- Codes and polling tokens are never stored: only SHA-256 digests.

-- Consent to tracking during authorized sessions. For a roster athlete it is recorded by a coach from a
-- form or conversation outside Kinetics; for a participant in an adult developer test it is given on the
-- device itself. Withdrawing it stops that athlete's devices at once.
CREATE TABLE consent_record (
  id            text PRIMARY KEY,
  org_id        text NOT NULL REFERENCES organization(id),
  athlete_id    text REFERENCES roster_athlete(id) ON DELETE CASCADE,
  given_by      text NOT NULL CHECK (given_by IN ('athlete', 'parent_guardian', 'participant')),
  method        text NOT NULL CHECK (method IN ('paper_form', 'in_person', 'electronic', 'on_device', 'synthetic')),
  given_on      date NOT NULL,
  expires_on    date,
  note          text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 300),
  recorded_by   text NOT NULL,
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  withdrawn_at  timestamptz,
  withdrawn_by  text,
  synthetic     boolean NOT NULL,
  CHECK (expires_on IS NULL OR expires_on >= given_on),
  -- A roster athlete's consent is recorded by a coach; a participant's is given on the device.
  CHECK ((athlete_id IS NULL) = (given_by = 'participant')),
  CHECK ((given_by = 'participant') = (method = 'on_device')),
  -- A synthetic record says so in its method: it stands for no real person's consent.
  CHECK (synthetic = (method = 'synthetic') OR (method = 'on_device'))
);
CREATE INDEX consent_record_athlete ON consent_record (athlete_id, recorded_at DESC) WHERE athlete_id IS NOT NULL;

-- A code that enrolls a device into a session: an invitation for one person, or a session code.
CREATE TABLE enrollment (
  id                  text PRIMARY KEY,
  org_id              text NOT NULL REFERENCES organization(id),
  session_id          text NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  kind                text NOT NULL CHECK (kind IN ('invite', 'session_code')),
  code_hash           bytea NOT NULL UNIQUE,
  athlete_id          text REFERENCES roster_athlete(id) ON DELETE CASCADE,
  participant_label   text CHECK (participant_label IS NULL OR char_length(participant_label) BETWEEN 1 AND 60),
  participant_marker  text CHECK (participant_marker IS NULL OR char_length(participant_marker) BETWEEN 1 AND 3),
  created_by          text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  used_at             timestamptz,
  revoked_at          timestamptz,
  CHECK (kind = 'session_code' OR (athlete_id IS NULL) <> (participant_label IS NULL)),
  CHECK (kind = 'invite' OR (athlete_id IS NULL AND participant_label IS NULL)),
  CHECK ((participant_label IS NULL) = (participant_marker IS NULL)),
  CHECK (used_at IS NULL OR kind = 'invite')
);
CREATE INDEX enrollment_session ON enrollment (session_id, created_at DESC);

-- A join started with a session code, waiting for a coach. The device polls with a random token; the
-- credential is issued to that poll once the coach approves, so it is never stored.
CREATE TABLE enrollment_request (
  id                 text PRIMARY KEY,
  enrollment_id      text NOT NULL REFERENCES enrollment(id) ON DELETE CASCADE,
  session_id         text NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  athlete_id         text REFERENCES roster_athlete(id) ON DELETE CASCADE,
  label              text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
  marker             text NOT NULL CHECK (char_length(marker) BETWEEN 1 AND 3),
  poll_hash          bytea NOT NULL UNIQUE,
  match_code         text NOT NULL CHECK (match_code ~ '^[0-9]{4}$'),
  client_kind        text NOT NULL,
  client_label       text NOT NULL,
  capabilities       jsonb NOT NULL,
  expected_interval_s double precision NOT NULL,
  disclosure_version text NOT NULL,
  adult_self_test    boolean NOT NULL DEFAULT false,
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'collected')),
  device_id          text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  decided_by         text,
  decided_at         timestamptz
);
CREATE INDEX enrollment_request_session ON enrollment_request (session_id, created_at DESC);

-- How each device came to be in a session.
CREATE TABLE device_registration (
  session_id                  text NOT NULL,
  device_id                   text NOT NULL,
  method                      text NOT NULL CHECK (method IN ('coach', 'invite', 'session_code')),
  enrollment_id               text REFERENCES enrollment(id) ON DELETE SET NULL,
  client_kind                 text,
  client_label                text,
  disclosure_version          text,
  disclosure_acknowledged_at  timestamptz,
  identity_confirmed_at       timestamptz,
  consent_id                  text REFERENCES consent_record(id) ON DELETE SET NULL,
  approved_by                 text,
  enrolled_at                 timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, device_id),
  FOREIGN KEY (session_id, device_id) REFERENCES session_device(session_id, device_id) ON DELETE CASCADE,
  -- A device enrolled with a code was shown the disclosure and its person confirmed who they are.
  CHECK (method = 'coach' OR (disclosure_version IS NOT NULL AND disclosure_acknowledged_at IS NOT NULL AND identity_confirmed_at IS NOT NULL))
);

-- Devices registered before this milestone were registered by a coach.
INSERT INTO device_registration (session_id, device_id, method, enrolled_at)
SELECT session_id, device_id, 'coach', registered_at FROM session_device;

-- Device credentials now expire (they also stop when the session ends, as before).
ALTER TABLE device_credential ADD COLUMN expires_at timestamptz;
UPDATE device_credential SET expires_at = created_at + interval '12 hours';
ALTER TABLE device_credential ALTER COLUMN expires_at SET NOT NULL;

-- Failed code attempts are counted from the audit for the rate limit.
CREATE INDEX audit_event_enroll ON audit_event (action, at) WHERE action = 'enroll.attempt';
