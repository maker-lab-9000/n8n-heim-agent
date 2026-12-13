import { wf, n } from '../scripts/wf.mjs';

const LOAD = `SELECT (SELECT value FROM kv WHERE key = 'kuma_state') AS kuma,
       (SELECT value FROM kv WHERE key = 'audit_state') AS audit_state,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('fingerprint', fingerprint, 'first_seen', first_seen)) FROM alerts
                 WHERE status = 'firing' AND source IN ('alertmanager', 'reconcile')), '[]'::jsonb) AS db_firing;`;
const SAVE = `WITH p AS (SELECT $1::jsonb AS p),
r AS (INSERT INTO audit_results (entity_id, metrics_ok, logs_ok, kuma_ok, detail)
      SELECT x->>'entity_id', (x->>'metrics_ok')::boolean, (x->>'logs_ok')::boolean, (x->>'kuma_ok')::boolean, x->'detail'
      FROM p, jsonb_array_elements(p->'rows') x RETURNING 1),
s AS (INSERT INTO kv (key, value, updated_at) SELECT 'audit_state', p->'state', now() FROM p
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now() RETURNING 1),
d AS (DELETE FROM audit_results WHERE checked_at < now() - interval '30 days' RETURNING 1)
SELECT (SELECT count(*) FROM r) AS rows;`;

export default (inv) => wf('HLA 51 Audit: Observability + reconcile',
  `Every ${(inv.global.schedules || {}).audit_minutes || 15} min: is every entity still sending metrics (up) and logs (Loki, ${(inv.global.audit || {}).log_max_age_minutes || 30} min) and are its Kuma monitors up? Telegram only on changes. Also reconciles Prometheus firing alerts with the DB (lost webhooks).`,
  [
    n.schedule('Schedule', { field: 'minutes', minutesInterval: (inv.global.schedules || {}).audit_minutes || 15 }),
    n.config(),
    n.pg('Load', LOAD),
    n.code('Requests', 'code/51-audit/requests.js'),
    n.http('Query', {
      method: 'GET', url: '={{ $json.url }}', sendQuery: true, specifyQuery: 'json', jsonQuery: '={{ JSON.stringify($json.qs) }}',
      options: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } }, timeout: 30000, batching: { batch: { batchSize: 5, batchInterval: 100 } } },
    }),
    n.code('Evaluate', 'code/51-audit/evaluate.js'),
    n.pg('Save', SAVE, '[JSON.stringify($json.p)]'),
    Object.assign(n.code('Message', 'code/51-audit/message.js'), { position: [1680, -120] }),
    Object.assign(n.exec('Send', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' } }), { position: [1920, -120] }),
    Object.assign(n.code('Reconcile', 'code/51-audit/alerts.js'), { position: [1680, 120] }),
    Object.assign(n.exec('Incident manager', '10-incident-manager', { alerts: '={{ $json.alerts }}', source: 'reconcile' }, { types: { alerts: 'array' } }), { position: [1920, 120] }),
  ],
  [['Schedule', 'Config'], ['Config', 'Load'], ['Load', 'Requests'], ['Requests', 'Query'], ['Query', 'Evaluate'], ['Evaluate', 'Save'],
    ['Save', 'Message'], ['Message', 'Send'], ['Save', 'Reconcile'], ['Reconcile', 'Incident manager']],
  { saveDataSuccessExecution: 'none' });
