-- P01-M02: multi-athlete telemetry.
-- Devices are bound to an opaque athlete identifier (no personal data), carry a
-- short field marker, and keep per-device data-quality counters.

ALTER TABLE session_device ADD COLUMN athlete_id text;
UPDATE session_device SET athlete_id = device_id WHERE athlete_id IS NULL;
ALTER TABLE session_device ALTER COLUMN athlete_id SET NOT NULL;
ALTER TABLE session_device ADD CONSTRAINT session_device_athlete_unique UNIQUE (session_id, athlete_id);

ALTER TABLE session_device ADD COLUMN athlete_marker text NOT NULL DEFAULT '?';
ALTER TABLE session_device ADD COLUMN accepted_count bigint NOT NULL DEFAULT 0;
ALTER TABLE session_device ADD COLUMN duplicate_count bigint NOT NULL DEFAULT 0;
ALTER TABLE session_device ADD COLUMN late_count bigint NOT NULL DEFAULT 0;
-- Newest device time stored for this device; a sample older than this on arrival is "late".
ALTER TABLE session_device ADD COLUMN max_device_time timestamptz;

UPDATE session_device d SET
  accepted_count = s.n,
  max_device_time = s.max_t
FROM (SELECT session_id, device_id, count(*) AS n, max(device_time) AS max_t
      FROM telemetry_sample GROUP BY session_id, device_id) s
WHERE s.session_id = d.session_id AND s.device_id = d.device_id;

-- How the device reported position: 'geographic' (lat/lon) or 'field' (local x/y). NULL = no position.
ALTER TABLE telemetry_sample ADD COLUMN position_input text
  CHECK (position_input IN ('geographic', 'field'));
UPDATE telemetry_sample SET position_input = 'geographic' WHERE lat IS NOT NULL;
-- Whether this sample arrived after a newer one from the same device had been stored.
ALTER TABLE telemetry_sample ADD COLUMN late boolean NOT NULL DEFAULT false;
