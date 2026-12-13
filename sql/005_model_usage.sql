-- Model usage read from finished n8n executions (HLA 47): one row per execution and model node.
ALTER TABLE model_usage ADD COLUMN IF NOT EXISTS execution_id bigint;
ALTER TABLE model_usage ADD COLUMN IF NOT EXISTS node text;
ALTER TABLE model_usage ADD COLUMN IF NOT EXISTS calls integer;
ALTER TABLE model_usage ADD COLUMN IF NOT EXISTS trend_run_id bigint REFERENCES trend_runs(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS model_usage_execution_node_idx ON model_usage (execution_id, node);

-- p: {execution_id, task, at, investigation_id?, trend_run_id?, answered_model?, written_without_tools?,
--     rows: [{node, provider, model, calls, input_tokens, output_tokens, duration_ms, cost, ok}]}
-- Idempotent: an execution already recorded is skipped. The investigation gets the summed tokens and
-- cost, and its model becomes the model that answered (the "(written without tools: ...)" note kept;
-- "none (evidence only)" left as is).
CREATE OR REPLACE FUNCTION agent_usage_save(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  iid bigint := NULLIF(p->>'investigation_id', '')::bigint;
  inc_id bigint;
  added int;
  ans text := NULLIF(p->>'answered_model', '');
BEGIN
  IF iid IS NOT NULL THEN
    SELECT incident_id INTO inc_id FROM investigations WHERE id = iid;
    IF NOT FOUND THEN iid := NULL; END IF;
  END IF;
  WITH ins AS (
    INSERT INTO model_usage (at, task, provider, model, node, calls, input_tokens, output_tokens, duration_ms, cost, ok,
                             incident_id, investigation_id, trend_run_id, execution_id)
    SELECT COALESCE((p->>'at')::timestamptz, now()), p->>'task', x->>'provider', x->>'model', x->>'node', (x->>'calls')::int,
           (x->>'input_tokens')::int, (x->>'output_tokens')::int, (x->>'duration_ms')::int, (x->>'cost')::numeric,
           COALESCE((x->>'ok')::boolean, true), inc_id, iid,
           (SELECT id FROM trend_runs WHERE id = NULLIF(p->>'trend_run_id', '')::bigint), (p->>'execution_id')::bigint
    FROM jsonb_array_elements(COALESCE(p->'rows', '[]'::jsonb)) x
    ON CONFLICT (execution_id, node) DO NOTHING
    RETURNING 1)
  SELECT count(*) INTO added FROM ins;
  IF iid IS NOT NULL THEN
    UPDATE investigations i SET
      input_tokens = u.input_tokens, output_tokens = u.output_tokens, cost = u.cost,
      model = CASE
        WHEN ans IS NULL OR i.model LIKE 'none%' THEN i.model
        WHEN position('(written without tools' IN COALESCE(i.model, '')) > 0 THEN ans || ' ' || substr(i.model, position('(written without tools' IN i.model))
        ELSE ans END
    FROM (SELECT COALESCE(sum(input_tokens), 0)::int AS input_tokens, COALESCE(sum(output_tokens), 0)::int AS output_tokens,
                 COALESCE(sum(cost), 0) AS cost
          FROM model_usage WHERE investigation_id = iid) u
    WHERE i.id = iid;
  END IF;
  RETURN jsonb_build_object('execution_id', (p->>'execution_id')::bigint, 'rows_added', added, 'investigation_id', iid);
END
$$;

INSERT INTO schema_migrations (version) VALUES ('005_model_usage') ON CONFLICT DO NOTHING;
