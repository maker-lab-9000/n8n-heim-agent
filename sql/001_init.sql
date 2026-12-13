-- homelab_agent schema v1. Applied by workflow 99-db-migrate (or psql).
-- Run as the database owner (role "agent"). Grafana reads through "grafana_ro".

CREATE TABLE IF NOT EXISTS schema_migrations (
  version     text PRIMARY KEY,
  applied_at  timestamptz NOT NULL DEFAULT now()
);

CREATE SEQUENCE IF NOT EXISTS incident_code_seq;

CREATE TABLE IF NOT EXISTS incidents (
  id               bigserial PRIMARY KEY,
  code             text UNIQUE NOT NULL DEFAULT 'INC-' || lpad(nextval('incident_code_seq')::text, 4, '0'),
  status           text NOT NULL DEFAULT 'open'
                   CHECK (status IN ('open','investigating','diagnosed','recovered','resolved','dismissed')),
  title            text NOT NULL DEFAULT '',
  category         text NOT NULL DEFAULT 'other',
  severity         text NOT NULL DEFAULT 'warning' CHECK (severity IN ('info','warning','critical')),
  hosts            text[] NOT NULL DEFAULT '{}',
  services         text[] NOT NULL DEFAULT '{}',
  source           text NOT NULL DEFAULT 'alertmanager',
  mode             text NOT NULL DEFAULT 'on_demand',
  symptoms         text,
  opened_at        timestamptz NOT NULL DEFAULT now(),
  last_alert_at    timestamptz NOT NULL DEFAULT now(),
  recovered_at     timestamptz,
  resolved_at      timestamptz,
  telegram_message_id bigint,
  correlation_note text,
  heim_fingerprint text UNIQUE,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS incidents_status_idx ON incidents (status);
CREATE INDEX IF NOT EXISTS incidents_opened_idx ON incidents (opened_at DESC);
CREATE INDEX IF NOT EXISTS incidents_hosts_idx ON incidents USING gin (hosts);
CREATE INDEX IF NOT EXISTS incidents_services_idx ON incidents USING gin (services);

CREATE TABLE IF NOT EXISTS alerts (
  fingerprint   text PRIMARY KEY,
  host          text NOT NULL,
  qid           text NOT NULL,
  name          text NOT NULL DEFAULT '',
  category      text NOT NULL DEFAULT 'other',
  severity      text NOT NULL DEFAULT 'warning',
  status        text NOT NULL DEFAULT 'firing' CHECK (status IN ('firing','resolved')),
  source        text NOT NULL DEFAULT 'alertmanager',
  alertname     text,
  summary       text,
  description   text,
  labels        jsonb NOT NULL DEFAULT '{}',
  generator_url text,
  first_seen    timestamptz NOT NULL DEFAULT now(),
  last_seen     timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz,
  times_seen    integer NOT NULL DEFAULT 1,
  incident_id   bigint REFERENCES incidents(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS alerts_incident_idx ON alerts (incident_id);
CREATE INDEX IF NOT EXISTS alerts_status_idx ON alerts (status);

-- every firing/resolve of an alert, for the timeline and the dashboard
CREATE TABLE IF NOT EXISTS alert_events (
  id          bigserial PRIMARY KEY,
  fingerprint text NOT NULL,
  incident_id bigint REFERENCES incidents(id) ON DELETE SET NULL,
  event       text NOT NULL CHECK (event IN ('firing','escalated','resolved','muted')),
  severity    text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alert_events_at_idx ON alert_events (at DESC);

CREATE TABLE IF NOT EXISTS investigations (
  id                bigserial PRIMARY KEY,
  incident_id       bigint REFERENCES incidents(id) ON DELETE CASCADE,
  trigger           text NOT NULL DEFAULT 'telegram',   -- automatic | telegram | form | deeper | heim
  status            text NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued','running','done','incomplete','failed')),
  model             text,
  cloud             boolean NOT NULL DEFAULT false,
  started_at        timestamptz,
  finished_at       timestamptz,
  n_steps           integer NOT NULL DEFAULT 0,
  context_tokens    integer,
  input_tokens      integer NOT NULL DEFAULT 0,
  output_tokens     integer NOT NULL DEFAULT 0,
  cost              numeric(10,4) NOT NULL DEFAULT 0,
  report_md         text,
  summary           text,
  root_cause        text,
  confidence        text,
  actions           jsonb NOT NULL DEFAULT '[]',
  validation        jsonb,
  incomplete_reason text,
  requested_by      text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS investigations_incident_idx ON investigations (incident_id);
CREATE INDEX IF NOT EXISTS investigations_created_idx ON investigations (created_at DESC);

CREATE TABLE IF NOT EXISTS investigation_steps (
  id               bigserial PRIMARY KEY,
  investigation_id bigint NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
  seq              integer NOT NULL,
  phase            text NOT NULL DEFAULT 'agent',   -- baseline | agent
  tool             text NOT NULL,
  function         text NOT NULL,
  target           text,
  args             jsonb NOT NULL DEFAULT '{}',
  ok               boolean NOT NULL DEFAULT true,
  result           text,
  result_chars     integer,
  evidence_url     text,
  duration_ms      integer,
  at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (investigation_id, seq)
);

CREATE TABLE IF NOT EXISTS feedback (
  id                bigserial PRIMARY KEY,
  incident_id       bigint NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  investigation_id  bigint REFERENCES investigations(id) ON DELETE SET NULL,
  diagnosis_correct text CHECK (diagnosis_correct IN ('yes','partly','no')),
  false_positive    boolean,
  actual_root_cause text,
  resolution        text,
  preventable       boolean,
  needs_monitoring  boolean,
  notes             text,
  by_user           text,
  at                timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS feedback_incident_idx ON feedback (incident_id);

CREATE TABLE IF NOT EXISTS tooling_feedback (
  id               bigserial PRIMARY KEY,
  investigation_id bigint REFERENCES investigations(id) ON DELETE CASCADE,
  tool             text NOT NULL,
  suggestion       text NOT NULL,
  at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mutes (
  fingerprint text PRIMARY KEY,
  until       timestamptz,            -- NULL = forever
  reason      text,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS trend_runs (
  id          bigserial PRIMARY KEY,
  run_at      timestamptz NOT NULL DEFAULT now(),
  overall     text,
  headline    text,
  summary     text,
  model       text,
  duration_s  numeric(10,1),
  counts      jsonb,
  analysis    jsonb,
  error       text
);

CREATE TABLE IF NOT EXISTS findings (
  id             bigserial PRIMARY KEY,
  run_id         bigint REFERENCES trend_runs(id) ON DELETE CASCADE,
  run_at         timestamptz NOT NULL DEFAULT now(),
  source         text NOT NULL DEFAULT 'daily',
  host           text,
  metric         text,
  severity       text,
  trend          text,
  summary        text,
  detail         text,
  recommendation text,
  fingerprint    text,
  verdict        text CHECK (verdict IN ('confirmed','false_positive'))
);
CREATE INDEX IF NOT EXISTS findings_run_idx ON findings (run_at DESC);

CREATE TABLE IF NOT EXISTS audit_results (
  entity_id   text NOT NULL,
  checked_at  timestamptz NOT NULL DEFAULT now(),
  metrics_ok  boolean,
  logs_ok     boolean,
  kuma_ok     boolean,
  last_log_at timestamptz,
  detail      jsonb,
  PRIMARY KEY (entity_id, checked_at)
);
CREATE INDEX IF NOT EXISTS audit_results_checked_idx ON audit_results (checked_at DESC);

CREATE TABLE IF NOT EXISTS model_usage (
  id            bigserial PRIMARY KEY,
  at            timestamptz NOT NULL DEFAULT now(),
  task          text NOT NULL,        -- investigator | daily_analyst
  provider      text,
  model         text,
  input_tokens  integer,
  output_tokens integer,
  duration_ms   integer,
  cost          numeric(10,4),
  ok            boolean NOT NULL DEFAULT true,
  incident_id   bigint REFERENCES incidents(id) ON DELETE SET NULL,
  investigation_id bigint REFERENCES investigations(id) ON DELETE SET NULL
);

-- small key/value state: telegram offset, kuma hysteresis, pending dialogs, locks
CREATE TABLE IF NOT EXISTS kv (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- reporting view for Grafana / exports
CREATE OR REPLACE VIEW incident_report AS
SELECT i.code, i.status, i.title, i.category, i.severity, i.hosts, i.services, i.source,
       i.opened_at, i.recovered_at, i.resolved_at,
       EXTRACT(EPOCH FROM (COALESCE(i.resolved_at, i.recovered_at) - i.opened_at)) / 60 AS minutes_to_recover,
       inv.model, inv.confidence, inv.root_cause AS agent_root_cause, inv.n_steps,
       inv.input_tokens + inv.output_tokens AS tokens, inv.cost,
       f.diagnosis_correct, f.false_positive, f.actual_root_cause, f.resolution, f.notes AS feedback_notes
FROM incidents i
LEFT JOIN LATERAL (SELECT * FROM investigations v WHERE v.incident_id = i.id ORDER BY v.created_at DESC LIMIT 1) inv ON true
LEFT JOIN LATERAL (SELECT * FROM feedback x WHERE x.incident_id = i.id ORDER BY x.at DESC LIMIT 1) f ON true;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'grafana_ro') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO grafana_ro';
    EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA public TO grafana_ro';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO grafana_ro';
  END IF;
END $$;

INSERT INTO schema_migrations (version) VALUES ('001_init') ON CONFLICT DO NOTHING;
