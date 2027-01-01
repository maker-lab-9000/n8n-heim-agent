import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadInventory } from '../scripts/load.mjs';
import { renderWorkflow, loadSource } from '../scripts/build.mjs';
import { runCode, node } from './n8nsim.mjs';
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
const wf = renderWorkflow(await loadSource(path.join(root, 'workflows/20-investigate.mjs'), inv), inv, '20').workflow;
const code = (n) => node(wf, n).parameters.jsCode;
const Config = [{ json: { inventory: inv } }];
const incident = { id: 4, code: 'INC-0004', title: 'wiki gone', category: 'availability', severity: 'critical', status: 'investigating',
  hosts: ['worker-vm'], services: ['wiki'], opened_at: '2026-12-07T09:00:00Z',
  alerts: [{ fingerprint: 'worker-vm|container_gone|wiki-web-1', severity: 'critical', summary: 'wiki gone', starts_at: '2026-12-07T09:00:00Z' }] };
const startOk = [{ json: { r: { status: 'running', investigation_id: 9, incident, history: [{ code: 'INC-0001', title: 'wiki db', opened_at: '2026-11-01T00:00:00Z', status: 'resolved', actual_root_cause: 'disk full', resolution: 'pruned' }] } } }];

async function upToPrompt(trigger, start = startOk, today = 1, cfg = Config, model) {
  const nodes = { 'When called': [{ json: trigger }], Config: cfg };
  nodes.Prepare = await runCode(code('Prepare'), { nodes });
  nodes.Start = start;
  nodes.Today = [{ json: { today } }];
  const notice = await runCode(code('Notice'), { nodes, input: nodes.Today });
  nodes.Model = [{ json: { model_requested: model === undefined ? (nodes.Prepare[0].json.model || null) : model } }];
  const calls = await runCode(code('Context'), { nodes, input: nodes.Model });
  nodes.Baseline = calls.map((c, i) => ({ json: { ok: true, evidence_id: `E${i + 1}`, result: `[E${i + 1}] {"tool":"${c.json.tool}"}` } }));
  const prompt = calls.length ? await runCode(code('Prompt'), { nodes, input: nodes.Baseline }) : [];
  nodes.Prompt = prompt;
  return { nodes, notice, calls, prompt };
}

test('prepare: incident code, inventory id, unknown target', async () => {
  let { nodes } = await upToPrompt({ target: 'inc-0004', trigger: 'telegram' });
  assert.equal(nodes.Prepare[0].json.p.incident_code, 'INC-0004');
  ({ nodes } = await upToPrompt({ target: 'wiki' }));
  assert.deepEqual([nodes.Prepare[0].json.p.hosts, nodes.Prepare[0].json.p.services], [['worker-vm'], ['wiki']]);
  const r = await upToPrompt({ target: '' }, [{ json: { r: { status: 'error' } } }]);
  assert.match(r.notice[0].json.messages[0].payload.text, /Nothing to investigate/);
  assert.equal(r.calls.length, 0);
});

test('prepare: a description from Telegram opens an ad-hoc incident on what it names', async () => {
  const { nodes } = await upToPrompt({ target: '', symptoms: 'uploads to wiki are slow since 2h', trigger: 'telegram' });
  const prep = nodes.Prepare[0].json;
  assert.equal(prep.error, null);
  assert.equal(prep.p.title, 'Reported: uploads to wiki are slow since 2h');
  assert.deepEqual([prep.p.hosts, prep.p.services, prep.p.category], [['worker-vm'], ['wiki'], 'other']);
  assert.equal(prep.p.symptoms, 'uploads to wiki are slow since 2h');
  assert.equal(prep.range, '2h');
  assert.deepEqual(prep.prompt.entities, ['wiki']);
});

test('prepare: a word that is no incident and no inventory id is a description, not an error', async () => {
  const { nodes } = await upToPrompt({ target: 'uploads', range: '6h', trigger: 'telegram' });
  const prep = nodes.Prepare[0].json;
  assert.equal(prep.error, null);
  assert.equal(prep.p.title, 'Reported: uploads');
  assert.deepEqual(prep.p.hosts, [inv.global.environment.hypervisor]);
  assert.equal(prep.range, '6h');
  const long = (await upToPrompt({ target: '', symptoms: 'x'.repeat(80), trigger: 'telegram' })).nodes.Prepare[0].json.p.title;
  assert.equal(long, `Reported: ${'x'.repeat(60)}…`);
});

