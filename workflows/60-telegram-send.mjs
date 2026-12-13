import { wf, n } from '../scripts/wf.mjs';

export default wf('HLA 60 Telegram: Send',
  'Send Bot API calls. Input: messages = [{method (sendMessage|editMessageText|answerCallbackQuery|sendDocument...), payload (Bot API JSON), incident?, incident_id?, kind?}]. Long sendMessage texts are chunked. Returns {results: [{ok, message_id, incident, incident_id, kind, error}], failed}. The bot token comes from the n8n env var named in global.yaml telegram.token_env.',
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
  ],
  [['When called', 'Split'], ['Split', 'Bot API'], ['Bot API', 'Return']],
  { saveDataSuccessExecution: 'none', callerPolicy: 'workflowsFromSameOwner' });
