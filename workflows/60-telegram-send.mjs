import { wf, n } from '../scripts/wf.mjs';

export default wf('HLA 60 Telegram: Send',
  'Send Bot API calls. Input: messages = [{method (sendMessage|editMessageText|answerCallbackQuery|sendDocument...), payload (Bot API JSON), incident?, incident_id?, kind?}]. Long sendMessage texts are chunked. Returns {results: [{ok, message_id, incident, incident_id, kind, error}], failed}. A failed card edit (kind card_edit, fallback_send) is sent anew; every card sent stores its message id in incidents.telegram_message_id. The bot token comes from the n8n env var named in global.yaml telegram.token_env.',
  [
    n.trigger({ messages: 'array' }),
    n.code('Split', 'code/60-telegram-send/split.js'),
    n.http('Bot API', {
      method: 'POST',
      url: "={{ 'https://api.telegram.org/bot' + $env['{{CFG:global.telegram.token_env}}'] + '/' + $json.method }}",
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.payload) }}',
      options: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } }, timeout: 20000, batching: { batch: { batchSize: 1, batchInterval: 400 } } },
    }),
    n.code('Return', 'code/60-telegram-send/return.js'),
    n.code('Fallback', 'code/60-telegram-send/fallback.js'),
    { name: 'Any resend', type: 'n8n-nodes-base.switch', typeVersion: 3.3, parameters: { mode: 'expression', numberOutputs: 2, output: '={{ $json.skip ? 1 : 0 }}' } },
    n.http('Resend', {
      method: 'POST',
      url: "={{ 'https://api.telegram.org/bot' + $env['{{CFG:global.telegram.token_env}}'] + '/' + $json.method }}",
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.payload) }}',
      options: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } }, timeout: 20000, batching: { batch: { batchSize: 1, batchInterval: 400 } } },
    }),
    n.code('Resent', 'code/60-telegram-send/resent.js'),
    n.code('Card ids', 'code/60-telegram-send/card-ids.js'),
    n.pg('Save card ids', 'UPDATE incidents i SET telegram_message_id = x.mid FROM jsonb_to_recordset($1::jsonb) AS x(id bigint, mid bigint) WHERE i.id = x.id RETURNING i.id;', '[JSON.stringify($json.rows)]', { alwaysOutputData: true }),
    n.code('Result', 'code/60-telegram-send/result.js'),
  ],
  [['When called', 'Split'], ['Split', 'Bot API'], ['Bot API', 'Return'], ['Return', 'Fallback'], ['Fallback', 'Any resend'],
    ['Any resend', 0, 'Resend'], ['Any resend', 1, 'Card ids'], ['Resend', 'Resent'], ['Resent', 'Card ids'], ['Card ids', 'Save card ids'], ['Save card ids', 'Result']],
  { saveDataSuccessExecution: 'none', callerPolicy: 'workflowsFromSameOwner' });
