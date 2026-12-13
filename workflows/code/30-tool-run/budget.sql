-- Agent calls so far for this investigation, and an identical earlier successful call (lib/tools.js budgetCheck).
-- args is built exactly like the investigation_steps.args that Summarize writes.
WITH c AS (SELECT $1::jsonb AS c)
SELECT
  (SELECT count(*) FROM investigation_steps s, c
    WHERE s.investigation_id = (c.c->>'id')::bigint AND s.phase = 'agent')::int AS used,
  (SELECT min(s.seq) FROM investigation_steps s, c
    WHERE s.investigation_id = (c.c->>'id')::bigint AND s.ok AND s.tool = c.c->>'tool' AND s.function = c.c->>'function'
      AND s.args = c.c->'args' AND (c.c->>'target' = '' OR s.target = c.c->>'target')) AS same_seq;