test('notice: a description names what matched and the range, HTML escaped', async () => {
  const inc = { id: 51, code: 'INC-0051', title: 'Reported: <b>wiki</b> slow since 2h' };
  const { notice } = await upToPrompt({ target: '', symptoms: '<b>wiki</b> slow since 2h', trigger: 'telegram' },
    [{ json: { r: { status: 'running', investigation_id: 9, incident: inc, history: [] } } }]);
  const text = notice[0].json.messages[0].payload.text;
  assert.match(text, /Investigating <b>INC-0051<\/b> Reported: &lt;b&gt;wiki&lt;\/b&gt; slow since 2h…/);
  assert.match(text, /wiki · worker-vm · 2h/);
  const none = (await upToPrompt({ target: '', symptoms: 'everything is sluggish', trigger: 'telegram' },
    [{ json: { r: { status: 'running', investigation_id: 9, incident: inc, history: [] } } }])).notice[0].json.messages[0].payload.text;
  assert.match(none, new RegExp(`no inventory match: starting at ${inv.global.environment.hypervisor}`));
});

test('poller: a description reaches HLA 20 as symptoms with an empty target', async () => {
  const poll = renderWorkflow(await loadSource(path.join(root, 'workflows/05-telegram-updates.mjs'), inv), inv, '05').workflow;
  const v = node(poll, 'Investigate').parameters.workflowInputs.value;
  assert.match(v.symptoms, /\$json\.prompt/);
  assert.match(v.target, /\$json\.ref/);
  assert.equal(v.model, '={{ $json.model || "" }}', 'the @model of /investigate');
});

test('running: notice for manual triggers, baseline calls, prompt with history and evidence', async () => {
  const { notice, calls, prompt } = await upToPrompt({ incident_id: 4, trigger: 'telegram' });
  assert.match(notice[0].json.messages[0].payload.text, /Investigating <b>INC-0004<\/b>/);
  assert.ok(calls.length >= 3 && calls.every((c) => c.json.investigation_id === 9));
  const p = prompt[0].json;
  assert.doesNotMatch(p.system, /\{\{\w+\}\}/);
  assert.match(p.system, /INC-0004/);
  assert.match(p.system, /\[E1\]/);
  assert.match(p.system, /disk full.*pruned/);
  assert.deepEqual(p.baseline_ids.slice(0, 2), ['E1', 'E2']);
  const auto = await upToPrompt({ incident_id: 4, trigger: 'automatic' });
  assert.equal(auto.notice.length, 0);
});

test('queued and duplicate stop before the baseline', async () => {
  for (const status of ['queued', 'duplicate']) {
    const r = await upToPrompt({ incident_id: 4 }, [{ json: { r: { status, incident } } }]);
    assert.equal(r.calls.length, 0);
    assert.match(r.notice[0].json.messages[0].payload.text, /INC-0004/);
  }
});

test('finish: agent report is validated against evidence', async () => {
  const { nodes } = await upToPrompt({ incident_id: 4 });
  nodes.Investigator = [{ json: { output: '## Summary\nWiki died [E1] [E7].\n## Root cause\nOOM\nConfidence: medium\n', intermediateSteps: [{ observation: '[E7] {"x":1}' }] } }];
  const f = (await runCode(code('Finish'), { nodes, input: nodes.Investigator }))[0].json;
  assert.deepEqual([f.p.status, f.p.confidence, f.p.validation.ok, f.p.investigation_id], ['done', 'medium', true, 9]);
  assert.equal(f.p.page.v, 1, 'a model report gets a page');
  nodes.Finish = [{ json: f }];
  const ms = (await runCode(code('Report'), { nodes, input: [{ json: { r: { page_key: 'ab'.repeat(16) } } }] }))[0].json.messages;
  assert.match(ms[0].payload.text, /INC-0004/);
});

