import { wf, n } from '../scripts/wf.mjs';

export default (inv) => {
  const interval = (inv.global.schedules || {}).telegram_poll_seconds || 10;
  const trigger = `Every ${interval} s`;
  return wf('HLA 02 Telegram: Poll bot updates',
    `${trigger}: getUpdates (long poll 7 s) on the agent bot, offset in kv. Only allowed users/chat (global.yaml telegram). Routes commands and buttons to agent_command(), HLA 20, HLA 41, HLA 46, HLA 45.`,
    [
      n.schedule(trigger, { field: 'seconds', secondsInterval: interval }),
      n.config(),
      n.pg('Load offset', "SELECT COALESCE((SELECT value FROM kv WHERE key = 'telegram_offset'), '0'::jsonb) AS offset;"),
      n.http('getUpdates', {
        method: 'POST',
        url: "={{ 'https://api.telegram.org/bot' + $env['{{CFG:global.telegram.token_env}}'] + '/getUpdates' }}",
        sendBody: true, specifyBody: 'json',
        jsonBody: '={{ JSON.stringify({ offset: Number($json.offset) || 0, timeout: 7, allowed_updates: ["message", "callback_query"] }) }}',
        options: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } }, timeout: 15000 },
      }),
      n.code('Route', 'code/02-telegram-poller/route.js'),
      n.pg('Save offset', "INSERT INTO kv (key, value, updated_at) VALUES ('telegram_offset', to_jsonb($1::bigint), now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now() WHERE (kv.value)::bigint < $1::bigint;", '[$json.next_offset]'),
      n.code('Actions', 'code/02-telegram-poller/actions.js'),
      { name: 'By route', type: 'n8n-nodes-base.switch', typeVersion: 3.3, parameters: { mode: 'expression', numberOutputs: 5, output: '={{ $json.route }}' } },
      Object.assign(n.pg('Command', 'SELECT $1::jsonb AS a, agent_command($1::jsonb) AS r;', '[JSON.stringify($json)]'), { position: [2160, -240] }),
      Object.assign(n.code('Format', 'code/02-telegram-poller/format.js'), { position: [2400, -240] }),
      Object.assign(n.exec('Reply', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' } }), { position: [2640, -240] }),
      Object.assign(n.exec('Investigate', '20-investigate', {
        incident_id: 0, investigation_id: 0, trigger: "={{ $json.type === 'investigate_deeper' ? 'deeper' : 'telegram' }}", target: '={{ $json.ref }}',
        range: '={{ $json.range || "" }}', requested_by: '={{ $json.user_id }}', symptoms: '={{ $json.prompt || "" }}', chat_id: '={{ String($json.chat_id) }}', model: '={{ $json.model || "" }}',
      }, { each: true, wait: false, types: { incident_id: 'number', investigation_id: 'number' } }), { position: [2160, -60] }),
      Object.assign(n.exec('Feedback', '41-feedback', { action: '={{ $json }}' }, { each: true, types: { action: 'object' } }), { position: [2160, 100] }),
      Object.assign(n.exec('Export', '46-export', { days: '={{ $json.days }}', chat_id: '={{ String($json.chat_id) }}' }, { each: true, wait: false, types: { days: 'number' } }), { position: [2160, 260] }),
      Object.assign(n.exec('Trends', '45-daily-trends', { trigger: 'telegram', chat_id: '={{ String($json.chat_id) }}' }, { wait: false }), { position: [2160, 420] }),
    ],
    [[trigger, 'Config'], ['Config', 'Load offset'], ['Load offset', 'getUpdates'], ['getUpdates', 'Route'], ['Route', 'Save offset'], ['Save offset', 'Actions'], ['Actions', 'By route'],
      ['By route', 0, 'Command'], ['Command', 'Format'], ['Format', 'Reply'],
      ['By route', 1, 'Investigate'], ['By route', 2, 'Feedback'], ['By route', 3, 'Export'], ['By route', 4, 'Trends']],
    { saveDataSuccessExecution: 'none' });
};
