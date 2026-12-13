import { wf, n } from '../scripts/wf.mjs';

export default wf('HLA 90 Error handler',
  'Error workflow of every HLA workflow: one Telegram line per failing workflow, throttled to one per 30 minutes via kv.',
  [
    { name: 'Error Trigger', type: 'n8n-nodes-base.errorTrigger', typeVersion: 1, parameters: {} },
    n.config(),
    n.pg('Throttle', `INSERT INTO kv (key, value, updated_at) VALUES ('error:' || $1, jsonb_build_object('message', $2::text), now())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
WHERE kv.updated_at < now() - interval '30 minutes'
RETURNING key;`, "[$('Error Trigger').first().json.workflow.id || 'unknown', String(($('Error Trigger').first().json.execution.error || {}).message || '')]",
    { alwaysOutputData: true, onError: 'continueRegularOutput' }),
    n.code('Format', 'code/90-error-handler/format.js'),
    n.exec('Send', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' } }),
  ],
  [['Error Trigger', 'Config'], ['Config', 'Throttle'], ['Throttle', 'Format'], ['Format', 'Send']],
  { errorWorkflow: undefined });
