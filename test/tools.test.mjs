import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInventory } from '../scripts/load.mjs';
const require = createRequire(import.meta.url);
const tools = require('../lib/tools.js');
const { targetVars, planToolCall } = tools;
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
const NOW = '2026-12-07T10:00:00.000Z';

test('targetVars resolves instance, pve id, guest type and the hypervisor', () => {
  const v = targetVars(inv, 'model');
  assert.equal(v.instance, '192.0.2.41:9100');
  assert.equal(v.pve_id, 'lxc/411');
  assert.equal(v.vmid, 411);
  assert.equal(v.guest_type, 'lxc');
  assert.equal(v.loki, '{host="model"}');
  assert.equal(v.hv_instance, '192.0.2.2:9100');
  assert.equal(v.hv_name, 'pve-lab');
  assert.equal(v.node, 'pve-lab');
});

test('a service inherits instance/pve id from its guest, keeps its own selectors', () => {
  const v = targetVars(inv, 'wiki');
  assert.equal(v.instance, '192.0.2.24:9100');
  assert.equal(v.pve_id, 'qemu/401');
  assert.equal(v.cadvisor_name, 'wiki-web-1');
  assert.equal(v.loki, '{container_name="wiki-web-1"}');
});

test('unknown target is an error, not an exception', () => {
  const p = planToolCall(inv, { tool: 'prometheus', function: 'host_health', target: 'nope' }, NOW);
  assert.equal(p.ok, false);
  assert.match(p.error, /unknown target "nope".*known ids include/);
});

test('unknown function lists the available ones', () => {
  const p = planToolCall(inv, { tool: 'prometheus', function: 'bogus', target: 'model' }, NOW);
  assert.equal(p.ok, false);
  assert.match(p.error, /host_health/);
});

test('missing requirement explains what the target lacks', () => {
  const p = planToolCall(inv, { tool: 'prometheus', function: 'container_resources', target: 'model' }, NOW);
  assert.equal(p.ok, false);
  assert.match(p.error, /model has no cadvisor_name/);
});

test('prometheus range: one query_range per key plus a 24h baseline', () => {
  const p = planToolCall(inv, { tool: 'prometheus', function: 'memory_pressure', target: 'worker-vm', range: '2h' }, NOW);
  assert.equal(p.ok, true);
  const keys = p.requests.map((r) => r.key);
  assert.ok(keys.includes('mem_available_gb') && keys.includes('mem_available_gb__baseline'));
  const r = p.requests.find((x) => x.key === 'mem_available_gb');
  assert.equal(r.url, 'http://192.0.2.24:9090/api/v1/query_range');
  assert.match(r.qs.query, /instance="192.0.2.24:9100"/);
  assert.equal(r.qs.end, Date.parse(NOW) / 1000);
  assert.equal(r.qs.start, Date.parse(NOW) / 1000 - 7200);
  assert.equal(r.qs.step, 120);
  const b = p.requests.find((x) => x.key === 'mem_available_gb__baseline');
  assert.match(b.qs.query, /^avg_over_time\(\(.+\)\[2h:5m\] offset 1d\)$/);
  assert.equal(p.meta.mode, 'range');
});

test('range is clamped to the budget and must parse', () => {
  const p = planToolCall(inv, { tool: 'prometheus', function: 'cpu_pressure', target: 'pve-lab', range: '30d' }, NOW);
  assert.equal(p.meta.range_s, 168 * 3600);
  assert.match(p.meta.notes.join(' '), /clamped/);
  assert.equal(planToolCall(inv, { tool: 'prometheus', function: 'cpu_pressure', target: 'pve-lab', range: 'soon' }, NOW).ok, false);
});

test('hypervisor-scoped functions work without a target', () => {
  const p = planToolCall(inv, { tool: 'prometheus', function: 'disk_latency_by_role' }, NOW);
  assert.equal(p.ok, true);
  assert.match(p.requests[0].qs.query, /192.0.2.2:9100/);
});

test('promql fallback requires a query and runs it bounded', () => {
  assert.equal(planToolCall(inv, { tool: 'prometheus', function: 'promql' }, NOW).ok, false);
  const p = planToolCall(inv, { tool: 'prometheus', function: 'promql', query: 'up', range: '0' }, NOW);
  assert.equal(p.requests[0].url, 'http://192.0.2.24:9090/api/v1/query');
});

test('active_alerts and discover_metrics hit the right endpoints', () => {
  assert.equal(planToolCall(inv, { tool: 'prometheus', function: 'active_alerts' }, NOW).requests[0].url, 'http://192.0.2.24:9090/api/v1/alerts');
  const d = planToolCall(inv, { tool: 'prometheus', function: 'discover_metrics', query: 'pve_disk' }, NOW);
  assert.equal(d.requests[0].url, 'http://192.0.2.24:9090/api/v1/label/__name__/values');
  assert.equal(d.meta.filter, 'pve_disk');
});

