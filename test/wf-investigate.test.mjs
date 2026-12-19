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

async function upToPrompt(trigger, start = startOk) {
  const nodes = { 'When called': [{ json: trigger }], Config };
  nodes.Prepare = await runCode(code('Prepare'), { nodes });
  nodes.Start = start;
  const notice = await runCode(code('Notice'), { nodes, input: start });
  const calls = await runCode(code('Context'), { nodes, input: start });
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
  const r = await upToPrompt({ target: 'nope' }, [{ json: { r: { status: 'error' } } }]);
  assert.match(r.notice[0].json.messages[0].payload.text, /Unknown target &quot;nope&quot;/); // HTML message: shown as "nope"
  assert.equal(r.calls.length, 0);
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
  assert.match(x, /<b>pool-a \+6pt\/3d ← batch writes ×2 · confidence medium<\/b>\n📊 <a href="https:\/\/[^"]+\/webhook\/hla-report\?k=cdcd/);
  assert.match(x, /<pre>S HOST    COMPONENT\nW pve-lab pool-a\n  61\.0% \(\+6\.0pt\/3d\) ↘ \+0\.3pt\/d<\/pre>/);
  assert.doesNotMatch(x, /Pool A/, 'OK rows only on the page');
  assert.match(x, /<b>Root cause<\/b> · hypothesis · medium\npool growth ← batch staging ← import writes ×2\n✓ batch writes increased <i>E7<\/i>\n\? noisy/);
  assert.match(x, /<b>Actions<\/b>\n1\. <i>gather P1<\/i> Find the noisy job\n2\. <i>fix P2<\/i> Limit parallel imports$/);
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
  // models in the order of models.investigator.chain, for the agent and (own nodes) for the Writer
  const names = { claude: 'Claude', deepseek: 'DeepSeek' };
  inv.global.models.investigator.chain.filter((c) => names[c]).forEach((c, i) => {
    assert.deepEqual(wf.connections[names[c]].ai_languageModel[0][0], { node: 'Investigator', type: 'ai_languageModel', index: i });
    assert.deepEqual(wf.connections[`${names[c]} (writer)`].ai_languageModel[0][0], { node: 'Writer', type: 'ai_languageModel', index: i });
  });
  assert.deepEqual(wf.connections.Investigator.main[0].map((c) => c.node), ['Check answer']);
  assert.deepEqual(wf.connections['Answered?'].main.map((o) => o.map((c) => c.node)), [['Finish'], ['Load evidence']]);
  assert.deepEqual(wf.connections.Writer.main[0].map((c) => c.node), ['Finish']);
  for (const t of ['prometheus', 'loki', 'proxmox', 'home_assistant', 'kuma']) {
    assert.equal(wf.connections[t].ai_tool[0][0].node, 'Investigator');
    assert.match(node(wf, t).parameters.description, /Functions/);
  }
});

test('dig deeper: the previous report goes into the user message', async () => {
  const start = [{ json: { r: Object.assign({}, startOk[0].json.r, { previous: { confidence: 'low', report_md: '## Root cause\nDNS flake' } }) } }];
  const { prompt } = await upToPrompt({ incident_id: 4, trigger: 'deeper' }, start);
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
