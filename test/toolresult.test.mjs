import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInventory } from '../scripts/load.mjs';
const require = createRequire(import.meta.url);
const { planToolCall } = require('../lib/tools.js');
const { summarizeToolResult } = require('../lib/toolresult.js');
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
const NOW = '2026-12-07T10:00:00.000Z';
const T = Date.parse(NOW) / 1000;

test('prometheus range: per-key summaries with baselines, names and evidence link', () => {
  const plan = planToolCall(inv, { tool: 'prometheus', function: 'memory_pressure', target: 'worker-vm', range: '1h' }, NOW);
  const responses = {};
  for (const r of plan.requests) {
    responses[r.key] = r.key.endsWith('__baseline')
      ? { status: 'success', data: { resultType: 'vector', result: [{ metric: { instance: '192.0.2.24:9100' }, value: [T, '3.1'] }] } }
      : { status: 'success', data: { resultType: 'matrix', result: [{ metric: { instance: '192.0.2.24:9100', job: 'x' }, values: [[T - 120, '3'], [T - 60, '2'], [T, '1']] }] } };
  }
  const out = summarizeToolResult(inv, plan.meta, responses, { cloud: false });
  assert.equal(out.ok, true);
  const d = JSON.parse(out.text);
  assert.equal(d.target, 'worker-vm');
  assert.equal(d.results.mem_available_gb.series[0].current, 1);
  assert.equal(d.results.mem_available_gb.series[0].baseline_24h, 3.1);
  assert.equal(d.results.mem_available_gb.series[0].labels.host, 'worker-vm');
  assert.equal(d.results.mem_available_gb.series[0].labels.instance, undefined);
  assert.match(out.evidence_url, /explore/);
});

test('an HTTP error per key is reported, not thrown', () => {
  const plan = planToolCall(inv, { tool: 'prometheus', function: 'filesystems', target: 'worker-vm' }, NOW);
  const out = summarizeToolResult(inv, plan.meta, { used_pct: { error: 'ECONNREFUSED' }, free_gb: { status: 'error', error: 'bad query' } }, {});
  const d = JSON.parse(out.text);
  assert.match(d.results.used_pct.error, /ECONNREFUSED/);
  assert.match(d.results.free_gb.error, /bad query/);
});

test('loki patterns are grouped and redacted for cloud models', () => {
  const plan = planToolCall(inv, { tool: 'loki', function: 'recent_errors', target: 'wiki' }, NOW);
  const ns = (s) => String(s) + '000000000';
  const resp = { logs: { status: 'success', data: { resultType: 'streams', result: [{ stream: { host: 'worker-vm', container_name: 'wiki-web-1' }, values: [
    [ns(T - 10), 'auth failed password=hunter22 for sample@example.com'], [ns(T - 20), 'auth failed password=hunter23 for sample@example.com']] }] } } };
  const out = summarizeToolResult(inv, plan.meta, resp, { cloud: true });
  assert.doesNotMatch(out.text, /hunter|example\.com/);
  const d = JSON.parse(out.text);
  assert.equal(d.patterns[0].count, 2);
});

test('loki document services: bodies replaced by counts for cloud models', () => {
  const plan = planToolCall(inv, { tool: 'loki', function: 'service_logs', target: 'wiki' }, NOW);
  const resp = { logs: { status: 'success', data: { result: [{ stream: { container_name: 'wiki-web-1' }, values: [[String(T) + '000000000', 'Consumed invoice ACME-2026 salary statement']] }] } } };
  const local = summarizeToolResult(inv, plan.meta, resp, { cloud: false });
  assert.match(local.text, /salary/);
  const cloud = summarizeToolResult(inv, plan.meta, resp, { cloud: true });
  assert.doesNotMatch(cloud.text, /salary/);
  assert.match(cloud.text, /document service/);
});