test('report in the dashboard format: compact Telegram message with the page link; the page keeps every section', async () => {
  const { nodes } = await upToPrompt({ incident_id: 4 });
  const out = ['## Summary', 'pool-a +6pt/3d ← batch writes ×2 · confidence medium',
    '## Findings', 'host | component | finding | severity | evidence',
    'pve-lab | pool-a | 61.0% (+6.0pt/3d) ↘ +0.3pt/d | warn | E1', 'pve-lab | Pool A | util 0.8% (max 6%) | ok | E7',
    '## Root cause', 'Type: hypothesis · Confidence: medium', 'pool growth ← batch staging ← import writes ×2',
    '+ batch writes increased [E7]', '? noisy job unknown: no job labels [E1]', 'x LVM snapshots [E7]',
    '## Timeline', '- 21:01Z imports 3 → 6/min [E1]',
    '## Actions', '- gather | P1 | Find the noisy job | risk: none', '  1. Create a read-only job filter', '  2. Re-run /investigate INC-0004', '  Check: Top job accounts for most writes',
    '- fix | P2 | Limit parallel imports | risk: low, longer queue', '  1. Test a lower job limit',
    '## Needs', 'Job labels | No per-job counts | Add job labels to metrics | MED → HIGH'].join('\n');
  nodes.Investigator = [{ json: { output: out, intermediateSteps: [{ observation: '[E7] {"x":1}' }] } }];
  const f = (await runCode(code('Finish'), { nodes, input: nodes.Investigator }))[0].json;
  const pg = f.p.page;
  assert.deepEqual(pg.rows.map((r) => [r.host, r.component, r.severity, r.evidence]), [['pve-lab', 'pool-a', 'warn', 'E1'], ['pve-lab', 'Pool A', 'ok', 'E7']]);
  assert.deepEqual([pg.rc.kind, pg.rc.statement, pg.rc.items.map((i) => i.state)], ['hypothesis', 'pool growth ← batch staging ← import writes ×2', ['yes', 'no', 'x']]);
  assert.deepEqual(pg.actions.map((a) => [a.kind, a.priority, a.title, a.steps.length, a.verify]), [['gather', 'P1', 'Find the noisy job', 2, 'Top job accounts for most writes'], ['fix', 'P2', 'Limit parallel imports', 1, '']]);
  assert.deepEqual(pg.timeline, [{ at: '21:01Z', text: 'imports 3 → 6/min', evidence: 'E1' }]);
  assert.deepEqual(pg.needs[0], { need: 'Job labels', why: 'No per-job counts', how: 'Add job labels to metrics', gain: 'MED → HIGH' });
  assert.deepEqual(f.p.actions, ['[gather P1] Find the noisy job', '[fix P2] Limit parallel imports']);
  assert.deepEqual(f.p.tooling_feedback, [{ tool: 'Job labels', suggestion: 'Add job labels to metrics → MED → HIGH' }]);
  nodes.Finish = [{ json: f }];
  const key = 'cd'.repeat(16);
  const [m] = (await runCode(code('Report'), { nodes, input: [{ json: { r: { page_key: key } } }] }))[0].json.messages;
  const x = m.payload.text;
  assert.match(x, /<b>pool-a \+6pt\/3d ← batch writes ×2<\/b>\n\n📊 <a href="https:\/\/[^"]+\/webhook\/hla-report\?k=cdcd/);
  assert.match(x, /🟠 <b>pve-lab · pool-a<\/b>\n61\.0% \(\+6\.0pt\/3d\) ↘ \+0\.3pt\/d\n/);
  assert.doesNotMatch(x, /Pool A/, 'OK rows only on the page');
  assert.match(x, /<b>🧭 Root cause · hypothesis<\/b>\n\n<b>pool growth ← batch staging ← import writes ×2<\/b>\n\n<b>✅ Evidence<\/b>\n\n• batch writes increased <i>E7<\/i>\n\n<b>❓ Still open<\/b>\n\n• noisy/);
  assert.match(x, /<b>🛠 Next actions<\/b>\n\n1\. <b>Find the noisy job<\/b>\n<i>P1 · gather · risk: none<\/i>\n\n2\. <b>Limit parallel imports<\/b>\n<i>P2 · fix · risk: low, longer queue<\/i>\n\n<b>💬 Agent feedback<\/b>\n\n1 suggestion for/);
  assert.doesNotMatch(x, /Create a read-only/, 'steps live on the page');
});

