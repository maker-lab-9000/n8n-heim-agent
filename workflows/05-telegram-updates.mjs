import { wf, n } from '../scripts/wf.mjs';

export default wf('HLA 05 Telegram: Handle updates',
  'Called by HLA 02 with the getUpdates reply (text) when it holds something. Saves the offset in kv. Only allowed users/chat (global.yaml telegram). Routes commands and buttons to agent_command(), HLA 20, HLA 41, HLA 46, HLA 45. A rejected bot token fails here.',
  [
    n.trigger({ data: 'string' }),
    n.config(),
    n.code('Route', 'code/05-telegram-updates/route.js'),
    n.pg('Save offset', "INSERT INTO kv (key, value, updated_at) VALUES ('telegram_offset', to_jsonb($1::bigint), now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now() WHERE (kv.value)::bigint < $1::bigint;", '[$json.next_offset]'),
    n.code('Actions', 'code/05-telegram-updates/actions.js'),
    { name: 'By route', type: 'n8n-nodes-base.switch', typeVersion: 3.3, parameters: { mode: 'expression', numberOutputs: 5, output: '={{ $json.route }}' } },
    Object.assign(n.pg('Command', 'SELECT $1::jsonb AS a, agent_command($1::jsonb) AS r;', '[JSON.stringify($json)]'), { position: [2160, -240] }),
    Object.assign(n.code('Format', 'code/05-telegram-updates/format.js'), { position: [2400, -240] }),
    Object.assign(n.exec('Reply', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' } }), { position: [2640, -240] }),
    Object.assign(n.exec('Investigate', '20-investigate', {
      incident_id: 0, investigation_id: 0, trigger: "={{ $json.type === 'investigate_deeper' ? 'deeper' : 'telegram' }}", target: '={{ $json.ref }}',
      range: '={{ $json.range || "" }}', requested_by: '={{ $json.user_id }}', symptoms: '={{ $json.prompt || "" }}', chat_id: '={{ String($json.chat_id) }}', model: '={{ $json.model || "" }}',
    }, { each: true, wait: false, types: { incident_id: 'number', investigation_id: 'number' } }), { position: [2160, -60] }),
    Object.assign(n.exec('Feedback', '41-feedback', { action: '={{ $json }}' }, { each: true, types: { action: 'object' } }), { position: [2160, 100] }),
    Object.assign(n.exec('Export', '46-export', { days: '={{ $json.days }}', chat_id: '={{ String($json.chat_id) }}' }, { each: true, wait: false, types: { days: 'number' } }), { position: [2160, 260] }),
    Object.assign(n.exec('Trends', '45-daily-trends', { trigger: 'telegram', chat_id: '={{ String($json.chat_id) }}', model: '={{ $json.model || "" }}', focus: '={{ $json.prompt || "" }}' }, { each: true, wait: false }), { position: [2160, 420] }),
  ],
  [['When called', 'Config'], ['Config', 'Route'], ['Route', 'Save offset'], ['Save offset', 'Actions'], ['Actions', 'By route'],
    ['By route', 0, 'Command'], ['Command', 'Format'], ['Format', 'Reply'],
    ['By route', 1, 'Investigate'], ['By route', 2, 'Feedback'], ['By route', 3, 'Export'], ['By route', 4, 'Trends']],
  { saveDataSuccessExecution: 'none' });
