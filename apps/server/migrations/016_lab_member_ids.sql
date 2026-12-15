-- P08-R01 (audit #272): every member of a Simulation Lab team gets a stable id, the athlete id of the runs cast from
-- it from now on (it survives renaming, renumbering and reordering). Runs already made keep their own copy of the team
-- and the athlete ids they recorded.
UPDATE lab_team t SET members = (
  SELECT jsonb_agg(CASE WHEN m ? 'id' THEN m ELSE m || jsonb_build_object('id', 'mbr_' || substr(md5(t.id || ':' || ord || ':' || random()::text), 1, 12)) END ORDER BY ord)
  FROM jsonb_array_elements(t.members) WITH ORDINALITY AS e(m, ord)
)
WHERE jsonb_typeof(members) = 'array' AND jsonb_array_length(members) > 0;
