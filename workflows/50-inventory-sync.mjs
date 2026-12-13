import { wf, n } from '../scripts/wf.mjs';

export default (inv) => {
  if (!(inv.global.endpoints.proxmox && inv.global.credentials.proxmox)) return null;
  const [h, m] = String((inv.global.schedules || {}).inventory_sync || '06:30').split(':').map(Number);
  return wf('HLA 50 Inventory: Sync check',
    'Daily: Proxmox /cluster/resources vs the inventory. Telegram when guests exist that the inventory does not know (or the reverse), only when that changes.',
    [
      n.schedule('Daily', { field: 'cronExpression', expression: `${m} ${h} * * *` }),
      n.config(),
      n.pg('Load', "SELECT (SELECT value FROM kv WHERE key = 'inventory_sync') AS value;"),
      n.http('Cluster resources', {
        method: 'GET', url: '{{CFG:global.endpoints.proxmox.url}}/api2/json/cluster/resources', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
        options: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } }, timeout: 30000, allowUnauthorizedCerts: inv.global.endpoints.proxmox?.verify_tls === false },
      }, { credentials: { httpHeaderAuth: { name: '{{CRED:proxmox}}' } } }),
      n.code('Diff', 'code/50-inventory-sync/diff.js'),
      n.pg('Save', "INSERT INTO kv (key, value, updated_at) VALUES ('inventory_sync', $1::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();", '[JSON.stringify($json.state)]'),
      n.code('Message', 'code/50-inventory-sync/message.js'),
      n.exec('Send', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' } }),
    ],
    [['Daily', 'Config'], ['Config', 'Load'], ['Load', 'Cluster resources'], ['Cluster resources', 'Diff'], ['Diff', 'Save'], ['Save', 'Message'], ['Message', 'Send']],
    { saveDataSuccessExecution: 'none' });
};
