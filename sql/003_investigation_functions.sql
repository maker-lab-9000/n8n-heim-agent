-- Investigation lifecycle: start (dedupe, queue, stale cleanup, ad-hoc incidents, history) and finish.

CREATE OR REPLACE FUNCTION agent_incident_json(iid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT to_jsonb(i) || jsonb_build_object('alerts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('fingerprint', a.fingerprint, 'host', a.host, 'qid', a.qid, 'name', a.name, 'severity', a.severity,
                                          'status', a.status, 'summary', a.summary, 'description', a.description, 'starts_at', a.first_seen,
                                          'resolved_at', a.resolved_at) ORDER BY a.first_seen)
      FROM alerts a WHERE a.incident_id = i.id), '[]'::jsonb))
  FROM incidents i WHERE i.id = iid
$$;

-- p: {investigation_id?, incident_id?, trigger, requested_by, title?, category?, hosts?, services?, symptoms?,
--     max_concurrent, stale_minutes, history_limit}
CREATE OR REPLACE FUNCTION agent_start_investigation(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  inc_id bigint := NULLIF((p->>'incident_id')::bigint, 0);
  inv_id bigint := NULLIF((p->>'investigation_id')::bigint, 0);
  dup bigint;
  dup_status text;
  running int;
  st text;
  inc incidents;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('agent_investigations'));
  UPDATE investigations SET status = 'failed', finished_at = now(),
         incomplete_reason = 'no result within ' || COALESCE(p->>'stale_minutes', '15') || ' min (workflow crashed or timed out)'
   WHERE status = 'running' AND started_at < now() - make_interval(mins => COALESCE((p->>'stale_minutes')::int, 15));
  UPDATE incidents SET status = 'open', updated_at = now()
   WHERE status = 'investigating' AND NOT EXISTS (SELECT 1 FROM investigations v WHERE v.incident_id = incidents.id AND v.status IN ('queued','running'));

  IF inc_id IS NULL AND p->>'incident_code' IS NOT NULL THEN
    SELECT id INTO inc_id FROM incidents WHERE code = upper(p->>'incident_code');
    IF inc_id IS NULL THEN RETURN jsonb_build_object('status', 'unknown_incident', 'incident_code', p->>'incident_code'); END IF;
  END IF;

  IF inv_id IS NOT NULL THEN              -- resuming a queued investigation
    SELECT incident_id INTO inc_id FROM investigations WHERE id = inv_id AND status = 'queued';
    IF inc_id IS NULL THEN RETURN jsonb_build_object('status', 'gone', 'investigation_id', inv_id); END IF;
  ELSIF inc_id IS NULL THEN               -- ad-hoc: /investigate <host|service>
    INSERT INTO incidents (status, title, category, severity, hosts, services, source, mode, symptoms)
    VALUES ('open', COALESCE(p->>'title', 'Manual investigation'), COALESCE(p->>'category', 'other'), 'info',
            agent_text_array(p->'hosts'), agent_text_array(p->'services'), 'manual', 'on_demand', p->>'symptoms')
    RETURNING id INTO inc_id;
  ELSIF NOT EXISTS (SELECT 1 FROM incidents WHERE id = inc_id) THEN
    RETURN jsonb_build_object('status', 'unknown_incident');
  END IF;

  IF inv_id IS NULL THEN
    SELECT id, status INTO dup, dup_status FROM investigations WHERE incident_id = inc_id AND status IN ('queued','running')
     ORDER BY status = 'running' DESC LIMIT 1;
    -- queued with nothing running: the one ahead crashed or went stale and never handed the queue over; start it now
    IF dup IS NOT NULL AND dup_status = 'queued'
       AND (SELECT count(*) FROM investigations WHERE status = 'running') < COALESCE((p->>'max_concurrent')::int, 1) THEN
      inv_id := dup;
    ELSIF dup IS NOT NULL THEN
      RETURN jsonb_build_object('status', 'duplicate', 'investigation_id', dup, 'incident', agent_incident_json(inc_id));
    ELSIF p->>'symptoms' IS NOT NULL THEN
      UPDATE incidents SET symptoms = p->>'symptoms' WHERE id = inc_id AND symptoms IS NULL;
    END IF;
  END IF;

  SELECT count(*) INTO running FROM investigations WHERE status = 'running';
  st := CASE WHEN running >= COALESCE((p->>'max_concurrent')::int, 1) THEN 'queued' ELSE 'running' END;
  IF inv_id IS NULL THEN
    INSERT INTO investigations (incident_id, trigger, status, requested_by, started_at, cloud)
    VALUES (inc_id, COALESCE(p->>'trigger', 'telegram'), st, p->>'requested_by', CASE WHEN st = 'running' THEN now() END, true)
    RETURNING id INTO inv_id;
  ELSIF st = 'running' THEN
    UPDATE investigations SET status = 'running', started_at = now() WHERE id = inv_id;
  ELSE
    RETURN jsonb_build_object('status', 'queued', 'investigation_id', inv_id, 'incident', agent_incident_json(inc_id), 'still_queued', true);
  END IF;
  IF st = 'running' THEN
    UPDATE incidents SET status = 'investigating', updated_at = now() WHERE id = inc_id AND status IN ('open', 'diagnosed');
  END IF;

  SELECT * INTO inc FROM incidents WHERE id = inc_id;
  RETURN jsonb_build_object(
    'status', st,
    'investigation_id', inv_id,
    'running_ahead', running,
    'incident', agent_incident_json(inc_id),
    'previous', CASE WHEN (SELECT trigger FROM investigations WHERE id = inv_id) = 'deeper' THEN (   -- the stored trigger: a resumed run comes with 'queued'
      SELECT jsonb_build_object('summary', y.summary, 'root_cause', y.root_cause, 'confidence', y.confidence, 'model', y.model, 'report_md', left(y.report_md, 12000))
      FROM investigations y WHERE y.incident_id = inc_id AND y.status IN ('done', 'incomplete') AND y.id <> inv_id
      ORDER BY (y.status = 'done') DESC, y.created_at DESC LIMIT 1) END,
    'history', COALESCE((
      SELECT jsonb_agg(h) FROM (
        SELECT i.code, i.title, i.category, i.hosts, i.services, i.opened_at, i.status,
               f.actual_root_cause, f.resolution, f.false_positive, f.diagnosis_correct, v.root_cause AS agent_root_cause
        FROM incidents i
        LEFT JOIN LATERAL (SELECT * FROM feedback x WHERE x.incident_id = i.id ORDER BY x.at DESC LIMIT 1) f ON true
        LEFT JOIN LATERAL (SELECT * FROM investigations y WHERE y.incident_id = i.id AND y.status = 'done' ORDER BY y.created_at DESC LIMIT 1) v ON true
        WHERE i.id <> inc.id AND i.status IN ('resolved', 'dismissed', 'recovered')
          AND (i.hosts && inc.hosts OR i.services && inc.services)
        ORDER BY (i.category = inc.category) DESC, (f.id IS NOT NULL) DESC, i.opened_at DESC
        LIMIT COALESCE((p->>'history_limit')::int, 3)) h), '[]'::jsonb));
