// The workflows whose runs call models, each with its n8n API list URL (newest 100 executions).
const inv = $('Config').first().json.inventory;
const base = inv.global.endpoints.n8n_api.url.replace(/\/$/, '');
const T = [
  { key: '20-investigate', task: 'investigator', id: '{{WF:20-investigate}}' },
  { key: '45-daily-trends', task: 'daily_analyst', id: '{{WF:45-daily-trends}}' },
];
return T.map((t) => ({ json: Object.assign({}, t, { url: `${base}/api/v1/executions?workflowId=${t.id}&limit=100` }) }));
