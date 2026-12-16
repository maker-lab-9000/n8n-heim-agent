import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadInventory } from '../scripts/load.mjs';
import { renderWorkflow, loadSource } from '../scripts/build.mjs';
import { runCode, node } from './n8nsim.mjs';
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
const wf = renderWorkflow(await loadSource(path.join(root, 'workflows/45-daily-trends.mjs'), inv), inv, '45').workflow;
const code = (n) => node(wf, n).parameters.jsCode;

// answers: what each analyst stage returns, in chain order (DeepSeek, Claude, local); stages after the
// first valid answer do not run (absent from nodes), as in n8n.
async function pipeline(answers) {
  const T = Math.floor(Date.now() / 1000);
  const nodes = { Config: [{ json: { inventory: inv } }], Start: [{ json: { chat_id: '77' } }] };
  nodes.Queries = await runCode(code('Queries'), { nodes });
  const http = nodes.Queries.map((q, i) => ({ json: i === 1 ? { error: { message: 'timeout' } } : { statusCode: 200, data: JSON.stringify({ status: 'success', data: { resultType: 'matrix',
    result: [{ metric: { instance: '192.0.2.24:9100' }, values: [[T - 86400 * 2, q.json.query.qid === 'cpu_busy' ? '50' : '1'], [T, q.json.query.qid === 'cpu_busy' ? '99' : '1']] }] } }) } }));
  nodes.Aggregate = await runCode(code('Aggregate'), { nodes, input: http });
  nodes.Prompt = await runCode(code('Prompt'), { nodes, input: nodes.Aggregate });
  // follow the workflow's own wiring: each answer goes to the next analyst node that runs
  const to = (from, out = 0) => ((wf.connections[from] || {}).main[out] || []).map((c) => c.node);
  const routes = [];
  let cur = to('Prompt')[0];
  for (const ans of answers) {
    nodes[cur] = [{ json: ans }];
    const next = to(cur)[0];
    if (next === 'Analysis') break;
    const r = await runCode(code(next), { nodes, input: nodes[cur] });
    routes.push(r[0].json.__route);
    cur = to(to(next)[0], r[0].json.__route)[0];
    if (cur === 'Analysis') break;
  }
  nodes.Analysis = await runCode(code('Analysis'), { nodes, input: [{ json: {} }] });
  const alerts = await runCode(code('Trend alerts'), { nodes, input: [{ json: { run_id: 1, firing_daily: ['web|trend|old'] } }] });
  nodes['Open incidents'] = [{ json: { total: 2, code: 'INC-0003', status: 'open', severity: 'critical', title: 'Disk full', hosts: ['web'] } }, { json: { total: 2, code: 'INC-0004', status: 'recovered', severity: 'warning', title: 'x', hosts: ['pve-lab'] } }];
  nodes['Save run'] = [{ json: { run_id: 7, page_key: 'ef'.repeat(16) } }];
  const page = await runCode(code('Page'), { nodes });
  nodes['Save page'] = [{ json: { page_key: 'ef'.repeat(16) } }];
  const msg = await runCode(code('Message'), { nodes });
  return { nodes, alerts, msg, routes, page: page[0].json };
}

const ANSWER = { overallHealth: 'warning', headline: 'CPU hot on worker-vm', executiveSummary: 's', watchlist: [],
  categories: { CPU: { status: 'warn', insight: 'worker-vm 99%' } },
  findings: [{ severity: 'warning', host: 'worker-vm', metric: 'CPU busy', trend: 'rising', summary: 'CPU 99%', detail: 'd', recommendation: 'check' }],
  changes: [{ host: 'worker-vm', metric: 'CPU busy', from: 50, to: 99, unit: '%', note: 'batch job' }] };

