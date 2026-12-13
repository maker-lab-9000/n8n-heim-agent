import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { renderLibs, injectCode } from '../scripts/inject.mjs';
import { renderWorkflow } from '../scripts/build.mjs';
import { loadInventory } from '../scripts/load.mjs';
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));

test('injected libs run without require() and expose the requested exports', () => {
  const code = renderLibs(['tools', 'toolresult']) + '\nresult = typeof planToolCall + typeof summarizeToolResult + typeof globMatch;';
  const ctx = { result: null, Buffer };
  vm.runInNewContext(code, ctx);
  assert.equal(ctx.result, 'functionfunctionundefined');
});

test('every lib can be injected on its own', () => {
  for (const name of ['util', 'graph', 'fingerprint', 'alerts', 'correlate', 'policy', 'context', 'summarize', 'guards', 'redact', 'tools', 'toolresult', 'report', 'telegram', 'uptime', 'aggregate', 'evidence']) {
    const ctx = { Buffer };
    vm.runInNewContext(renderLibs([name]), ctx);
  }
});

test('the injected planner gives the same answer as the node module', () => {
  const ctx = { inv, out: null, Buffer };
  vm.runInNewContext(renderLibs(['tools']) + "\nout = planToolCall(inv, {tool:'proxmox', function:'guest_status', target:'resolver'}, '2026-12-07T10:00:00Z');", ctx);
  assert.equal(ctx.out.requests[0].url, 'https://192.0.2.2:8006/api2/json/nodes/pve-lab/lxc/412/status/current');
});

test('marker replacement and conflicts', () => {
  assert.match(injectCode('// @lib util\nreturn 1;'), /const \{ globMatch/);
  assert.equal(injectCode('return 1;'), 'return 1;');
  assert.throws(() => renderLibs(['nope']), /not found/);
});

test('renderWorkflow resolves credentials/config and checks connections', () => {
  const wf = { name: 'x', nodes: [
    { name: 'A', type: 'n8n-nodes-base.code', parameters: { jsCode: '// @lib util\nreturn [];' }, credentials: { postgres: { name: '{{CRED:postgres}}' } } },
    { name: 'B', type: 'n8n-nodes-base.noOp', parameters: { tz: '{{CFG:global.environment.timezone}}' } },
  ], connections: { A: { main: [[{ node: 'B', type: 'main', index: 0 }]] } } };
  const r = renderWorkflow(wf, inv, 'x.json');
  assert.deepEqual(r.errors, []);
  assert.equal(r.workflow.nodes[0].credentials.postgres.name, 'Agent Postgres');
  assert.equal(r.workflow.nodes[1].parameters.tz, 'UTC');
  const bad = renderWorkflow({ name: 'y', nodes: [{ name: 'A', type: 'x', parameters: { c: '{{CRED:nope}}' } }], connections: { A: { main: [[{ node: 'Z' }]] } } }, inv, 'y.json');
  assert.match(bad.errors.join('\n'), /credential "nope"/);
  assert.match(bad.errors.join('\n'), /unknown node "Z"/);
});

test('injection preserves "$&" and other replacement patterns in lib code', () => {
  const ctx = { out: null, Buffer };
  vm.runInNewContext(injectCode("// @lib util\nout = globMatch('a.*', 'a.bc') && !globMatch('a.*', 'axbc');"), ctx);
  assert.equal(ctx.out, true);
});

test('@file: values are read relative to workflows/ and then injected', () => {
  const wf = { name: 'x', nodes: [{ name: 'A', type: 'n8n-nodes-base.code', parameters: { jsCode: '@file:code/30-tool-run/plan.js' } }], connections: {} };
  const r = renderWorkflow(wf, inv, 'x.json');
  assert.deepEqual(r.errors, []);
  assert.match(r.workflow.nodes[0].parameters.jsCode, /planToolCall/);
  assert.doesNotMatch(r.workflow.nodes[0].parameters.jsCode, /@lib|@file/);
  const bad = renderWorkflow({ name: 'y', nodes: [{ name: 'A', type: 'x', parameters: { q: '@file:nope.sql' } }], connections: {} }, inv, 'y.json');
  assert.match(bad.errors.join(), /nope\.sql/);
});
