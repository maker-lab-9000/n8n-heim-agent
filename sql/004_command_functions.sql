-- Telegram commands and the resolve dialog.

-- p: {type, ref, duration, user_id}
CREATE OR REPLACE FUNCTION agent_command(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  t text := p->>'type';
  ref text := p->>'ref';
  iid bigint;
  icode text;
  n int;
  codes jsonb;
BEGIN
  IF t IN ('mute', 'unmute', 'dismiss', 'evidence', 'close', 'reopen', 'show', 'more', 'back', 'choose_deeper') THEN
    SELECT id, code INTO iid, icode FROM incidents WHERE code = upper(ref);
    IF iid IS NULL THEN RETURN jsonb_build_object('error', 'unknown incident ' || COALESCE(ref, '')); END IF;
  END IF;
  CASE t
  WHEN 'status' THEN
    RETURN jsonb_build_object(
      'incidents', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', code, 'title', title, 'severity', severity, 'status', status,
                     'opened_at', opened_at, 'recovered_at', recovered_at, 'hosts', hosts) ORDER BY (severity = 'critical') DESC, opened_at DESC)
                   FROM incidents WHERE status IN ('open', 'investigating', 'diagnosed', 'recovered')), '[]'::jsonb),
      'firing', (SELECT count(*) FROM alerts WHERE status = 'firing'),
      'kuma', (SELECT value FROM kv WHERE key = 'kuma_state'),
      'audit_gaps', (SELECT count(DISTINCT entity_id) FROM audit_results r
                      WHERE checked_at > now() - interval '1 hour' AND (metrics_ok = false OR logs_ok = false)
                        AND checked_at = (SELECT max(checked_at) FROM audit_results x WHERE x.entity_id = r.entity_id)));
  WHEN 'alerts' THEN
    RETURN jsonb_build_object('alerts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('fingerprint', a.fingerprint, 'severity', a.severity, 'summary', a.summary, 'code', i.code,
                       'incident_status', i.status, 'incident_title', i.title, 'hosts', to_jsonb(i.hosts), 'since', a.first_seen,
                       'muted', EXISTS (SELECT 1 FROM mutes m WHERE m.fingerprint = a.fingerprint AND (m.until IS NULL OR m.until > now())))
                       ORDER BY (i.severity = 'critical') DESC, i.opened_at, (a.severity = 'critical') DESC, a.first_seen)
      FROM alerts a LEFT JOIN incidents i ON i.id = a.incident_id WHERE a.status = 'firing'), '[]'::jsonb));
  WHEN 'history' THEN
    RETURN jsonb_build_object('incidents', COALESCE((
      SELECT jsonb_agg(h) FROM (
        SELECT i.code, i.title, i.severity, i.status, i.opened_at, i.hosts,
               COALESCE((SELECT f.actual_root_cause FROM feedback f WHERE f.incident_id = i.id ORDER BY f.at DESC LIMIT 1),
                        (SELECT v.root_cause FROM investigations v WHERE v.incident_id = i.id AND v.status = 'done' ORDER BY v.created_at DESC LIMIT 1)) AS root_cause
        FROM incidents i WHERE ref IS NULL OR ref = ANY (i.hosts) OR ref = ANY (i.services) OR i.code = upper(ref)
        ORDER BY i.opened_at DESC LIMIT 10) h), '[]'::jsonb));
  WHEN 'evidence' THEN
    RETURN jsonb_build_object('steps', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('seq', s.seq, 'tool', s.tool, 'function', s.function, 'target', s.target, 'ok', s.ok, 'evidence_url', s.evidence_url) ORDER BY s.seq)
      FROM investigation_steps s
      WHERE s.investigation_id = (SELECT id FROM investigations WHERE incident_id = iid ORDER BY created_at DESC LIMIT 1)), '[]'::jsonb));
  WHEN 'mute' THEN
    INSERT INTO mutes (fingerprint, until, reason, created_by)
      SELECT a.fingerprint, now() + COALESCE(p->>'duration', '24h')::interval, 'telegram /mute ' || icode, p->>'user_id'
      FROM alerts a WHERE a.incident_id = iid
    ON CONFLICT (fingerprint) DO UPDATE SET until = EXCLUDED.until, reason = EXCLUDED.reason, created_by = EXCLUDED.created_by, created_at = now();
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN jsonb_build_object('muted', n, 'code', icode, 'card', agent_incident_card(iid));
  WHEN 'unmute' THEN
    DELETE FROM mutes WHERE fingerprint IN (SELECT fingerprint FROM alerts WHERE incident_id = iid);
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN jsonb_build_object('unmuted', n, 'code', icode, 'card', agent_incident_card(iid));
  WHEN 'dismiss' THEN
    UPDATE incidents SET status = 'dismissed', resolved_at = now(), updated_at = now() WHERE id = iid AND status NOT IN ('resolved', 'dismissed');
    RETURN jsonb_build_object('code', icode, 'card', agent_incident_card(iid));
  WHEN 'close' THEN
    -- resolved now, without the feedback dialog; alerts still firing stay attached (see lib/incidents.js)
    UPDATE incidents SET status = 'resolved', resolved_at = now(), updated_at = now() WHERE id = iid AND status NOT IN ('resolved', 'dismissed');
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN jsonb_build_object('code', icode, 'closed', n, 'status', (SELECT status FROM incidents WHERE id = iid),
      'firing', (SELECT count(*) FROM alerts WHERE incident_id = iid AND status = 'firing'), 'card', agent_incident_card(iid));
  WHEN 'close_recovered' THEN
    -- every recovered incident, closed without the feedback dialog
    WITH c AS (UPDATE incidents SET status = 'resolved', resolved_at = now(), updated_at = now() WHERE status = 'recovered' RETURNING code)
    SELECT COALESCE(jsonb_agg(code ORDER BY code), '[]'::jsonb) INTO codes FROM c;
    RETURN jsonb_build_object('codes', codes);
  WHEN 'show' THEN
    RETURN (SELECT jsonb_build_object('code', i.code, 'title', i.title, 'severity', i.severity, 'status', i.status, 'mode', i.mode,
        'hosts', to_jsonb(i.hosts), 'services', to_jsonb(i.services), 'opened_at', i.opened_at, 'recovered_at', i.recovered_at,
        'alerts', COALESCE((SELECT jsonb_agg(jsonb_build_object('fingerprint', a.fingerprint, 'severity', a.severity, 'summary', a.summary,
                    'status', a.status, 'since', a.first_seen) ORDER BY a.status, a.first_seen) FROM alerts a WHERE a.incident_id = i.id), '[]'::jsonb),
        'investigation', (SELECT jsonb_build_object('status', v.status, 'root_cause', v.root_cause, 'confidence', v.confidence, 'model', v.model)
                    FROM investigations v WHERE v.incident_id = i.id ORDER BY v.created_at DESC LIMIT 1),
        'card', agent_incident_card(iid))
      FROM incidents i WHERE i.id = iid);
  WHEN 'choose_deeper' THEN
    -- the report a deeper investigation would build on (same choice as agent_start_investigation)
    RETURN jsonb_build_object('code', icode, 'previous', (SELECT jsonb_build_object('model', v.model, 'confidence', v.confidence)
      FROM investigations v WHERE v.incident_id = iid AND v.status IN ('done', 'incomplete') ORDER BY (v.status = 'done') DESC, v.created_at DESC LIMIT 1));
  WHEN 'more', 'back' THEN
    -- the card's keyboard: the More ••• menu, or back to the buttons of its current state (sql/007 card data)
    RETURN jsonb_build_object('type', t, 'code', icode, 'card', agent_incident_card(iid));
  WHEN 'reopen' THEN
    -- back to open while an alert still fires, else to recovered (so a Resolve can follow)
    UPDATE incidents SET
      status = CASE WHEN EXISTS (SELECT 1 FROM alerts WHERE incident_id = iid AND status = 'firing') THEN 'open' ELSE 'recovered' END,
      recovered_at = CASE WHEN EXISTS (SELECT 1 FROM alerts WHERE incident_id = iid AND status = 'firing') THEN NULL ELSE now() END,
      resolved_at = NULL, updated_at = now()
    WHERE id = iid AND status IN ('resolved', 'dismissed');
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN jsonb_build_object('code', icode, 'reopened', n, 'status', (SELECT status FROM incidents WHERE id = iid), 'card', agent_incident_card(iid));
  ELSE
    RETURN '{}'::jsonb;
  END CASE;
