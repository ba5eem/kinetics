-- P07-M03: venues, fields and GPS-to-field calibration (D-043, docs/fields.md).
-- A venue is a place an organization plays or practises; it has one or more fields. A field is a rectangle of
-- known size (American football, soccer or a custom area); its calibration says where that rectangle lies on the
-- Earth: the WGS84 position of corner A (the field-frame origin) and the bearing of the length (+x).
--
-- A session started on a field copies the field's calibration (session.field_*), so recalibrating a field later
-- never moves what an earlier session recorded. session.field_id says which field it came from.

CREATE TABLE venue (
  id          text PRIMARY KEY,
  org_id      text NOT NULL REFERENCES organization(id),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  -- Free text for coaches, e.g. "behind the gym". NULL = none. Not an address field: no geocoding happens.
  notes       text CHECK (notes IS NULL OR char_length(notes) BETWEEN 1 AND 300),
  -- A synthetic venue is fictional: its positions are made up for demonstrations and tests.
  synthetic   boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name)
);

CREATE TABLE field (
  id            text PRIMARY KEY,
  venue_id      text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  kind          text NOT NULL CHECK (kind IN ('american_football', 'soccer', 'custom')),
  length_m      double precision NOT NULL CHECK (length_m BETWEEN 10 AND 300),
  width_m       double precision NOT NULL CHECK (width_m BETWEEN 10 AND 300),
  -- Calibration. All NULL = not calibrated yet.
  calibration_method text CHECK (calibration_method IN ('corners', 'manual')),
  origin_lat    double precision CHECK (origin_lat BETWEEN -90 AND 90),
  origin_lon    double precision CHECK (origin_lon BETWEEN -180 AND 180),
  bearing_deg   double precision CHECK (bearing_deg >= 0 AND bearing_deg < 360),
  -- Fit diagnostics for 'corners' (metres; scale unitless). rms_m NULL with two points (nothing to check against).
  rms_m         double precision,
  max_residual_m double precision,
  fit_scale     double precision,
  -- Where a manual origin came from (the corners' sources are per point).
  manual_source text CHECK (manual_source IN ('surveyed', 'walked', 'map', 'synthetic')),
  calibrated_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((calibration_method IS NULL) = (origin_lat IS NULL) AND (origin_lat IS NULL) = (origin_lon IS NULL)
         AND (origin_lon IS NULL) = (bearing_deg IS NULL) AND (bearing_deg IS NULL) = (calibrated_at IS NULL)),
  CHECK ((calibration_method = 'manual') = (manual_source IS NOT NULL)),
  UNIQUE (venue_id, name)
);
CREATE INDEX field_venue_idx ON field (venue_id);

-- The measured corners behind a 'corners' calibration, kept so a coach can see and re-check them.
CREATE TABLE field_reference_point (
  field_id    text NOT NULL REFERENCES field(id) ON DELETE CASCADE,
  corner      text NOT NULL CHECK (corner IN ('A', 'B', 'C', 'D')),
  lat         double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lon         double precision NOT NULL CHECK (lon BETWEEN -180 AND 180),
  -- How the position was obtained: a survey, a GNSS receiver held on the corner, or read off a map.
  source      text NOT NULL CHECK (source IN ('surveyed', 'walked', 'map', 'synthetic')),
  -- The horizontal accuracy the source reported, metres. NULL = not reported (never 0).
  accuracy_m  double precision CHECK (accuracy_m IS NULL OR accuracy_m > 0),
  residual_m  double precision NOT NULL,
  PRIMARY KEY (field_id, corner)
);

ALTER TABLE session ADD COLUMN field_id text REFERENCES field(id) ON DELETE SET NULL;
CREATE INDEX session_field_idx ON session (field_id);