END
$$;

-- p: {investigation_id, status, model, report_md, summary, root_cause, confidence, actions, validation,
--     incomplete_reason, context_tokens, input_tokens, output_tokens, cost, tooling_feedback[], usage[], page}
CREATE OR REPLACE FUNCTION agent_finish_investigation(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  iid bigint := (p->>'investigation_id')::bigint;
  inc_id bigint;
  nxt jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('agent_investigations'));
  UPDATE investigations SET
    status = COALESCE(p->>'status', 'done'), finished_at = now(), model = p->>'model',
    report_md = p->>'report_md', summary = p->>'summary', root_cause = p->>'root_cause', confidence = p->>'confidence',
    actions = COALESCE(p->'actions', '[]'::jsonb), validation = p->'validation', incomplete_reason = p->>'incomplete_reason',
    context_tokens = (p->>'context_tokens')::int,
    input_tokens = COALESCE((p->>'input_tokens')::int, 0), output_tokens = COALESCE((p->>'output_tokens')::int, 0),
    cost = COALESCE((p->>'cost')::numeric, 0),
    page = p->'page'   -- column added by 006_report_pages
  WHERE id = iid RETURNING incident_id INTO inc_id;
  UPDATE incidents SET status = 'diagnosed', updated_at = now() WHERE id = inc_id AND status = 'investigating';
  INSERT INTO tooling_feedback (investigation_id, tool, suggestion)
    SELECT iid, x->>'tool', x->>'suggestion' FROM jsonb_array_elements(COALESCE(p->'tooling_feedback', '[]'::jsonb)) x;
  INSERT INTO model_usage (task, provider, model, input_tokens, output_tokens, duration_ms, cost, ok, incident_id, investigation_id)
    SELECT 'investigator', x->>'provider', x->>'model', (x->>'input_tokens')::int, (x->>'output_tokens')::int, (x->>'duration_ms')::int,
           (x->>'cost')::numeric, COALESCE((x->>'ok')::boolean, true), inc_id, iid
    FROM jsonb_array_elements(COALESCE(p->'usage', '[]'::jsonb)) x;
  SELECT jsonb_build_object('investigation_id', id, 'incident_id', incident_id) INTO nxt
    FROM investigations WHERE status = 'queued' ORDER BY created_at LIMIT 1;
  RETURN jsonb_build_object('incident', agent_incident_json(inc_id), 'next', nxt,
    'page_key', (SELECT page_key FROM investigations WHERE id = iid));
END
$$;

INSERT INTO schema_migrations (version) VALUES ('003_investigation_functions') ON CONFLICT DO NOTHING;
