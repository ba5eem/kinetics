-- P08-R01 (audit #105): align audit_event indexes with /v1/audit keyset pagination (org_id, id DESC)
-- and category-prefix filtering (split_part(action, '.', 1)).
-- Dropping the unused (org_id, at DESC, id DESC) index keeps net write overhead to one additional B-tree
-- entry per audit insert while bounding filtered and unfiltered pages to O(limit) index reads.

DROP INDEX IF EXISTS audit_event_org_at;

CREATE INDEX audit_event_org_id ON audit_event (org_id, id DESC);

CREATE INDEX audit_event_org_category_id ON audit_event (org_id, split_part(action, '.', 1), id DESC);