test('proxmox recent_tasks: compact rows inside the range', () => {
  const plan = planToolCall(inv, { tool: 'proxmox', function: 'recent_tasks', range: '6h' }, NOW);
  const data = { data: [
    { type: 'vzdump', id: '402', status: 'OK', starttime: T - 3600, endtime: T - 3000, user: 'root@pam', upid: 'UPID:a' },
    { type: 'vzdump', id: '100', status: 'OK', starttime: T - 86400 * 2, endtime: T - 86400 * 2 + 60, user: 'root@pam', upid: 'UPID:b' },
  ] };
  const d = JSON.parse(summarizeToolResult(inv, plan.meta, { api: data }, {}).text);
  assert.equal(d.tasks.length, 1);
  assert.equal(d.tasks[0].type, 'vzdump');
  assert.equal(d.tasks[0].guest, 'iot-hub');
  assert.equal(d.tasks[0].duration_s, 600);
});

test('kuma: only the target monitors, down first', () => {
  const plan = planToolCall(inv, { tool: 'kuma', function: 'monitor_status', target: 'resolver' }, NOW);
  const text = ['monitor_status{monitor_name="Resolver DNS (CT 412)",monitor_type="dns"} 0', 'monitor_status{monitor_name="Resolver web (CT 412)",monitor_type="http"} 1', 'monitor_status{monitor_name="Other",monitor_type="http"} 0'].join('\n');
  const d = JSON.parse(summarizeToolResult(inv, plan.meta, { metrics: text }, {}).text);
  assert.deepEqual(d.monitors.map((m) => [m.name, m.status_text]), [['Resolver DNS (CT 412)', 'down'], ['Resolver web (CT 412)', 'up']]);
  assert.equal(d.missing.includes('CT 412 resolver (ping)'), true);
});

test('home assistant states list is denylist-filtered and domain-filtered', () => {
  const plan = planToolCall(inv, { tool: 'home_assistant', function: 'states', args: { domain: 'sensor' } }, NOW);
  const resp = { api: [{ entity_id: 'sensor.cpu', state: '5', attributes: {} }, { entity_id: 'person.sample', state: 'home' }, { entity_id: 'light.x', state: 'on' }] };
  const d = JSON.parse(summarizeToolResult(inv, plan.meta, resp, { cloud: false }).text);
  assert.deepEqual(d.states.map((s) => s.entity_id), ['sensor.cpu']);
});

test('result text never exceeds the budget', () => {
  const plan = planToolCall(inv, { tool: 'proxmox', function: 'cluster_resources' }, NOW);
  const big = { data: Array.from({ length: 2000 }, (_, i) => ({ id: `qemu/${i}`, type: 'qemu', status: 'running', name: 'x'.repeat(20) })) };
  const out = summarizeToolResult(inv, plan.meta, { api: big }, {});
  assert.ok(out.text.length <= inv.global.budgets.max_result_chars);
});

test('patterns fetch 5x raw lines; an empty result explains a wrong host label', () => {
  const plan = planToolCall(inv, { tool: 'loki', function: 'logql', query: '{host="iot-hub"} |= "error"' }, NOW);
  const d = JSON.parse(summarizeToolResult(inv, plan.meta, { logs: { status: 'success', data: { result: [] } } }, {}).text);
  assert.match(d.hint, /iothub/);
  const p2 = planToolCall(inv, { tool: 'loki', function: 'recent_errors', target: 'wiki' }, NOW);
  if (p2.meta.mode === 'patterns') assert.ok(Number(p2.requests[0].qs.limit) > 200);
});

test('httpToResponse: HTTP node full responses to API payloads or errors', async () => {
  const { httpToResponse } = require('../lib/toolresult.js');
  assert.deepEqual(httpToResponse({ statusCode: 200, body: '{"status":"success","data":{"result":[]}}' }), { status: 'success', data: { result: [] } });
  assert.equal(httpToResponse({ statusCode: 200, body: 'monitor_status{} 1' }), 'monitor_status{} 1');
  assert.deepEqual(httpToResponse({ statusCode: 400, body: '{"status":"error","error":"parse error at char 3"}' }), { error: 'HTTP 400: parse error at char 3' });
  assert.deepEqual(httpToResponse({ statusCode: 401, body: 'Unauthorized' }), { error: 'HTTP 401: Unauthorized' });
  assert.deepEqual(httpToResponse({ error: { message: 'connect ECONNREFUSED' } }), { error: 'connect ECONNREFUSED' });
  assert.deepEqual(httpToResponse({ data: '[{"a":1}]' }), [{ a: 1 }]);
});