test('trends: the workflow chains one analyst per model, each checked before the next', () => {
  const names = wf.nodes.map((x) => x.name);
  for (const nm of ['Analyst', 'Analyst model', 'Check deepseek', 'deepseek answered?', 'Analyst (Claude)', 'Analyst (Claude) model', 'Check claude', 'claude answered?', 'Analyst (local)', 'Analyst (local) model', 'Open incidents'])
    assert.ok(names.includes(nm), nm);
  const to = (from, out = 0) => (wf.connections[from].main[out] || []).map((c) => c.node);
  assert.deepEqual(to('Prompt'), ['Analyst']);
  assert.deepEqual(to('deepseek answered?', 0), ['Analysis']);
  assert.deepEqual(to('deepseek answered?', 1), ['Analyst (Claude)']);
  assert.deepEqual(to('deepseek answered?', 2), ['Analyst (DeepSeek retry)']);
  assert.deepEqual(to('Analyst (DeepSeek retry)'), ['Check deepseek retry']);
  assert.deepEqual(to('deepseek retry answered?', 0), ['Analysis']);
  assert.deepEqual(to('deepseek retry answered?', 1), ['Analyst (Claude)']);
  assert.deepEqual(to('claude answered?', 1), ['Analyst (local)']);
  assert.deepEqual(to('Analyst (local)'), ['Analysis']);
  assert.deepEqual(to('Save run').sort(), ['Open incidents', 'Trend alerts']);
  assert.deepEqual(to('Open incidents'), ['Page']);
  assert.deepEqual(to('Page'), ['Save page']);
  assert.deepEqual(to('Save page'), ['Message']);
  assert.match(node(wf, 'Save page').parameters.query, /UPDATE trend_runs SET page/);
  assert.match(node(wf, 'Save run').parameters.query, /page_key/);
  assert.equal(wf.connections['Analyst model'].ai_languageModel[0][0].node, 'Analyst');
  assert.equal(node(wf, 'Analyst model').parameters.options.maxTokens, inv.global.models.providers.deepseek.max_tokens);
  assert.ok(wf.nodes.filter((x) => x.type.endsWith('chainLlm')).every((x) => !x.parameters.needsFallback));
});

test('trends: aggregate flags cpu_busy, counts the failed query, prompt has facts, data and change candidates', async () => {
  const { nodes, routes } = await pipeline([{ text: '' }, { error: { message: 'Bad request' } }, { error: { message: 'Request timed out.' } }]);
  const pl = nodes.Aggregate[0].json.payload;
  assert.equal(pl.counts.naQueries, 1);
  assert.ok(pl.counts.crit >= 1);
  assert.match(nodes.Prompt[0].json.system, /pool-a/);
  assert.match(nodes.Prompt[0].json.system, /SIGNIFICANT CHANGES/);
  const user = JSON.parse(nodes.Prompt[0].json.user);
  assert.ok(user.categories.CPU.some((r) => r.qid === 'cpu_busy'));
  assert.ok(Array.isArray(user.changeCandidates));
  assert.deepEqual(routes, [2, 1, 1], "empty -> retry; the retry and Claude error -> next model");
});

test('trends: DeepSeek empty twice (first try and retry) falls through to the next model, whose answer is used', async () => {
  const { nodes, alerts, msg, routes } = await pipeline([{ text: '' }, { text: '' }, { text: '```json\n' + JSON.stringify(ANSWER) + '\n```' }]);
  assert.deepEqual(routes, [2, 1, 0]);
  const p = nodes.Analysis[0].json.p;
  assert.equal(p.headline, 'CPU hot on worker-vm');
  assert.equal(p.model, inv.global.models.providers.claude.model);
  assert.match(p.error, /deepseek: empty answer, retry: empty answer/);
  assert.deepEqual(alerts[0].json.alerts.map((a) => [a.fingerprint, a.status]), [['worker-vm|trend|cpu-busy', 'firing'], ['web|trend|old', 'resolved']]);
  const m = msg[0].json.messages[0].payload;
  assert.equal(m.chat_id, '77');
  assert.match(m.text, /^🔴 <b>Homelab health<\/b>/); // flags say crit (99%), worse than the analyst
  assert.match(m.text, /<b>Active findings<\/b>\n<pre>🔴 \S+ CPU busy +99\.0%/);
  assert.doesNotMatch(m.text, /<b>Trends/, 'the CPU move is already a finding');
});

test('trends: the first valid answer wins and later stages do not matter', async () => {
  const { nodes, routes } = await pipeline([{ text: JSON.stringify(ANSWER) }]);
  assert.deepEqual(routes, [0]);
  assert.equal(nodes.Analysis[0].json.p.model, inv.global.models.providers.deepseek.model);
  assert.equal(nodes.Analysis[0].json.p.error, null);
});

