import { createRequire } from 'node:module';
import { wf, n } from '../scripts/wf.mjs';
const require = createRequire(import.meta.url);
const { analystStages } = require('../lib/trends.js');

const SAVE = `WITH p AS (SELECT $1::jsonb AS p),
run AS (
  INSERT INTO trend_runs (overall, headline, summary, model, duration_s, counts, analysis, error)
  SELECT p->>'overall', p->>'headline', p->>'summary', p->>'model', (p->>'duration_s')::numeric, p->'counts', p->'analysis', p->>'error' FROM p
  RETURNING id, page_key),
f AS (
  INSERT INTO findings (run_id, source, host, metric, severity, trend, summary, detail, recommendation)
  SELECT run.id, 'daily', x->>'host', x->>'metric', x->>'severity', x->>'trend', x->>'summary', x->>'detail', x->>'recommendation'
  FROM run, p, jsonb_array_elements(COALESCE(p->'findings', '[]'::jsonb)) x
  RETURNING 1)
SELECT (SELECT id FROM run) AS run_id, (SELECT page_key FROM run) AS page_key, (SELECT count(*) FROM f) AS findings,
       COALESCE((SELECT jsonb_agg(fingerprint) FROM alerts WHERE source = 'daily' AND status = 'firing'), '[]'::jsonb) AS firing_daily;`;

// Active and recovered incidents for the report's Open and Recovered lines, worst first. source: incidents the
// daily report itself opened are its findings already, not listed again.
const OPEN_INCIDENTS = `SELECT count(*) OVER () AS total, code, status, severity, title, hosts, source
FROM incidents WHERE status IN ('open', 'investigating', 'diagnosed', 'recovered')
ORDER BY (severity = 'critical') DESC, (status = 'recovered'), opened_at DESC LIMIT 10;`;

const SAVE_PAGE = 'UPDATE trend_runs SET page = $1::jsonb WHERE id = $2 RETURNING page_key;';

// One chain per model, so an empty or unparseable answer (not only an error) moves on to the next.
// The local model reads the compact prompt (user_local / system_local).
const chain = (name, position, local) => ({
  name, type: '@n8n/n8n-nodes-langchain.chainLlm', typeVersion: 1.9, position, onError: 'continueRegularOutput',
  parameters: { promptType: 'define', text: `={{ $('Prompt').first().json.user${local ? '_local' : ''} }}`,
    messages: { messageValues: [{ message: `={{ $('Prompt').first().json.system${local ? '_local' : ''} }}` }] } },
});

// /trends @name (models.test): the same data for a test model on its own OpenAI-compatible server, straight to a
// message. No Save run and no Incident manager on this branch, and no other model answers in its place.
const testBranch = (inv, first) => {
  const tests = Object.values(inv.global.models.test || {});
  if (!tests.length) return { nodes: [], edges: [['Prompt', first]] };
  return {
    nodes: [
      { name: 'Test model?', type: 'n8n-nodes-base.switch', typeVersion: 3.3, position: [1680, 0],
        parameters: { mode: 'expression', numberOutputs: 2, output: "={{ $('Start').first().json.model ? 1 : 0 }}" } },
      Object.assign(n.code('Test request', 'code/45-daily-trends/test-request.js'), { position: [1920, -480] }),
      Object.assign(n.http('Ask test model', {
        method: 'POST', url: '={{ $json.url }}', sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.body) }}',
        sendHeaders: true, specifyHeaders: 'json', jsonHeaders: "={{ JSON.stringify($json.token_env ? { Authorization: 'Bearer ' + $env[$json.token_env] } : {}) }}",
        options: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } }, timeout: Math.max(...tests.map((t) => t.timeout_s || 600)) * 1000 },
      }), { position: [2160, -480] }),
      Object.assign(n.code('Test message', 'code/45-daily-trends/test-message.js'), { position: [2400, -480] }),
    ],
    edges: [['Prompt', 'Test model?'], ['Test model?', 0, first], ['Test model?', 1, 'Test request'], ['Test request', 'Ask test model'], ['Ask test model', 'Test message'], ['Test message', 'Send']],
  };
};

