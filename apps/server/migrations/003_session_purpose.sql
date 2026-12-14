-- P01-M04: why a session exists. Until P07 security work is approved, a real
-- (non-synthetic) session may only be an adult developer's own test.
ALTER TABLE session ADD COLUMN purpose text;
UPDATE session SET purpose = CASE WHEN synthetic THEN 'synthetic_demo' ELSE 'developer_test' END;
ALTER TABLE session ALTER COLUMN purpose SET NOT NULL;
ALTER TABLE session ADD CONSTRAINT session_purpose_check CHECK (
  (purpose = 'synthetic_demo' AND synthetic) OR (purpose = 'developer_test' AND NOT synthetic)
);
