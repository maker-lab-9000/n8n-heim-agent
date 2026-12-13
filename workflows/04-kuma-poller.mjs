import { wf, n } from '../scripts/wf.mjs';

export default (inv) => {
  if (!(inv.global.endpoints.uptime_kuma && inv.global.credentials.uptime_kuma)) return null;
  const interval = (inv.global.schedules || {}).kuma_poll_minutes || 2;
  const trigger = `Every ${interval} min`;
  return wf('HLA 04 Intake: Uptime Kuma poller',
    `${trigger}: Uptime Kuma /metrics -> down twice = firing uptime_down, up twice = resolved; Kuma unreachable 3x = one observability alert. State in kv "kuma_state".`,
    [
      n.schedule(trigger, { field: 'minutes', minutesInterval: interval }),
      n.config(),
      n.pg('Load state', "SELECT COALESCE((SELECT value FROM kv WHERE key = 'kuma_state'), '{}'::jsonb) AS value;"),
      n.http('Kuma metrics', {
        method: 'GET', url: '{{CFG:global.endpoints.uptime_kuma.url}}/metrics', authentication: 'genericCredentialType', genericAuthType: 'httpBasicAuth',
        options: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } }, timeout: 15000 },
      }, { credentials: { httpBasicAuth: { name: '{{CRED:uptime_kuma}}' } } }),
      n.code('Decide', 'code/04-kuma-poller/decide.js'),
      n.pg('Save state', "INSERT INTO kv (key, value, updated_at) VALUES ('kuma_state', $1::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();", '[JSON.stringify($json.state)]'),
      n.code('Alerts', 'code/04-kuma-poller/alerts.js'),
      n.exec('Incident manager', '10-incident-manager', { alerts: '={{ $json.alerts }}', source: 'kuma' }, { types: { alerts: 'array' } }),
    ],
    [[trigger, 'Config'], ['Config', 'Load state'], ['Load state', 'Kuma metrics'], ['Kuma metrics', 'Decide'], ['Decide', 'Save state'], ['Save state', 'Alerts'], ['Alerts', 'Incident manager']],
    { saveDataSuccessExecution: 'none' });
};