test('agent stops without a report (step limit): the Writer drafts it from every piece of evidence', async () => {
  const { nodes } = await upToPrompt({ incident_id: 4 });
  nodes.Investigator = [{ json: { error: 'Max iterations (18) reached. The agent could not complete the task within the allowed number of iterations.' } }];
  const route = await runCode(code('Check answer'), { nodes, input: nodes.Investigator });
  assert.equal(route[0].json.__route, 1);
  assert.equal((await runCode(code('Check answer'), { nodes, input: [{ json: { output: 'report' } }] }))[0].json.__route, 0);
  nodes['Load evidence'] = [1, 2, 3, 4, 12].map((seq) => ({ json: { seq, phase: seq < 4 ? 'baseline' : 'agent', tool: 'loki', function: 'logs_around', target: 'iot-hub', ok: true, result: `[E${seq}] lines ${seq}` } }));
  const wp = (await runCode(code('Writer prompt'), { nodes, input: nodes['Load evidence'] }))[0].json;
  assert.equal(wp.system, nodes.Prompt[0].json.system);
  assert.match(wp.user, /Max iterations[\s\S]*Tools are closed[\s\S]*\[E12\] loki\.logs_around iot-hub: lines 12/);
  assert.doesNotMatch(wp.user, /\[E12\] loki\.logs_around iot-hub: \[E12\]/);
  nodes.Writer = [{ json: { text: '## Summary\nNothing in the logs explains it [E12].\n## Root cause\nUnknown\nConfidence: low\n' } }];
  const f = (await runCode(code('Finish'), { nodes, input: nodes.Writer }))[0].json;
  assert.equal(f.p.validation.ok, true, JSON.stringify(f.p.validation)); // E12 exists only in the loaded evidence
  assert.match(f.p.model, /written without tools: Max iterations/);
  assert.equal(f.p.confidence, 'low');
});

test('agent and Writer both fail: deterministic report from all evidence, the errors named', async () => {
  const { nodes } = await upToPrompt({ incident_id: 4 });
  nodes.Investigator = [{ json: { error: { message: 'credit balance too low' } } }];
  nodes['Load evidence'] = [{ json: { seq: 1, tool: 'prometheus', function: 'scrape_health', target: 'wiki', ok: true, result: '[E1] up' } }, { json: { seq: 5, tool: 'loki', function: 'recent_errors', target: 'wiki', ok: true, result: '[E5] oom' } }];
  nodes.Writer = [{ json: { error: { message: 'usage limits' } } }];
  const f = (await runCode(code('Finish'), { nodes, input: nodes.Writer }))[0].json;
  assert.deepEqual([f.p.status, f.p.model], ['incomplete', 'none (evidence only)']);
  assert.match(f.p.report_md, /credit balance too low; usage limits/);
  assert.match(f.p.report_md, /\[E5\]/);
  // without the evidence query (agent answered nothing, nothing loaded): the baseline
  delete nodes['Load evidence']; delete nodes.Writer;
  const g = (await runCode(code('Finish'), { nodes, input: nodes.Investigator }))[0].json;
  assert.match(g.p.report_md, /\[E1\]/);
});

test('agent wiring: fallback model on index 1, every tool on ai_tool, tool docs from the inventory', () => {
  const ag = node(wf, 'Investigator');
  assert.equal(ag.parameters.needsFallback, true);
  assert.equal(ag.parameters.options.maxIterations, inv.global.budgets.max_tool_calls + 6);
  assert.deepEqual(wf.connections.Investigator.main[0].map((c) => c.node), ['Check answer']);
  assert.deepEqual(wf.connections['Answered?'].main.map((o) => o.map((c) => c.node)), [['Finish'], ['Load evidence']]);
  assert.deepEqual(wf.connections.Writer.main[0].map((c) => c.node), ['Finish']);
  for (const t of ['prometheus', 'loki', 'proxmox', 'home_assistant', 'kuma']) {
    assert.equal(wf.connections[t].ai_tool[0][0].node, 'Investigator');
    assert.match(node(wf, t).parameters.description, /Functions/);
  }
});

test('dig deeper: the previous report goes into the user message', async () => {
  const start = [{ json: { r: Object.assign({}, startOk[0].json.r, { previous: { confidence: 'low', model: 'vendor/model-x', report_md: '## Root cause\nDNS flake' } }) } }];
  const { prompt, nodes } = await upToPrompt({ incident_id: 4, trigger: 'deeper' }, start);
  assert.match(prompt[0].json.user, /vendor\/model-x/);
  // the agent gave no report: the Writer gets the previous one too
  nodes.Investigator = [{ json: { error: 'Max iterations' } }];
  const w = (await runCode(code('Writer prompt'), { nodes, input: [{ json: { seq: 1, tool: 'loki', function: 'logql', ok: true, result: '[E1] x' } }] }))[0].json.user;
  assert.match(w, /<previous_report>[\s\S]*DNS flake[\s\S]*confirm or refute[\s\S]*<evidence>/);
  assert.match(prompt[0].json.user, /dig deeper[\s\S]*confidence low[\s\S]*DNS flake[\s\S]*confirm or refute/);
  const plain = await upToPrompt({ incident_id: 4, trigger: 'telegram' });
  assert.doesNotMatch(plain.prompt[0].json.user, /previous_report/);
});

