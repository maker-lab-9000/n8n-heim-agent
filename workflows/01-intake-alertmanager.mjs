import { wf, n } from '../scripts/wf.mjs';

export default wf('HLA 01 Intake: Alertmanager webhook',
  'Alertmanager receiver "n8n" (send_resolved: true). Header-auth protected. Answers 200 at once, then hands the alerts to HLA 10.',
  [
    n.webhook('Alertmanager', { httpMethod: 'POST', path: 'hla-alertmanager', authentication: 'headerAuth', responseMode: 'onReceived', options: {} },
      { httpHeaderAuth: { name: '{{CRED:alertmanager_webhook}}' } }),
    n.config(),
    n.code('Normalize', 'code/01-intake-alertmanager/normalize.js'),
    n.exec('Incident manager', '10-incident-manager', { alerts: '={{ $json.alerts }}', source: '={{ $json.source }}' }, { types: { alerts: 'array' } }),
  ],
  [['Alertmanager', 'Config'], ['Config', 'Normalize'], ['Normalize', 'Incident manager']]);
