import { wf, n } from '../scripts/wf.mjs';

// GET <endpoints.report_page.url>?k=<page key>: one investigation or daily-report page. No auth header (a browser
// opens it from Telegram): the 32-hex random key is the access control. Off until endpoints.report_page is set.
export default (inv) => (!(inv.global.endpoints.report_page && inv.global.endpoints.report_page.url) ? null : wf('HLA 48 Report page',
  'Serves the report pages linked from Telegram: GET /webhook/hla-report?k=<key> -> agent_report_page(key) -> HTML (findings table with filters, root cause, actions, 7-day sparklines, evidence log, what the model needs). Unknown keys get a "not found" page.',
  [
    n.webhook('Request', { httpMethod: 'GET', path: 'hla-report', responseMode: 'responseNode', options: {} }),
    n.code('Key', 'code/48-report-page/key.js'),
    n.pg('Load', 'SELECT agent_report_page($1) AS r;', '[$json.k]'),
    n.code('Render', 'code/48-report-page/render.js'),
    { name: 'Respond', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.1,
      parameters: { respondWith: 'text', responseBody: '={{ $json.html }}',
        options: { responseCode: '={{ $json.status }}', responseHeaders: { entries: [
          { name: 'Content-Type', value: 'text/html; charset=utf-8' }, { name: 'Cache-Control', value: 'no-store' }, { name: 'X-Robots-Tag', value: 'noindex' }] } } } },
  ],
  [['Request', 'Key'], ['Key', 'Load'], ['Load', 'Render'], ['Render', 'Respond']],
  { saveDataSuccessExecution: 'none' }));
