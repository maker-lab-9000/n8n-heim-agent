WITH s AS (
  SELECT * FROM jsonb_to_record($1::jsonb) AS x(
    investigation_id bigint, phase text, tool text, function text, target text,
    args jsonb, ok boolean, result text, evidence_url text, duration_ms integer)
), ins AS (
  INSERT INTO investigation_steps (investigation_id, seq, phase, tool, function, target, args, ok, result, result_chars, evidence_url, duration_ms)
  SELECT s.investigation_id,
         COALESCE((SELECT max(seq) FROM investigation_steps WHERE investigation_id = s.investigation_id), 0) + 1,
         s.phase, s.tool, s.function, s.target, COALESCE(s.args, '{}'::jsonb), s.ok, s.result, length(s.result), s.evidence_url, s.duration_ms
  FROM s
  WHERE s.investigation_id IS NOT NULL AND s.investigation_id > 0
  RETURNING investigation_id, seq
), upd AS (
  UPDATE investigations SET n_steps = n_steps + 1 WHERE id IN (SELECT investigation_id FROM ins)
)
SELECT seq FROM ins;