test('HLA 20: the incident card shows Investigating at start and Diagnosed when the report is saved', async () => {
  const w = wf;
  const code = (n) => node(w, n).parameters.jsCode;
  const card = (o) => Object.assign({ id: 20, code: 'INC-0020', title: 'Disk filling', severity: 'warning', status: 'investigating', hosts: ['web'], services: [],
    opened_at: new Date().toISOString(), telegram_message_id: 61, alerts: [], investigation: { status: 'running' } }, o);
  const nodesStart = { Config: [{ json: { inventory: inv } }] };
  const s = await runCode(code('Card edit (start)'), { nodes: nodesStart, input: [{ json: { card: card({}) } }] });
  assert.equal(s[0].json.messages[0].method, 'editMessageText');
  assert.match(s[0].json.messages[0].payload.text, /<i>Investigating ·/);
  const d = await runCode(code('Card edit (done)'), { nodes: nodesStart, input: [{ json: { card: card({ status: 'diagnosed', investigation: { status: 'done', summary: 'Log rotation broke.', confidence: 'high' } }) } }] });
  assert.match(d[0].json.messages[0].payload.text, /Log rotation broke\.\n<i>Diagnosed · high confidence/);
  assert.deepEqual(await runCode(code('Card edit (start)'), { nodes: nodesStart, input: [{ json: { card: null } }] }), []);
  assert.deepEqual(w.connections.Start.main[0].map((c) => c.node).includes('Card (start)'), true);
  assert.deepEqual(w.connections.Save.main[0].map((c) => c.node).includes('Card (done)'), true);
});

test('daily count: one warning when the investigation past the limit starts, for any trigger', async () => {
  const limit = inv.global.budgets.investigations_warn_per_day;
  assert.equal(limit, 10);
  const texts = (out) => out.flatMap((o) => o.json.messages.map((m) => m.payload.text));
  const tg = await upToPrompt({ incident_id: 4, trigger: 'telegram' }, startOk, 11);
  assert.equal(texts(tg.notice).length, 2);
  assert.match(texts(tg.notice)[1], /⚠️ 11 investigations today \(warning at 10\)/);
  const auto = await upToPrompt({ incident_id: 4, trigger: 'automatic' }, startOk, 11);
  assert.deepEqual(texts(auto.notice).map((t) => t.slice(0, 2)), ['⚠️']);
  assert.equal(texts((await upToPrompt({ incident_id: 4, trigger: 'automatic' }, startOk, 12)).notice).length, 0, 'only the first past the limit');
  assert.equal(texts((await upToPrompt({ incident_id: 4, trigger: 'automatic' }, startOk, 10)).notice).length, 0);
  const dup = [{ json: { r: { status: 'duplicate', investigation_id: 9, incident } } }];
  assert.ok(!texts((await upToPrompt({ incident_id: 4, trigger: 'telegram' }, dup, 11)).notice).some((t) => t.includes('⚠️')), 'no new investigation, no warning');
  const resumed = await upToPrompt({ investigation_id: 9, trigger: 'queued' }, startOk, 11);
  assert.ok(!texts(resumed.notice).some((t) => t.includes('⚠️')), 'a queued one resuming was counted when it was created');
});

test('daily count: HLA 20 counts today in the environment timezone between Start and Notice', () => {
  const q = node(wf, 'Today');
  assert.match(q.parameters.query, /FROM investigations WHERE created_at >= \(date_trunc\('day', now\(\) AT TIME ZONE \$1\) AT TIME ZONE \$1\)/);
  assert.match(q.parameters.options.queryReplacement, /environment\.timezone/);
  assert.deepEqual(wf.connections.Start.main[0].map((c) => c.node).sort(), ['Card (start)', 'Model', 'Today']);
  assert.deepEqual(wf.connections.Today.main[0].map((c) => c.node), ['Notice']);
});

