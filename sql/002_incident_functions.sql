-- Incident manager: load state for a batch and apply the operations lib/incidents.js decides.

CREATE OR REPLACE FUNCTION agent_text_array(j jsonb) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(j, '[]'::jsonb))), '{}')
$$;

-- State for processAlerts(): active (+ recently recovered) incidents with their fingerprints,
-- the status of every alert involved, and live mutes.
CREATE OR REPLACE FUNCTION agent_alert_state(fps jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH inc AS (
    SELECT i.* FROM incidents i
    WHERE i.status IN ('open','investigating','diagnosed')
       OR (i.status = 'recovered' AND i.recovered_at > now() - interval '24 hours')
  ), al AS (
    SELECT a.* FROM alerts a
    WHERE a.fingerprint = ANY (agent_text_array(fps)) OR a.incident_id IN (SELECT id FROM inc)
  )
  SELECT jsonb_build_object(
    'incidents', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', i.id, 'code', i.code, 'status', i.status, 'title', i.title, 'category', i.category, 'severity', i.severity,
        'hosts', to_jsonb(i.hosts), 'services', to_jsonb(i.services), 'mode', i.mode,
        'opened_at', i.opened_at, 'last_alert_at', i.last_alert_at, 'telegram_message_id', i.telegram_message_id,
        'fingerprints', COALESCE((SELECT jsonb_agg(a.fingerprint) FROM al a WHERE a.incident_id = i.id), '[]'::jsonb)))
      FROM inc i), '[]'::jsonb),
    'alerts', COALESCE((SELECT jsonb_object_agg(a.fingerprint, jsonb_build_object('status', a.status, 'incident_id', a.incident_id, 'severity', a.severity)) FROM al a), '{}'::jsonb),
    'mutes', COALESCE((SELECT jsonb_agg(jsonb_build_object('fingerprint', m.fingerprint, 'until', m.until)) FROM mutes m WHERE m.until IS NULL OR m.until > now()), '[]'::jsonb)
  )
$$;

