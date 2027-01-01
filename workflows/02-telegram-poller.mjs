import { wf, n } from '../scripts/wf.mjs';

// Keep this workflow tiny and do not call HLA 00 here: n8n writes a copy of the whole workflow to its
// database for every run, also for runs it does not keep, and this one runs 8,640 times a day.
export default (inv) => {
  const interval = (inv.global.schedules || {}).telegram_poll_seconds || 10;
  const trigger = `Every ${interval} s`;
  // leaves HLA 05 about 4 s to save the offset before the next poll, or that poll gets the same updates again
  const wait = Math.max(1, Math.min(6, interval - 4));
  return wf('HLA 02 Telegram: Poll bot updates',
    `${trigger}: getUpdates (long poll ${wait} s) on the agent bot, offset in kv. A reply that holds something goes to HLA 05; an empty one or a network blip ends here.`,
    [
      n.schedule(trigger, { field: 'seconds', secondsInterval: interval }),
      n.pg('Load offset', "SELECT COALESCE((SELECT value FROM kv WHERE key = 'telegram_offset'), '0'::jsonb) AS offset;"),
      n.http('getUpdates', {
        method: 'POST',
        url: "={{ 'https://api.telegram.org/bot' + $env['{{CFG:global.telegram.token_env}}'] + '/getUpdates' }}",
        sendBody: true, specifyBody: 'json',
        jsonBody: `={{ JSON.stringify({ offset: Number($json.offset) || 0, timeout: ${wait}, allowed_updates: ["message", "callback_query"] }) }}`,
        options: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } }, timeout: 15000 },
      }),
      // 0: something to handle (updates, or an error HLA 05 judges), 1: nothing new or no reply
      { name: 'Any updates', type: 'n8n-nodes-base.switch', typeVersion: 3.3, parameters: { mode: 'expression', numberOutputs: 2, output: '={{ !$json.data || /^\\s*\\{"ok":true,"result":\\[\\]\\}/.test($json.data) ? 1 : 0 }}' } },
      n.exec('Handle updates', '05-telegram-updates', { data: '={{ $json.data }}' }, { wait: false }),
    ],
    [[trigger, 'Load offset'], ['Load offset', 'getUpdates'], ['getUpdates', 'Any updates'], ['Any updates', 0, 'Handle updates']],
    { saveDataSuccessExecution: 'none' });
};