// the same workflow built from other models.investigator settings
const MISTRAL = { model: 'mistralai/mistral-5-flash', via: 'openrouter', cloud: true, max_tokens: 32000, price_in: 0.084, price_out: 0.24 };
const LOCAL = { model: 'qwen3-8b', cloud: false, max_tokens: 4096, timeout_s: 1800 };
async function buildWith(investigator) {
  const i2 = structuredClone(inv);
  i2.global.models.investigator = investigator;
  Object.assign(i2.global.models.providers, { mistral: MISTRAL, local: LOCAL });
  return renderWorkflow(await loadSource(path.join(root, 'workflows/20-investigate.mjs'), i2), i2, '20').workflow;
}
const lm = (w, from) => w.connections[from].ai_languageModel[0][0];

test('model router: one input per choice, picked by the requested model; Claude the agent fallback; Claude then local write', async () => {
  const w = await buildWith({ choices: ['deepseek', 'mistral'], fallback: ['claude', 'local'] });
  const sel = node(w, 'Model router');
  assert.equal(sel.type, '@n8n/n8n-nodes-langchain.modelSelector');
  assert.equal(sel.parameters.numberInputs, 2);
  assert.deepEqual(lm(w, 'DeepSeek'), { node: 'Model router', type: 'ai_languageModel', index: 0 });
  assert.deepEqual(lm(w, 'Mistral'), { node: 'Model router', type: 'ai_languageModel', index: 1 });
  assert.deepEqual(lm(w, 'Model router'), { node: 'Investigator', type: 'ai_languageModel', index: 0 });
  assert.deepEqual(lm(w, 'Claude'), { node: 'Investigator', type: 'ai_languageModel', index: 1 });
  assert.equal(node(w, 'Investigator').parameters.needsFallback, true);
  const m = node(w, 'Mistral');
  assert.equal(m.type, '@n8n/n8n-nodes-langchain.lmChatOpenRouter');
  assert.equal(m.parameters.model, 'mistralai/mistral-5-flash');
  assert.deepEqual(m.credentials, { openRouterApi: { name: node(w, 'DeepSeek').credentials.openRouterApi.name } }, 'the one OpenRouter credential');
  // the rules: rule i picks input i+1 when the requested model (default when none or unknown) is choice i
  const rules = sel.parameters.rules.rule;
  assert.deepEqual(rules.map((r) => r.modelIndex), [1, 2]);
  assert.deepEqual(rules.map((r) => r.conditions.conditions[0].rightValue), ['deepseek', 'mistral']);
  const left = rules[0].conditions.conditions[0].leftValue;
  assert.ok(rules.every((r) => r.conditions.conditions[0].leftValue === left && r.conditions.conditions[0].operator.operation === 'equals'));
  const evalLeft = (requested) => new Function('$', `return ${left.slice(3, -2)}`)(() => ({ first: () => ({ json: { model_requested: requested } }) }));
  assert.deepEqual([evalLeft('mistral'), evalLeft(null), evalLeft(''), evalLeft('gone')], ['mistral', 'deepseek', 'deepseek', 'deepseek']);
  // the Writer: Claude, then the local model (OpenAI-compatible, its own credential and timeout)
  assert.deepEqual(lm(w, 'Claude (writer)'), { node: 'Writer', type: 'ai_languageModel', index: 0 });
  assert.deepEqual(lm(w, 'Local (writer)'), { node: 'Writer', type: 'ai_languageModel', index: 1 });
  assert.equal(node(w, 'Writer').parameters.needsFallback, true);
  const loc = node(w, 'Local (writer)');
  assert.equal(loc.type, '@n8n/n8n-nodes-langchain.lmChatOpenAi');
  assert.deepEqual([loc.parameters.model.value, loc.parameters.options.timeout, loc.credentials.openAiApi.name], ['qwen3-8b', 300000, inv.global.credentials.local_llm],
    'capped at 5 min: HLA 20 stops at max_minutes + 5, so a slow local answer would lose the evidence report');
});

test('model router: a single choice needs no selector; the old chain form wires as before', async () => {
  const w = await buildWith({ chain: ['deepseek', 'claude'] });
  assert.equal(w.nodes.some((x) => x.name === 'Model router'), false);
  assert.deepEqual(lm(w, 'DeepSeek'), { node: 'Investigator', type: 'ai_languageModel', index: 0 });
  assert.deepEqual(lm(w, 'Claude'), { node: 'Investigator', type: 'ai_languageModel', index: 1 });
  assert.deepEqual(lm(w, 'Claude (writer)'), { node: 'Writer', type: 'ai_languageModel', index: 0 });
  assert.equal(node(w, 'Writer').parameters.needsFallback, undefined);
  const one = await buildWith({ choices: ['mistral'] });
  assert.deepEqual(lm(one, 'Mistral'), { node: 'Investigator', type: 'ai_languageModel', index: 0 });
  assert.equal(node(one, 'Investigator').parameters.needsFallback, undefined);
  assert.deepEqual(lm(one, 'Mistral (writer)'), { node: 'Writer', type: 'ai_languageModel', index: 0 });
});

