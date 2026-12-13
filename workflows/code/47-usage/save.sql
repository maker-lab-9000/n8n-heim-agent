WITH s AS (SELECT agent_usage_save(x) AS r FROM jsonb_array_elements($1::jsonb) x),
n AS (SELECT count(*) AS executions, COALESCE(sum((r->>'rows_added')::int), 0) AS rows_added FROM s)
INSERT INTO kv (key, value, updated_at)
SELECT 'usage_watermark', $2::jsonb, now() FROM n
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
RETURNING (SELECT executions FROM n) AS executions, (SELECT rows_added FROM n) AS rows_added, value AS watermark;