CREATE OR REPLACE FUNCTION agent_apply_alerts(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  refs jsonb := '{}'::jsonb;
  r jsonb;
  new_id bigint;
  new_code text;
  inc_id bigint;
  fp_first text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('agent_apply_alerts'));

  FOR r IN SELECT * FROM jsonb_array_elements(COALESCE(p->'incidents_new', '[]'::jsonb)) LOOP
    -- a concurrent run may already have opened an incident for this fingerprint
    SELECT a.fingerprint INTO fp_first FROM jsonb_array_elements(COALESCE(p->'alerts', '[]'::jsonb)) x(v)
      JOIN alerts a ON a.fingerprint = x.v->>'fingerprint'
      JOIN incidents i ON i.id = a.incident_id AND i.status IN ('open','investigating','diagnosed')
      WHERE x.v->>'incident' = r->>'ref' AND x.v->>'status' = 'firing' AND a.status = 'firing' LIMIT 1;
    IF fp_first IS NOT NULL THEN
      SELECT i.id, i.code INTO new_id, new_code FROM alerts a JOIN incidents i ON i.id = a.incident_id WHERE a.fingerprint = fp_first;
      refs := refs || jsonb_build_object(r->>'ref', jsonb_build_object('id', new_id, 'code', new_code, 'merged', true));
      CONTINUE;
    END IF;
    INSERT INTO incidents (status, title, category, severity, hosts, services, source, mode, opened_at, last_alert_at, correlation_note)
    VALUES (COALESCE(r->>'status', 'open'), COALESCE(r->>'title', ''), COALESCE(r->>'category', 'other'), COALESCE(r->>'severity', 'warning'),
            agent_text_array(r->'hosts'), agent_text_array(r->'services'), COALESCE(r->>'source', 'alertmanager'),
            COALESCE(r->>'mode', 'on_demand'), COALESCE((r->>'opened_at')::timestamptz, now()),
            COALESCE((r->>'last_alert_at')::timestamptz, now()), r->>'correlation_note')
    RETURNING id, code INTO new_id, new_code;
    refs := refs || jsonb_build_object(r->>'ref', jsonb_build_object('id', new_id, 'code', new_code));
  END LOOP;

  FOR r IN SELECT * FROM jsonb_array_elements(COALESCE(p->'incidents_update', '[]'::jsonb)) LOOP
    UPDATE incidents SET
      severity      = COALESCE(r->>'severity', severity),
      last_alert_at = COALESCE((r->>'last_alert_at')::timestamptz, last_alert_at),
      hosts         = CASE WHEN r ? 'hosts' THEN agent_text_array(r->'hosts') ELSE hosts END,
      services      = CASE WHEN r ? 'services' THEN agent_text_array(r->'services') ELSE services END,
      mode          = COALESCE(r->>'mode', mode),
      status        = CASE
                        WHEN r->>'status' = 'recovered' AND status NOT IN ('open','investigating','diagnosed') THEN status
                        WHEN r->>'status' = 'open' AND status <> 'recovered' THEN status
                        ELSE COALESCE(r->>'status', status) END,
      recovered_at  = CASE WHEN r ? 'recovered_at' THEN (r->>'recovered_at')::timestamptz ELSE recovered_at END,
      updated_at    = now()
    WHERE id = (r->>'id')::bigint;
  END LOOP;

  FOR r IN SELECT * FROM jsonb_array_elements(COALESCE(p->'alerts', '[]'::jsonb)) LOOP
    inc_id := CASE WHEN jsonb_typeof(r->'incident') = 'number' THEN (r->>'incident')::bigint
                   WHEN jsonb_typeof(r->'incident') = 'string' THEN (refs->(r->>'incident')->>'id')::bigint END;
    INSERT INTO alerts AS a (fingerprint, host, qid, name, category, severity, status, source, alertname, summary, description,
                             labels, generator_url, first_seen, last_seen, resolved_at, incident_id,
                             value, unit, threshold, op, value_at)
    VALUES (r->>'fingerprint', r->>'host', r->>'qid', COALESCE(r->>'name', ''), COALESCE(r->>'category', 'other'),
            COALESCE(r->>'severity', 'warning'), r->>'status', COALESCE(r->>'source', 'alertmanager'), r->>'alertname',
            r->>'summary', r->>'description', COALESCE(r->'labels', '{}'::jsonb), r->>'generator_url',
            COALESCE((r->>'starts_at')::timestamptz, now()), now(),
            CASE WHEN r->>'status' = 'resolved' THEN now() END, inc_id,
            -- value columns from sql/007 (daily findings carry their value; rules get it from HLA 10)
            (r->>'value')::numeric, r->>'unit', (r->>'threshold')::numeric, r->>'op', (r->>'value_at')::timestamptz)
    ON CONFLICT (fingerprint) DO UPDATE SET
      status        = EXCLUDED.status,
      severity      = EXCLUDED.severity,
      summary       = COALESCE(EXCLUDED.summary, a.summary),
      description   = COALESCE(EXCLUDED.description, a.description),
      labels        = EXCLUDED.labels,
      generator_url = COALESCE(EXCLUDED.generator_url, a.generator_url),
      -- an alert that fires again (or moves to another incident) starts without the old numbers
      value         = CASE WHEN (a.status = 'resolved' AND EXCLUDED.status = 'firing') OR EXCLUDED.incident_id IS DISTINCT FROM a.incident_id
                           THEN EXCLUDED.value ELSE COALESCE(EXCLUDED.value, a.value) END,
      peak          = CASE WHEN (a.status = 'resolved' AND EXCLUDED.status = 'firing') OR EXCLUDED.incident_id IS DISTINCT FROM a.incident_id
                           THEN NULL ELSE a.peak END,
      value_at      = CASE WHEN (a.status = 'resolved' AND EXCLUDED.status = 'firing') OR EXCLUDED.incident_id IS DISTINCT FROM a.incident_id
                           THEN EXCLUDED.value_at ELSE COALESCE(EXCLUDED.value_at, a.value_at) END,
      unit          = COALESCE(EXCLUDED.unit, a.unit),
      threshold     = COALESCE(EXCLUDED.threshold, a.threshold),
      op            = COALESCE(EXCLUDED.op, a.op),
      last_seen     = now(),
      resolved_at   = CASE WHEN EXCLUDED.status = 'resolved' THEN now() END,
      times_seen    = a.times_seen + CASE WHEN a.status = 'resolved' AND EXCLUDED.status = 'firing' THEN 1 ELSE 0 END,
      incident_id   = CASE WHEN EXCLUDED.status = 'resolved' THEN a.incident_id ELSE EXCLUDED.incident_id END;
  END LOOP;

  FOR r IN SELECT * FROM jsonb_array_elements(COALESCE(p->'events', '[]'::jsonb)) LOOP
    inc_id := CASE WHEN jsonb_typeof(r->'incident') = 'number' THEN (r->>'incident')::bigint
                   WHEN jsonb_typeof(r->'incident') = 'string' THEN (refs->(r->>'incident')->>'id')::bigint END;
    INSERT INTO alert_events (fingerprint, incident_id, event, severity) VALUES (r->>'fingerprint', inc_id, r->>'event', r->>'severity');
  END LOOP;

  RETURN jsonb_build_object('refs', refs);
END
$$;

INSERT INTO schema_migrations (version) VALUES ('002_incident_functions') ON CONFLICT DO NOTHING;