test('model router: a provider the build cannot place is an error naming it', async () => {
  const i2 = structuredClone(inv);
  i2.global.models.investigator = { choices: ['gpt'] };
  i2.global.models.providers.gpt = { model: 'openai/gpt-x', cloud: true };
  await assert.rejects(async () => renderWorkflow(await loadSource(path.join(root, 'workflows/20-investigate.mjs'), i2), i2, '20'), /gpt.*via: openrouter/);
});

// Config with models.investigator as choices (the private lab's settings)
const ROUTED = structuredClone(inv);
ROUTED.global.models.investigator = { choices: ['deepseek', 'mistral'], fallback: ['claude', 'local'] };
Object.assign(ROUTED.global.models.providers, { mistral: MISTRAL, local: LOCAL });
const RoutedConfig = [{ json: { inventory: ROUTED } }];

test('requested model: validated against the choices; an unknown one starts nothing and lists them', async () => {
  let r = await upToPrompt({ target: 'inc-0004', model: 'gpt' }, startOk, 1, RoutedConfig);
  assert.equal(r.nodes.Prepare[0].json.error, 'Unknown model @gpt. Choose @deepseek (default) or @mistral; /models lists them.');
  assert.match(r.notice[0].json.messages[0].payload.text, /Unknown model @gpt/);
  assert.equal(r.calls.length, 0);
  r = await upToPrompt({ target: 'inc-0004', model: 'MISTRAL' }, startOk, 1, RoutedConfig);
  assert.equal(r.nodes.Prepare[0].json.model, 'mistral');
  r = await upToPrompt({ target: 'inc-0004', model: '' }, startOk, 1, RoutedConfig);
  assert.deepEqual([r.nodes.Prepare[0].json.model, r.nodes.Prepare[0].json.error], ['', null]);
});

test('requested model: the start notice names it; the default when none was asked for; none for a resumed queued run', async () => {
  let r = await upToPrompt({ target: 'inc-0004', model: 'mistral' }, startOk, 1, RoutedConfig);
  assert.match(r.notice[0].json.messages[0].payload.text, /^🔎 Investigating <b>INC-0004<\/b> .*… · mistral-5-flash/);
  r = await upToPrompt({ target: 'inc-0004' }, startOk, 1, RoutedConfig);
  assert.match(r.notice[0].json.messages[0].payload.text, /… · deepseek-v4-flash-0731/);
  r = await upToPrompt({ investigation_id: 7, trigger: 'queued' }, startOk, 1, RoutedConfig);
  assert.doesNotMatch(r.notice[0].json.messages[0].payload.text, / · deepseek|mistral/);
});

test('requested model: the Model node stores it only for a running or queued start; Context reads the start result', () => {
  const m = node(wf, 'Model');
  assert.match(m.parameters.query, /UPDATE investigations SET model_requested = COALESCE\(model_requested, NULLIF\(\$2, ''\)\) WHERE id = \$1 RETURNING model_requested/);
  assert.equal(m.alwaysOutputData, true);
  assert.match(m.parameters.options.queryReplacement, /\['running', 'queued'\]\.includes\(\$\('Start'\)\.first\(\)\.json\.r\.status\) \? \$\('Start'\)\.first\(\)\.json\.r\.investigation_id : 0, \$\('Prepare'\)\.first\(\)\.json\.model/);
  assert.deepEqual(wf.connections.Start.main[0].map((c) => c.node).includes('Model'), true);
  assert.deepEqual(wf.connections.Model.main[0].map((c) => c.node), ['Context']);
  assert.equal(wf.connections.Start.main[0].some((c) => c.node === 'Context'), false);
});

