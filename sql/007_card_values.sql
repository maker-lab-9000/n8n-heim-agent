-- Incident card: the value behind each alert (Prometheus rule or daily finding) and the card's data.

ALTER TABLE alerts ADD COLUMN IF NOT EXISTS value numeric;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS peak numeric;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS threshold numeric;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS op text;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS unit text;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS value_at timestamptz;

-- p: [{fingerprint, value?, peak?, threshold, op, unit}] -> rows updated. value/peak keys only when Prometheus answered. The peak only gets worse:
-- higher for ">" rules, lower for "<" rules.
CREATE OR REPLACE FUNCTION agent_alert_values(p jsonb) RETURNS int LANGUAGE plpgsql AS $$
DECLARE
  r jsonb;
  n int := 0;
  k int;
BEGIN
  FOR r IN SELECT * FROM jsonb_array_elements(COALESCE(p, '[]'::jsonb)) LOOP
    UPDATE alerts a SET
      -- a present key is an answer (null = the query returned no series); an absent key = no answer, keep
      value     = CASE WHEN r ? 'value' THEN (r->>'value')::numeric ELSE a.value END,
      threshold = COALESCE((r->>'threshold')::numeric, a.threshold),
      op        = COALESCE(r->>'op', a.op),
      unit      = COALESCE(r->>'unit', a.unit),
      peak      = CASE WHEN r->>'peak' IS NULL THEN a.peak
                       WHEN a.peak IS NULL THEN (r->>'peak')::numeric
                       WHEN COALESCE(r->>'op', a.op) IN ('<', '<=') THEN LEAST(a.peak, (r->>'peak')::numeric)
                       ELSE GREATEST(a.peak, (r->>'peak')::numeric) END,
      value_at  = CASE WHEN r ? 'value' THEN now() ELSE a.value_at END
    WHERE a.fingerprint = r->>'fingerprint';
    GET DIAGNOSTICS k = ROW_COUNT;
    n := n + k;
  END LOOP;
  RETURN n;
END
$$;

-- Everything the Telegram card shows; null for an unknown incident.
CREATE OR REPLACE FUNCTION agent_incident_card(iid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', i.id, 'code', i.code, 'title', i.title, 'severity', i.severity, 'status', i.status, 'mode', i.mode,
    'category', i.category, 'source', i.source, 'hosts', to_jsonb(i.hosts), 'services', to_jsonb(i.services), 'opened_at', i.opened_at,
    'recovered_at', i.recovered_at, 'resolved_at', i.resolved_at, 'updated_at', i.updated_at, 'telegram_message_id', i.telegram_message_id,
    'alerts', COALESCE((SELECT jsonb_agg(jsonb_build_object('fingerprint', a.fingerprint, 'qid', a.qid, 'name', a.name, 'alertname', a.alertname,
        'status', a.status, 'severity', a.severity, 'source', a.source, 'summary', a.summary, 'generator_url', a.generator_url, 'labels', a.labels,
        'value', a.value, 'value_at', a.value_at, 'peak', a.peak, 'threshold', a.threshold, 'op', a.op, 'unit', a.unit, 'first_seen', a.first_seen)
        ORDER BY (a.severity = 'critical') DESC, a.first_seen, a.fingerprint) FROM alerts a WHERE a.incident_id = i.id), '[]'::jsonb),
    'investigation', (SELECT jsonb_build_object('status', v.status, 'summary', v.summary, 'root_cause', v.root_cause, 'confidence', v.confidence, 'page_key', v.page_key)
        FROM investigations v WHERE v.incident_id = i.id ORDER BY v.created_at DESC LIMIT 1),
    'muted_until', (SELECT max(m.until) FROM mutes m JOIN alerts a ON a.fingerprint = m.fingerprint WHERE a.incident_id = i.id AND (m.until IS NULL OR m.until > now())))
  FROM incidents i WHERE i.id = iid
$$;

INSERT INTO schema_migrations (version) VALUES ('007_card_values') ON CONFLICT DO NOTHING;