export default (inv) => {
  const prov = inv.global.models.providers;
  const times = (inv.global.schedules || {}).daily_trends || ['07:00', '22:00'];
  const hours = [...new Set(times.map((t) => Number(t.split(':')[0])))].join(',');
  const minute = Number((times[0] || '07:00').split(':')[1]);
  const stages = analystStages(inv);
  if (!stages.some((st) => st.key !== 'local')) throw new Error('models.daily_analyst.chain needs claude or deepseek');
  const modelNode = (st, i, node = st.node, pos = [2400 + i * 480, 360 + i * 120]) => {
    const name = `${node} model`;
    if (st.key === 'local') return { name, type: '@n8n/n8n-nodes-langchain.lmChatOpenAi', typeVersion: 1.3, position: pos,
      parameters: { model: { __rl: true, value: prov.local.model, mode: 'id' }, options: { maxTokens: prov.local.max_tokens || 4096, temperature: 0.2, timeout: (prov.local.timeout_s || 1800) * 1000 } },
      credentials: { openAiApi: { name: '{{CRED:local_llm}}' } } };
    return n[st.key](prov[st.key], pos, name);
  };
  const stageNodes = []; const stageEdges = [];
  const sw = (name, position, outputs) => ({ name, type: 'n8n-nodes-base.switch', typeVersion: 3.3, position,
    parameters: { mode: 'expression', numberOutputs: outputs, output: '={{ $json.__route }}' } });
  stages.forEach((st, i) => {
    const x = 2400 + i * 480;
    const last = i === stages.length - 1;
    const next = last ? 'Analysis' : stages[i + 1].node;
    stageNodes.push(chain(st.node, [x, i * 120], st.key === 'local'), modelNode(st, i));
    if (last && !st.retry) { stageEdges.push([st.node, 'Analysis']); return; }
    const check = `Check ${st.key}`; const route = `${st.key} answered?`;
    stageNodes.push(Object.assign(n.code(check, `code/45-daily-trends/${st.retry ? 'route-retry' : 'route'}.js`), { position: [x + 160, i * 120] }),
      sw(route, [x + 320, i * 120], st.retry ? 3 : 2));
    stageEdges.push([st.node, check], [check, route], [route, 0, 'Analysis'], [route, 1, next]);
    if (!st.retry) return;
    // one more try of the same model after an empty answer, then on as before
    const rcheck = `Check ${st.key} retry`; const rroute = `${st.key} retry answered?`;
    stageNodes.push(chain(st.retry, [x, i * 120 - 240]), modelNode(st, i, st.retry, [x, i * 120 + 600]),
      Object.assign(n.code(rcheck, 'code/45-daily-trends/route.js'), { position: [x + 160, i * 120 - 240] }), sw(rroute, [x + 320, i * 120 - 240], 2));
    stageEdges.push([route, 2, st.retry], [st.retry, rcheck], [rcheck, rroute], [rroute, 0, 'Analysis'], [rroute, 1, next]);
  });
  const test = testBranch(inv, stages[0].node);
  const ax = 2400 + stages.length * 480;
  const nodes = [
    { name: 'Schedule', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.3, position: [0, -100],
      parameters: { rule: { interval: [{ field: 'cronExpression', expression: `${minute} ${hours} * * *` }] } } },
    Object.assign(n.trigger({ trigger: 'string', chat_id: 'string', model: 'string', focus: 'string' }), { position: [0, 100] }),
    Object.assign({ name: 'Start', type: 'n8n-nodes-base.code', typeVersion: 2, position: [240, 0], parameters: { jsCode: 'const j = $input.first().json || {};\nconst trigger = j.trigger || "schedule";\n// a test model only for /trends @name\nconst model = trigger === "telegram" && j.model ? j.model : null;\nreturn [{ json: { chat_id: j.chat_id || null, trigger, model, focus: model && j.focus ? j.focus : null } }];' } }),
    Object.assign(n.config(), { position: [480, 0] }),
    Object.assign(n.code('Queries', 'code/45-daily-trends/queries.js'), { position: [720, 0] }),
    Object.assign(n.http('Prometheus', {
      method: 'GET', url: '={{ $json.url }}', sendQuery: true, specifyQuery: 'json', jsonQuery: '={{ JSON.stringify($json.qs) }}',
      options: { response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } }, timeout: 60000, batching: { batch: { batchSize: 5, batchInterval: 200 } } },
    }), { position: [960, 0] }),
    Object.assign(n.code('Aggregate', 'code/45-daily-trends/aggregate.js'), { position: [1200, 0] }),
    Object.assign(n.code('Prompt', 'code/45-daily-trends/prompt.js'), { position: [1440, 0] }),
    ...test.nodes,
    ...stageNodes,
    Object.assign(n.code('Analysis', 'code/45-daily-trends/analysis.js'), { position: [ax, 0] }),
    Object.assign(n.pg('Save run', SAVE, '[JSON.stringify($json.p)]'), { position: [ax + 240, 0] }),
    Object.assign(n.code('Trend alerts', 'code/45-daily-trends/alerts.js'), { position: [ax + 480, 160] }),
    Object.assign(n.exec('Incident manager', '10-incident-manager', { alerts: '={{ $json.alerts }}', source: 'daily' }, { types: { alerts: 'array' } }), { position: [ax + 720, 160] }),
    Object.assign(n.pg('Open incidents', OPEN_INCIDENTS, null, { alwaysOutputData: true, onError: 'continueRegularOutput' }), { position: [ax + 480, -160] }),
    Object.assign(n.code('Page', 'code/45-daily-trends/page.js'), { position: [ax + 720, -160] }),
    Object.assign(n.pg('Save page', SAVE_PAGE, '[JSON.stringify($json.page), $json.run_id]', { alwaysOutputData: true, onError: 'continueRegularOutput' }), { position: [ax + 960, -160] }),
    Object.assign(n.code('Message', 'code/45-daily-trends/message.js'), { position: [ax + 1200, -160] }),
    Object.assign(n.exec('Send', '60-telegram-send', { messages: '={{ $json.messages }}' }, { types: { messages: 'array' } }), { position: [ax + 1440, -160] }),
  ];
  const edges = [['Schedule', 'Start'], ['When called', 'Start'], ['Start', 'Config'], ['Config', 'Queries'], ['Queries', 'Prometheus'], ['Prometheus', 'Aggregate'],
    ['Aggregate', 'Prompt'], ...test.edges, ...stageEdges,
    ['Analysis', 'Save run'], ['Save run', 'Trend alerts'], ['Trend alerts', 'Incident manager'], ['Save run', 'Open incidents'], ['Open incidents', 'Page'], ['Page', 'Save page'], ['Save page', 'Message'], ['Message', 'Send']];
  const w = wf('HLA 45 Trends: Daily report',
    `Twice daily (${times.join(', ')}) or on /trends: ${inv.queries.queries.length} PromQL queries over ${inv.queries.window.days} days -> aggregate -> analyst (${stages.map((st) => st.key).join(' -> ')}, each tried in turn until one answers with valid JSON; an empty answer from a model with retry_empty is retried once; the local model gets only the flagged rows) -> trend_runs + findings -> warning+ findings become incidents (source daily) -> report page (HLA 48, 7-day sparklines) -> Telegram report: count line, one table of active findings, short trends, green system checks, open and recovered incidents, buttons to the page and Grafana.`,
    nodes, edges, { executionTimeout: 45 * 60 });
  for (const c of stages.flatMap((st) => [st.node, st.retry].filter(Boolean))) w.connections[`${c} model`] = { ai_languageModel: [[{ node: c, type: 'ai_languageModel', index: 0 }]] };
  return w;
};