test('loki patterns: query_range backward with limit and ns timestamps', () => {
  const p = planToolCall(inv, { tool: 'loki', function: 'recent_errors', target: 'resolver', range: '1h' }, NOW);
  const r = p.requests[0];
  assert.equal(r.url, 'http://192.0.2.24:3100/loki/api/v1/query_range');
  assert.match(r.qs.query, /^\{host="resolver"\} \|~/);
  assert.equal(r.qs.direction, 'backward');
  assert.equal(r.qs.limit, 2000);
  assert.equal(r.qs.end, String(Date.parse(NOW)) + '000000');
});

test('loki logs_around centres the window on args.at', () => {
  const p = planToolCall(inv, { tool: 'loki', function: 'logs_around', target: 'model', at: '2026-12-07T08:00:00Z' }, NOW);
  assert.equal(p.requests[0].qs.start, String(Date.parse('2026-12-07T07:55:00Z')) + '000000');
  assert.equal(p.requests[0].qs.end, String(Date.parse('2026-12-07T08:05:00Z')) + '000000');
});

test('logql fallback refuses unbounded selectors', () => {
  assert.equal(planToolCall(inv, { tool: 'loki', function: 'logql', query: '{host=~".*"}' }, NOW).ok, false);
  assert.equal(planToolCall(inv, { tool: 'loki', function: 'logql', query: '{host="model"} |= "error"' }, NOW).ok, true);
});

test('proxmox: guest path from the target, guarded', () => {
  const p = planToolCall(inv, { tool: 'proxmox', function: 'guest_status', target: 'resolver' }, NOW);
  assert.equal(p.requests[0].url, 'https://192.0.2.2:8006/api2/json/nodes/pve-lab/lxc/412/status/current');
  assert.equal(p.requests[0].credential, 'proxmox');
  const t = planToolCall(inv, { tool: 'proxmox', function: 'task_log', args: { upid: '../../etc' } }, NOW);
  assert.equal(t.ok, false);
});

test('home assistant: denylisted entities are refused', () => {
  assert.equal(planToolCall(inv, { tool: 'home_assistant', function: 'states', args: { entity_id: 'person.sample' } }, NOW).ok, false);
  const p = planToolCall(inv, { tool: 'home_assistant', function: 'states', args: { entity_id: 'sensor.cpu_temp' } }, NOW);
  assert.equal(p.requests[0].url, 'http://192.0.2.30:8123/api/states/sensor.cpu_temp');
});

test('kuma: one GET of /metrics with the monitors of the target', () => {
  const p = planToolCall(inv, { tool: 'kuma', function: 'monitor_status', target: 'resolver' }, NOW);
  assert.equal(p.requests[0].url, 'http://192.0.2.30:3001/metrics');
  assert.deepEqual(p.meta.monitors.sort(), ['CT 412 resolver (ping)', 'Resolver DNS (CT 412)', 'Resolver web (CT 412)']);
});

const { budgetCheck } = require('../lib/tools.js');
test('budgetCheck: agent calls stop at max_tool_calls, repeats point at the earlier evidence; baseline is never limited', () => {
  const max = inv.global.budgets.max_tool_calls;
  const agent = { investigation_id: 9, phase: 'agent' };
  assert.equal(budgetCheck(inv, agent, { used: max - 1, same_seq: null }), null);
  const over = budgetCheck(inv, agent, { used: max, same_seq: null });
  assert.match(over, new RegExp(`budget of ${max} tool calls is used up[\\s\\S]*Do not call any tool again[\\s\\S]*write the final report now`));
  assert.match(budgetCheck(inv, agent, { used: 2, same_seq: 7 }), /already made[\s\S]*\[E7\]/);
  assert.equal(budgetCheck(inv, { investigation_id: 9, phase: 'baseline' }, { used: 99, same_seq: 1 }), null);
  assert.equal(budgetCheck(inv, { investigation_id: 0, phase: 'agent' }, { used: 99, same_seq: 1 }), null); // not logged = not counted
  assert.equal(budgetCheck(inv, agent, null), null); // the count query failed: do not block the investigation
});

test('resolveTarget: exact id, the id without punctuation, or a documented Loki host label', () => {
  assert.equal(tools.resolveTarget(inv, 'iot-hub'), 'iot-hub');
  assert.equal(tools.resolveTarget(inv, 'iothub'), 'iot-hub');
  assert.equal(tools.resolveTarget(inv, 'IoTHub'), 'iot-hub');
  assert.equal(tools.resolveTarget(inv, 'nowhere'), null);
  const plan = tools.planToolCall(inv, { tool: 'loki', function: 'recent_errors', target: 'iothub', range: '1h' }, '2026-12-11T21:00:00Z');
  assert.notEqual(plan.ok, false, JSON.stringify(plan));
  assert.match(JSON.stringify(plan), /read as \\"iot-hub\\"|read as "iot-hub"/);
});