test('requested model: Finish records only the models that ran', async () => {
  const { nodes } = await upToPrompt({ incident_id: 4, model: 'mistral' }, startOk, 1, RoutedConfig);
  nodes.Investigator = [{ json: { output: '## Summary\nDisk full [E1].\n## Root cause\nLogs\nConfidence: high\n' } }];
  let f = (await runCode(code('Finish'), { nodes, input: nodes.Investigator }))[0].json;
  assert.equal(f.p.model, 'mistralai/mistral-5-flash');
  nodes.Claude = [{ json: {} }]; // the fallback took over
  f = (await runCode(code('Finish'), { nodes, input: nodes.Investigator }))[0].json;
  assert.equal(f.p.model, 'mistralai/mistral-5-flash → claude-sonnet-5-5');
  delete nodes.Claude;
  nodes.Model = [{ json: { model_requested: null } }];
  f = (await runCode(code('Finish'), { nodes, input: nodes.Investigator }))[0].json;
  assert.equal(f.p.model, 'deepseek/deepseek-v4-flash-0731');
  nodes.Investigator = [{ json: { error: 'Max iterations (18) reached.' } }];
  nodes['Load evidence'] = [{ json: { seq: 1, phase: 'baseline', tool: 'loki', function: 'logs_around', target: 'x', ok: true, result: '[E1] x' } }];
  nodes.Writer = [{ json: { text: '## Summary\nNothing [E1].\n## Root cause\nUnknown\nConfidence: low\n' } }];
  nodes['Claude (writer)'] = [{ json: {} }];
  f = (await runCode(code('Finish'), { nodes, input: nodes.Writer }))[0].json;
  assert.equal(f.p.model, 'claude-sonnet-5-5 (written without tools: Max iterations (18) reached.)');
  nodes['Local (writer)'] = [{ json: {} }];
  f = (await runCode(code('Finish'), { nodes, input: nodes.Writer }))[0].json;
  assert.equal(f.p.model, 'claude-sonnet-5-5 → qwen3-8b (written without tools: Max iterations (18) reached.)');
});

test('tools take their extra arguments as named strings, never as a JSON object', () => {
  const val = (t) => node(wf, t).parameters.workflowInputs.value;
  const ALL = /\$fromAI\('(\w+)'/g;
  const names = (t) => Array.from(JSON.stringify(val(t)).matchAll(ALL)).map((m) => m[1]);
  for (const t of ['prometheus', 'loki', 'proxmox', 'home_assistant', 'kuma']) {
    assert.equal(names(t).includes('args'), false, t);
    assert.doesNotMatch(node(wf, t).parameters.description, /args\./, t);
  }
  assert.deepEqual(names('home_assistant').filter((x) => !names('loki').includes(x)), ['entity_id', 'domain', 'state']);
  assert.deepEqual(names('proxmox').filter((x) => !names('loki').includes(x)), ['device', 'upid']);
  // the expression HLA 30 receives: '' when nothing is given (as the baseline sends), else JSON
  const run = (t, given) => new Function('$fromAI', `return ${val(t).args.slice(3, -2)}`)((k, d, ty, dflt) => given[k] ?? dflt);
  assert.equal(run('home_assistant', {}), '');
  assert.equal(run('home_assistant', { domain: 'light', state: 'unavailable' }), '{"domain":"light","state":"unavailable"}');
  assert.equal(run('proxmox', { device: 'sda' }), '{"device":"sda"}');
  assert.equal(val('loki').args, '');
  // n8n ends an expression at the first }}
  assert.equal(val('home_assistant').args.slice(0, -2).includes('}}'), false);
});

test('every investigation collects failed logins and is told to report them', async () => {
  for (const [name, rb] of Object.entries(inv.runbooks)) assert.ok(rb.baseline.some((b) => b.function === 'failed_logins'), name);
  const { calls, prompt } = await upToPrompt({ target: 'inc-0004' });
  assert.ok(calls.some((c) => c.json.function === 'failed_logins'));
  const text = JSON.stringify(prompt[0].json);
  assert.match(text, /\[FAILED LOGINS\]/);
  assert.match(text, /never leave them out/i);
  assert.match(text, /this agent's own calls/i);
});

test('prompt: explains the cause in depth and gives baseline results enough room', async () => {
  const { nodes } = await upToPrompt({ target: 'inc-0004' });
  const long = [{ json: { ok: true, evidence_id: 'E1', result: '[E1] ' + 'x'.repeat(2900) + 'END' } }];
  const out = await runCode(code('Prompt'), { nodes, input: long });
  assert.match(out[0].json.system, /xEND/);
  assert.match(out[0].json.system, /both sides of the failing step/);
  assert.match(out[0].json.system, /key negotiation/);
});

test('the investigator checks each failure on its own before naming one cause', async () => {
  const { prompt } = await upToPrompt({ incident_id: 4 }, startOk);
  assert.match(prompt[0].json.system, /Several failures: check each one on its own/);
});
