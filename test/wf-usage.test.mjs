import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadInventory } from '../scripts/load.mjs';
import { renderWorkflow, loadSource } from '../scripts/build.mjs';
import { runCode, node } from './n8nsim.mjs';
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
const wf = renderWorkflow(await loadSource(path.join(root, 'workflows/47-usage.mjs'), inv), inv, '47').workflow;
const code = (n) => node(wf, n).parameters.jsCode;
const fixture = (f) => fs.readFileSync(path.join(root, 'test/fixtures/executions', f), 'utf8');
const ok = (body) => ({ json: { statusCode: 200, data: typeof body === 'string' ? body : JSON.stringify(body) } });

test('usage workflow: list -> pick past the watermark -> read each run -> payloads and the next watermark', async () => {
  const nodes = { Config: [{ json: { inventory: inv } }], Watermark: [{ json: { value: { '20-investigate': 801 } } }] };
  nodes.Targets = await runCode(code('Targets'), { nodes });
  assert.deepEqual(nodes.Targets.map((t) => t.json.key), ['20-investigate', '45-daily-trends']);
  assert.match(nodes.Targets[0].json.url, /^http:\/\/localhost:5678\/api\/v1\/executions\?workflowId=\{\{WF:20-investigate\}\}&limit=100$/);
  const lists = [
    ok({ data: [{ id: '803', status: 'running' }, { id: '802', status: 'success', stoppedAt: 'x' }, { id: '800', status: 'success', stoppedAt: 'x' }] }),
    { json: { statusCode: 401, data: '{"message":"unauthorized"}' } }];
  nodes.Pick = await runCode(code('Pick'), { nodes, input: lists });
  assert.deepEqual(nodes.Pick.map((p) => [p.json.key, p.json.id]), [['20-investigate', 802]]);
  assert.match(nodes.Pick[0].json.url, /\/api\/v1\/executions\/802\?includeData=true$/);
  const out = (await runCode(code('Usage'), { nodes, input: [ok(fixture('investigation.json'))] }))[0].json;
  assert.equal(out.payloads.length, 1);
  assert.deepEqual([out.payloads[0].execution_id, out.payloads[0].investigation_id, out.payloads[0].task], [802, 5, 'investigator']);
  assert.deepEqual(out.watermark, { '20-investigate': 802 });
  const failed = (await runCode(code('Usage'), { nodes, input: [{ json: { statusCode: 404, data: 'gone' } }] }))[0].json;
  assert.deepEqual([failed.payloads, failed.watermark], [[], { '20-investigate': 801 }], 'an unread run is retried next time');
  assert.equal(node(wf, 'Execution').parameters.options.batching.batch.batchSize, 1);
});

test('usage workflow is off without the n8n API endpoint or credential', async () => {
  const off = structuredClone(inv);
  delete off.global.credentials.n8n_api;
  const src = (await import('../workflows/47-usage.mjs')).default(off);
  assert.equal(src, null);
});
