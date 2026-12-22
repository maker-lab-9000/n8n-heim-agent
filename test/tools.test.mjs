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

test('loki logs_around reads both sides of args.at, each from that moment outwards', () => {
  const p = planToolCall(inv, { tool: 'loki', function: 'logs_around', target: 'model', at: '2026-12-07T08:00:00Z' }, NOW);
  const ns = (t) => String(Date.parse(t)) + '000000';
  assert.deepEqual(p.requests.map((r) => [r.key, r.qs.start, r.qs.end, r.qs.direction]), [
    ['logs', ns('2026-12-07T07:55:00Z'), ns('2026-12-07T08:00:00Z'), 'backward'],
    ['logs_after', ns('2026-12-07T08:00:00Z'), ns('2026-12-07T08:05:00Z'), 'forward']]);
  assert.equal(p.meta.range_s, 600);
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

test('a long range averages rates over the whole step, so bursts between samples are not missed', () => {
  const at = (range) => planToolCall(inv, { tool: 'prometheus', function: 'disk_latency_by_role', range }, NOW);
  const long = at('7d');
  const r = long.requests.find((x) => x.key === 'write_mb_s');
  assert.equal(r.qs.step, 10080);
  assert.match(r.qs.query, /\[10080s\]/);
  assert.doesNotMatch(r.qs.query, /\[5m\]/);
  assert.match(long.meta.notes.join(' '), /averages over 168m/);
  const short = at('1h');
  assert.match(short.requests.find((x) => x.key === 'write_mb_s').qs.query, /\[5m\]/);
  assert.deepEqual(short.meta.notes, []);
});

test('promql: a window shorter than the step is run as asked, with a warning', () => {
  const plan = (query, range) => planToolCall(inv, { tool: 'prometheus', function: 'promql', query, range }, NOW);
  const p = plan('rate(x[5m])', '7d');
  assert.equal(p.requests[0].qs.query, 'rate(x[5m])');
  assert.match(p.meta.notes.join(' '), /\[5m\] is shorter than the 168m step/);
  assert.deepEqual(plan('increase(x[1d])', '7d').meta.notes, []);
  assert.deepEqual(plan('rate(x[5m])', '1h').meta.notes, []);
});

test('failed_logins searches every host over 24h and skips SSH key negotiation', () => {
  const p = planToolCall(inv, { tool: 'loki', function: 'failed_logins' }, NOW);
  assert.equal(p.ok, true);
  assert.equal(p.meta.range_s, 86400);
  const q = p.requests[0].qs.query;
  assert.match(q, /^\{host=~"\.\+"\}/);
  assert.match(q, /!= "Failed publickey"/);
  const rx = new RegExp([...q.matchAll(/\|~ "\(\?i\)([^"]+)"/g)].pop()[1], 'i');
  for (const l of ['Login attempt or request with invalid authentication from Mac (192.0.2.9)', 'Failed password for root from 192.0.2.9', 'authentication failure; rhost=192.0.2.9 user=root@pam',
    'Username or password is incorrect. Try again.', 'Failure message: Invalid token.', 'unauthorized: Invalid API Key', 'Connection closed by authenticating user root 192.0.2.9 port 1 [preauth]']) assert.match(l, rx);
  assert.doesNotMatch('Accepted publickey for operator from 192.0.2.9', rx);
});

test('storage_growth and ha_entities plan without a target', () => {
  const s = planToolCall(inv, { tool: 'prometheus', function: 'storage_growth' }, NOW);
  assert.deepEqual(s.requests.map((r) => r.key), ['storage_used_gb', 'storage_change_24h_gb', 'storage_change_7d_gb', 'guest_written_24h_gb', 'guest_written_7d_gb', 'guest_fs_change_7d_gb']);
  assert.ok(s.requests.every((r) => r.url.endsWith('/api/v1/query')));
  const t = planToolCall(inv, { tool: 'prometheus', function: 'storage_steps' }, NOW);
  assert.equal(t.meta.range_s, 7 * 86400);
  assert.match(t.requests[0].qs.query, /\[10080s\]/);
  const h = planToolCall(inv, { tool: 'prometheus', function: 'ha_entities' }, NOW);
  assert.deepEqual(h.requests.map((r) => r.key), ['newly_unavailable_24h', 'availability_changes_24h', 'unavailable_by_group']);
});

test('home assistant has no error_log: the API answers 404, the log is in Loki', () => {
  const p = planToolCall(inv, { tool: 'home_assistant', function: 'error_log' }, NOW);
  assert.equal(p.ok, false);
  assert.match(inv.tools.home_assistant.description, /loki recent_errors/);
});

test('guest disk writes use the counters pve-exporter has (pve_disk_written_bytes without _total does not exist)', () => {
  for (const [name, fn] of Object.entries(inv.tools.prometheus.functions)) {
    for (const q of Object.values(fn.queries || {})) assert.doesNotMatch(q, /pve_(disk_(written|read)|network_(receive|transmit))_bytes(?!_total)/, name);
  }
});

test('storage_growth measures used bytes, so enlarging a disk is not a change', () => {
  assert.match(inv.tools.prometheus.functions.storage_growth.queries.guest_fs_change_7d_gb, /node_filesystem_size_bytes.+ - .*node_filesystem_avail_bytes/);
});

test('the 24h baseline of a long range uses the same window as the values it is compared with', () => {
  const p = planToolCall(inv, { tool: 'prometheus', function: 'storage_steps', range: '7d' }, NOW);
  assert.match(p.requests.find((r) => r.key === 'guest_written_gb__baseline').qs.query, /_total\[10080s\].*\)\[7d:10080s\] offset 1d\)$/);
});

test('loki: a query on a log function filters its lines instead of being ignored', () => {
  const q = (fn, query) => planToolCall(inv, { tool: 'loki', function: fn, target: 'worker-vm', at: '2026-12-07T08:00:00Z', query }, NOW);
  assert.equal(q('logs_around', 'proxy|"x"').requests[0].qs.query, '{host="worker-vm"} |~ "(?i)proxy|\\"x\\""');
  assert.match(q('service_logs', 'timeout').requests[0].qs.query, /\|~ "\(\?i\)timeout"$/);
  assert.equal(q('logs_around', '{container_name="gateway"} |= "check"').requests[0].qs.query, '{container_name="gateway"} |= "check"');
  assert.equal(q('logs_around', '{host=~".*"}').ok, false, 'a full query is guarded like logql');
  assert.equal(q('logs_around', '').requests[0].qs.query, '{host="worker-vm"}');
});

test('logql: filtering text for an entity name points at that entity\'s own stream', () => {
  const notes = (query) => planToolCall(inv, { tool: 'loki', function: 'logql', query }, NOW).meta.notes.join(' ');
  assert.match(notes('{host="worker-vm"} |~ "(?i)wiki|gateway"'), /searches the line text, not stream names.*gateway = \{container_name="gateway"\}/);
  assert.equal(notes('{container_name="gateway"} |= "gateway"'), '');
  assert.equal(notes('{host="worker-vm"} |= "timeout"'), '');
});

test('monitor_history: only monitors below 100% in the last week, without a target', () => {
  const p = planToolCall(inv, { tool: 'prometheus', function: 'monitor_history' }, NOW);
  assert.equal(p.ok, true);
  assert.match(p.requests[0].qs.query, /_uptime_1_day.*min_over_time.*\[7d\]\) < 100/);
  assert.match(p.requests.find((x) => /response_ms/.test(x.key)).qs.query, /hass_sensor_duration_ms.*and on\(monitor\)/);
});

test('failed_logins: the cheap first filter lets every line through that the full pattern finds', () => {
  const q = planToolCall(inv, { tool: 'loki', function: 'failed_logins' }, NOW).requests[0].qs.query;
  const [first, full] = [...q.matchAll(/\|~ "\(\?i\)\(([^"]*)\)"/g)].map((m) => m[1]);
  assert.ok(full, 'two filters');
  // expand (a|b) groups into plain phrases
  const expand = (s) => { const m = s.match(/\(([^()]*)\)/); return m ? m[1].split('|').flatMap((x) => expand(s.replace(m[0], x))) : [s]; };
  const split = full.split(/\|(?![^(]*\))/).flatMap(expand);
  assert.ok(split.length > 15);
  for (const phrase of split) assert.match(phrase, new RegExp(first, 'i'));
});