END
$$;

-- p: {chat_id, ref?} -> {dialog, incident (+ root_cause of the latest done investigation)}
CREATE OR REPLACE FUNCTION agent_feedback_load(p jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH d AS (SELECT value FROM kv WHERE key = 'dialog:' || (p->>'chat_id')),
  i AS (
    SELECT * FROM incidents
    WHERE code = upper(NULLIF(p->>'ref', ''))
       OR (NULLIF(p->>'ref', '') IS NULL AND id = ((SELECT value FROM d)->>'incident_id')::bigint)
    LIMIT 1)
  SELECT jsonb_build_object(
    'dialog', (SELECT value FROM d),
    'incident', (SELECT to_jsonb(i) || jsonb_build_object(
        'root_cause', (SELECT v.root_cause FROM investigations v WHERE v.incident_id = i.id AND v.status = 'done' ORDER BY v.created_at DESC LIMIT 1),
        'fingerprints', COALESCE((SELECT jsonb_agg(a.fingerprint) FROM alerts a WHERE a.incident_id = i.id), '[]'::jsonb)) FROM i))
$$;

-- p: {chat_id, dialog (null = close), save: {incident_id, diagnosis_correct, false_positive, actual_root_cause, resolution, status, mute_days}?, user_id}
CREATE OR REPLACE FUNCTION agent_feedback_save(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  s jsonb := p->'save';
  iid bigint;
  n int := 0;
BEGIN
  IF jsonb_typeof(p->'dialog') = 'object' THEN
    INSERT INTO kv (key, value, updated_at) VALUES ('dialog:' || (p->>'chat_id'), p->'dialog', now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  ELSIF p ? 'dialog' THEN
    DELETE FROM kv WHERE key = 'dialog:' || (p->>'chat_id');
  END IF;
  IF jsonb_typeof(s) = 'object' THEN
    iid := (s->>'incident_id')::bigint;
    INSERT INTO feedback (incident_id, investigation_id, diagnosis_correct, false_positive, actual_root_cause, resolution, by_user)
    VALUES (iid, (SELECT id FROM investigations WHERE incident_id = iid ORDER BY created_at DESC LIMIT 1),
            s->>'diagnosis_correct', (s->>'false_positive')::boolean, s->>'actual_root_cause', s->>'resolution', p->>'user_id');
    UPDATE incidents SET status = COALESCE(s->>'status', 'resolved'), resolved_at = now(), updated_at = now() WHERE id = iid;
    IF COALESCE((s->>'mute_days')::int, 0) > 0 THEN
      INSERT INTO mutes (fingerprint, until, reason, created_by)
        SELECT fingerprint, now() + make_interval(days => (s->>'mute_days')::int), 'false positive', p->>'user_id' FROM alerts WHERE incident_id = iid
      ON CONFLICT (fingerprint) DO UPDATE SET until = EXCLUDED.until, reason = EXCLUDED.reason;
      GET DIAGNOSTICS n = ROW_COUNT;
    END IF;
  END IF;
  RETURN jsonb_build_object('muted', n);
END
$$;

INSERT INTO schema_migrations (version) VALUES ('004_command_functions') ON CONFLICT DO NOTHING;
