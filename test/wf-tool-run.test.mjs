import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadInventory } from '../scripts/load.mjs';
import { renderWorkflow, loadSource } from '../scripts/build.mjs';
import { runCode, node } from './n8nsim.mjs';
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
const wf = renderWorkflow(await loadSource(path.join(root, 'workflows/30-tool-run.mjs'), inv), inv, '30').workflow;
const code = (n) => node(wf, n).parameters.jsCode;
const Config = [{ json: { inventory: inv } }];
const routeOf = (j) => ({ none: 0, proxmox: 1, home_assistant: 2, uptime_kuma: 3 })[j.route] ?? 4;

async function run(trigger, httpFn) {
  const nodes = { 'When called': [{ json: trigger }], Config };
  nodes.Plan = await runCode(code('Plan'), { nodes });
  const outs = new Set(nodes.Plan.map((i) => routeOf(i.json)));
  assert.equal(outs.size, 1, 'one call uses one credential');
  const httpOut = routeOf(nodes.Plan[0].json) === 4 ? nodes.Plan : nodes.Plan.map((i) => ({ json: httpFn(i.json) }));
  nodes.Summarize = await runCode(code('Summarize'), { nodes, input: httpOut });
  const ret = await runCode(code('Return'), { nodes, input: [{ json: { seq: 3 } }] });
  return { nodes, ret: ret[0].json };
}

test('prometheus call end to end: plan -> HTTP -> summarize -> return with evidence id', async () => {
  const T = Math.floor(Date.now() / 1000);
  const { nodes, ret } = await run({ tool: 'prometheus', function: 'memory_pressure', target: 'worker-vm', range: '1h', investigation_id: 7, cloud: true, args: '' }, (req) => ({
    statusCode: 200,
    data: JSON.stringify(req.key.endsWith('__baseline')
      ? { status: 'success', data: { resultType: 'vector', result: [] } }
      : { status: 'success', data: { resultType: 'matrix', result: [{ metric: { instance: '192.0.2.24:9100' }, values: [[T - 60, '2'], [T, '1']] }] } }),
  }));
  assert.equal(nodes.Plan[0].json.route, 'none');
  assert.equal(ret.ok, true);
  assert.equal(ret.evidence_id, 'E3');
  assert.match(ret.result, /^\[E3\] \{/);
  assert.equal(nodes.Summarize[0].json.step.investigation_id, 7);
  assert.equal(nodes.Summarize[0].json.step.tool, 'prometheus');
});

test('proxmox call routes to the proxmox credential and HTTP errors become tool errors', async () => {
  const { nodes, ret } = await run({ tool: 'proxmox', function: 'guest_status', target: 'resolver' }, () => ({ statusCode: 401, data: 'authentication failure' }));
  assert.equal(nodes.Plan[0].json.route, 'proxmox');
  assert.equal(ret.ok, false);
  assert.match(ret.result, /HTTP 401/);
});

test('planner errors skip HTTP and still return a readable error', async () => {
  const { ret, nodes } = await run({ tool: 'proxmox', function: 'nope', target: 'resolver' });
  assert.equal(nodes.Plan[0].json.route, 'error');
  assert.equal(ret.ok, false);
  assert.match(ret.result, /unknown function .{1,3}nope/);
});

test('kuma text metrics via the kuma credential', async () => {
  const { nodes, ret } = await run({ tool: 'kuma', function: 'monitor_status', target: 'resolver' }, () => ({ statusCode: 200, data: 'monitor_status{monitor_name="Resolver DNS (CT 412)",monitor_type="dns"} 0' }));
  assert.equal(nodes.Plan[0].json.route, 'uptime_kuma');
  assert.match(ret.result, /Resolver DNS/);
});

test('every node in the built workflow is wired and credentials are resolved', () => {
  const s = JSON.stringify(wf);
  assert.doesNotMatch(s, /\{\{CRED:|@file:|\/\/ @lib/);
  assert.match(s, /\{\{WF:00-config\}\}/);
});

test('agent call past the budget is refused: no HTTP, not logged, no evidence id, tells the agent to write the report', async () => {
  const nodes = { 'When called': [{ json: { tool: 'loki', function: 'logs_around', target: 'iot-hub', at: '2026-12-09T13:30:00Z', investigation_id: 7, cloud: true, phase: 'agent', args: '' } }], Config,
    Budget: [{ json: { used: inv.global.budgets.max_tool_calls, same_seq: null } }] };
  nodes.Plan = await runCode(code('Plan'), { nodes });
  assert.equal(nodes.Plan[0].json.route, 'refused');
  assert.equal(routeOf(nodes.Plan[0].json), 4); // straight to Summarize
  nodes.Summarize = await runCode(code('Summarize'), { nodes, input: nodes.Plan });
  assert.equal(nodes.Summarize[0].json.step.investigation_id, null);
  const ret = (await runCode(code('Return'), { nodes, input: [{ json: {} }] }))[0].json; // Log step inserted nothing
  assert.deepEqual([ret.ok, ret.evidence_id], [false, null]);
  assert.match(ret.result, /^Not run: the budget[\s\S]*write the final report now/);
  // a failed count query (no row) never blocks
  nodes.Budget = [{ json: {} }];
  assert.notEqual((await runCode(code('Plan'), { nodes }))[0].json.route, 'refused');
});

test('budget query input matches the args Summarize logs, so repeats are found', () => {
  const b = node(wf, 'Budget');
  assert.match(b.parameters.query, /s\.args = c\.c->'args'/);
  for (const k of ['range', 'query', 'at', 'args']) assert.match(b.parameters.options.queryReplacement, new RegExp(`${k}: \\$\\('When called'\\)\\.first\\(\\)\\.json\\.${k} \\|\\| null`));
  assert.deepEqual(wf.connections.Config.main[0].map((c) => c.node), ['Budget']);
  assert.equal(b.alwaysOutputData, true);
});