test('home assistant states by state: "unavailable" lists those entities, counted by device prefix, most first', () => {
  const plan = planToolCall(inv, { tool: 'home_assistant', function: 'states', args: { state: 'unavailable' } }, NOW);
  assert.equal(plan.meta.state, 'unavailable');
  const resp = { api: [
    { entity_id: 'sensor.tomorrow_io_temp', state: 'unavailable', attributes: {} }, { entity_id: 'sensor.tomorrow_io_wind', state: 'unavailable', attributes: {} },
    { entity_id: 'camera.camera_door', state: 'unavailable', attributes: {} }, { entity_id: 'sensor.cpu', state: '5', attributes: {} },
    { entity_id: 'light.lamp', state: 'unknown', attributes: {} }] };
  const d = JSON.parse(summarizeToolResult(inv, plan.meta, resp, { cloud: false }).text);
  assert.deepEqual(d.states.map((s) => s.entity_id), ['sensor.tomorrow_io_temp', 'sensor.tomorrow_io_wind', 'camera.camera_door']);
  assert.deepEqual(d.groups, [{ group: 'tomorrow', n: 2 }, { group: 'camera', n: 1 }]);
});

test('home assistant states by state: a long list keeps its groups whole and lists the 30 newest within the budget', () => {
  const plan = planToolCall(inv, { tool: 'home_assistant', function: 'states', args: { state: 'unavailable' } }, NOW);
  const api = Array.from({ length: 300 }, (_, i) => ({ entity_id: `sensor.dev${i % 7}_some_long_entity_name_${i}`, state: 'unavailable',
    last_changed: new Date(Date.UTC(2026, 11, 1) + i * 60000).toISOString(), attributes: { friendly_name: `Some long friendly name ${i}` } }));
  const out = summarizeToolResult(inv, plan.meta, { api }, { cloud: false });
  const d = JSON.parse(out.text);
  assert.equal(d.truncated, undefined, 'fits the budget');
  assert.equal(d.groups.reduce((a, g) => a + g.n, 0), 300);
  assert.equal(d.states.length, 30);
  assert.equal(d.more, 270);
  assert.equal(d.states[0].entity_id, 'sensor.dev5_some_long_entity_name_299', 'newest first');
  assert.ok(out.text.indexOf('"groups":[') < out.text.indexOf('"states":['));
});

test('failed_logins: document service lines keep source and count but not their text for cloud models', () => {
  const plan = planToolCall(inv, { tool: 'loki', function: 'failed_logins' }, NOW);
  const ns = (s) => String(s) + '000000000';
  const resp = { logs: { status: 'success', data: { result: [
    { stream: { host: 'worker-vm', container_name: 'wiki-app-1' }, values: [[ns(T - 10), 'Login failed for user secretname']] },
    { stream: { host: 'pve-lab', unit: 'pvedaemon.service' }, values: [[ns(T - 20), 'authentication failure; user=root@pam']] }] } } };
  const d = JSON.parse(summarizeToolResult(inv, plan.meta, resp, { cloud: true }).text);
  const by = (s) => d.patterns.find((p) => p.source.includes(s));
  assert.match(by('wiki').example, /removed/);
  assert.equal(by('wiki').count, 1);
  assert.match(by('pvedaemon').example, /authentication failure/);
  assert.match(summarizeToolResult(inv, plan.meta, resp, { cloud: false }).text, /secretname/);
});

test('failed_logins: no match is said plainly, without the selector hint', () => {
  const plan = planToolCall(inv, { tool: 'loki', function: 'failed_logins' }, NOW);
  const d = JSON.parse(summarizeToolResult(inv, plan.meta, { logs: { status: 'success', data: { result: [] } } }, {}).text);
  assert.equal(d.hint, 'No failed logins in this range.');
});

test('a filtered log window without matches says what that can mean, not that the selector is wrong', () => {
  const plan = planToolCall(inv, { tool: 'loki', function: 'logs_around', target: 'gateway', at: NOW, query: 'check' }, NOW);
  const d = JSON.parse(summarizeToolResult(inv, plan.meta, { logs: { status: 'success', data: { result: [] } } }, {}).text);
  assert.match(d.hint, /^No line matches the filter.*same filter at a time when it worked/);
});
