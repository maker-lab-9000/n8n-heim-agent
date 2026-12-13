import { wf, n } from '../scripts/wf.mjs';

// Off until global.yaml has endpoints.n8n_api and credentials.n8n_api (an n8n API key).
export default (inv) => (!(inv.global.endpoints.n8n_api && inv.global.credentials.n8n_api) ? null : wf('HLA 47 Usage: Model tokens',
  'Every 10 min: reads the finished runs of HLA 20 (investigations) and HLA 45 (daily report) through the n8n API, sums tokens, calls and cost per model node -> model_usage; corrects the investigation\'s tokens, cost and model (the one that answered). Watermark per workflow in kv "usage_watermark". n8n Code nodes cannot read a model node\'s token counts, hence the API.',
  [
    n.schedule('Every 10 min', { field: 'minutes', minutesInterval: 10 }),
    n.config(),
    n.pg('Watermark', "SELECT COALESCE((SELECT value FROM kv WHERE key = 'usage_watermark'), '{}'::jsonb) AS value;"),
    n.code('Targets', 'code/47-usage/targets.js'),
    n.http('List executions', {
      method: 'GET', url: '={{ $json.url }}', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      options: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } }, timeout: 30000 },
    }, { credentials: { httpHeaderAuth: { name: '{{CRED:n8n_api}}' } } }),
    n.code('Pick', 'code/47-usage/pick.js'),
    n.http('Execution', {
      method: 'GET', url: '={{ $json.url }}', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      options: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } }, timeout: 60000, batching: { batch: { batchSize: 1, batchInterval: 200 } } },
    }, { credentials: { httpHeaderAuth: { name: '{{CRED:n8n_api}}' } } }),
    n.code('Usage', 'code/47-usage/usage.js'),
    n.pg('Save', '@file:code/47-usage/save.sql', '[JSON.stringify($json.payloads), JSON.stringify($json.watermark)]'),
  ],
  [['Every 10 min', 'Config'], ['Config', 'Watermark'], ['Watermark', 'Targets'], ['Targets', 'List executions'], ['List executions', 'Pick'],
    ['Pick', 'Execution'], ['Execution', 'Usage'], ['Usage', 'Save']],
  { saveDataSuccessExecution: 'none' }));