test('trends: no model -> threshold-only report with category lines, and no incidents from it', async () => {
  const { nodes, alerts, msg } = await pipeline([{ text: 'not json' }, { error: { message: 'Bad request' } }, { error: { message: 'local down' } }]);
  const p = nodes.Analysis[0].json.p;
  assert.equal(p.model, 'none (thresholds only)');
  assert.match(p.error, /deepseek: no JSON in the answer; claude: Bad request; local: local down/);
  assert.deepEqual(alerts, []);
  const text = msg[0].json.messages[0].payload.text;
  assert.match(text, /<b>Active findings<\/b>\n<pre>🔴 /);
  assert.match(text, /Thresholds only: no model answered/);
});

test('trends: the page holds rows, 7-day series and needs; the message links to it', async () => {
  const answer = Object.assign({}, ANSWER, { rows: [{ host: 'worker-vm', component: 'CPU busy', finding: '50 → 99% (×2/3d), ≥ 95 crit', severity: 'warn' }, { host: 'pve-lab', component: 'CPU', finding: '10%', severity: 'ok' }],
    needs: [{ need: 'GPU busy', why: 'no data', how: 'amdgpu exporter', gain: 'GPU load' }] });
  const { page, msg } = await pipeline([{ text: JSON.stringify(answer) }]);
  assert.equal(page.run_id, 7);
  assert.deepEqual(page.page.rows.map((x) => x.severity), ['warn', 'ok']);
  assert.equal(page.page.needs[0].need, 'GPU busy');
  assert.equal(page.page.cats.length, 8);
  assert.equal(page.page.trends[0].metric, 'CPU busy');
  assert.equal(page.page.trends[0].series.length, 7);
  assert.match(msg[0].json.messages[0].payload.reply_markup.inline_keyboard[0][0].url, /\/webhook\/hla-report\?k=efef/);
});

test('trends: the incidents query carries source, so findings of this report are not listed as Open again', () => {
  const q = node(wf, 'Open incidents').parameters.query;
  assert.match(q, /\bsource\b/);
  assert.match(q, /LIMIT 10\b/);
});

test('trends: an empty DeepSeek answer is retried once; the retry answer wins', async () => {
  const { nodes, routes } = await pipeline([{ text: '' }, { text: JSON.stringify(ANSWER) }]);
  assert.deepEqual(routes, [2, 0]);
  assert.equal(nodes.Analysis[0].json.p.model, inv.global.models.providers.deepseek.model);
  assert.equal(nodes.Analysis[0].json.p.error, null);
});

test('trends: broken DeepSeek JSON is not retried (only an empty answer is)', async () => {
  const { routes } = await pipeline([{ text: 'not json' }, { text: JSON.stringify(ANSWER) }]);
  assert.deepEqual(routes, [1, 0]);
});

test('trends: the local model gets the compact payload and a shorter fact block', async () => {
  const { nodes } = await pipeline([{ text: JSON.stringify(ANSWER) }]);
  const p = nodes.Prompt[0].json;
  const local = node(wf, 'Analyst (local)').parameters;
  assert.match(local.text, /json\.user_local/);
  assert.match(local.messages.messageValues[0].message, /json\.system_local/);
  assert.ok(p.user_local.length < p.user.length / 2, `${p.user_local.length} vs ${p.user.length}`);
  assert.ok(p.system_local.length <= p.system.length, "facts capped at 3000 chars (the example inventory fits already)");
  assert.ok(JSON.parse(p.user_local).okRows);
});

test('trends: every analyst chain, the retry included, has its model connected (n8n refuses to activate otherwise)', () => {
  const chains = wf.nodes.filter((x) => x.type === '@n8n/n8n-nodes-langchain.chainLlm').map((x) => x.name);
  assert.ok(chains.includes('Analyst (DeepSeek retry)'));
  for (const c of chains) {
    const m = (wf.connections[`${c} model`] || {}).ai_languageModel;
    assert.deepEqual(m && m[0].map((x) => x.node), [c], c);
  }
});
