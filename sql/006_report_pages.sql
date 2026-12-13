-- Report pages (HLA 48): the structured report of each investigation and daily run, behind a random key.
-- The key is the only access control: the webhook path may be reachable from outside the LAN (Funnel).

ALTER TABLE investigations ADD COLUMN IF NOT EXISTS page jsonb;
ALTER TABLE investigations ADD COLUMN IF NOT EXISTS page_key text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '');
ALTER TABLE trend_runs ADD COLUMN IF NOT EXISTS page jsonb;
ALTER TABLE trend_runs ADD COLUMN IF NOT EXISTS page_key text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '');
CREATE UNIQUE INDEX IF NOT EXISTS investigations_page_key_idx ON investigations (page_key);
CREATE UNIQUE INDEX IF NOT EXISTS trend_runs_page_key_idx ON trend_runs (page_key);

-- k: a page key -> {kind: incident|daily, page, ...live fields} or null
CREATE OR REPLACE FUNCTION agent_report_page(k text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT jsonb_build_object('kind', 'incident', 'page', v.page,
        'incident', jsonb_build_object('code', i.code, 'title', i.title, 'status', i.status, 'severity', i.severity, 'hosts', to_jsonb(i.hosts),
                                       'opened_at', i.opened_at, 'mode', i.mode),
        'investigation', jsonb_build_object('id', v.id, 'status', v.status, 'model', v.model, 'confidence', v.confidence, 'trigger', v.trigger,
                                            'started_at', v.started_at, 'finished_at', v.finished_at, 'n_steps', v.n_steps,
                                            'input_tokens', v.input_tokens, 'output_tokens', v.output_tokens, 'cost', v.cost, 'report_md', v.report_md),
        'steps', COALESCE((SELECT jsonb_agg(jsonb_build_object('seq', s.seq, 'phase', s.phase, 'tool', s.tool, 'function', s.function, 'target', s.target,
                                   'args', s.args, 'ok', s.ok, 'duration_ms', s.duration_ms, 'evidence_url', s.evidence_url) ORDER BY s.seq)
                           FROM investigation_steps s WHERE s.investigation_id = v.id), '[]'::jsonb))
     FROM investigations v JOIN incidents i ON i.id = v.incident_id WHERE v.page_key = k),
    (SELECT jsonb_build_object('kind', 'daily', 'page', t.page,
        'run', jsonb_build_object('id', t.id, 'run_at', t.run_at, 'overall', t.overall, 'headline', t.headline, 'model', t.model, 'duration_s', t.duration_s))
     FROM trend_runs t WHERE t.page_key = k))
$$;

INSERT INTO schema_migrations (version) VALUES ('006_report_pages') ON CONFLICT DO NOTHING;
