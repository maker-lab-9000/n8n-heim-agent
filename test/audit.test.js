'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compileInventory } = require('../lib/inventory');
const a = require('../lib/audit');
const { baseSource } = require('./helpers');
const src = baseSource();
src.global.audit = { log_max_age_minutes: 30 };
const inv = compileInventory(src).inventory;
const NOW = '2026-12-07T10:00:00.000Z';
const T = Date.parse(NOW) / 1000;
const vec = (pairs) => ({ status: 'success', data: { resultType: 'vector', result: pairs.map(([m, v]) => ({ metric: m, value: [T, String(v)] })) } });

test('auditRequests: one up query, Prometheus alerts, one Loki count per entity with its own selector', () => {
  const r = a.auditRequests(inv, NOW);
  assert.deepEqual(r.map((x) => x.key), ['up', 'alerts', 'logs:vm1']);
  assert.match(r[2].qs.query, /count_over_time\(\{host="vm1"\}\[30m\]\)/);
});

test('auditEvaluate: metrics, logs and kuma per entity; transitions only', () => {
  const resp = { up: vec([[{ instance: '10.0.0.2:9100' }, 1], [{ instance: '10.0.0.10:9100' }, 0]]), 'logs:vm1': vec([]) };
  const kuma = { monitors: { App: { down: 0, up: 3, firing: false }, 'CT1 web': { down: 2, up: 0, firing: true } } };
  const r = a.auditEvaluate(inv, resp, kuma, null, NOW);
  const row = (id) => r.rows.find((x) => x.entity_id === id);
  assert.deepEqual([row('pve').metrics_ok, row('vm1').metrics_ok, row('vm1').logs_ok, row('ct1').kuma_ok, row('app').kuma_ok], [true, false, false, false, true]);
  assert.equal(row('db'), undefined);
  assert.match(r.message, /vm1: no metrics \(up=0\), no logs in 30 min/);
  assert.match(r.message, /ct1: Kuma CT1 web down/);
  const again = a.auditEvaluate(inv, resp, kuma, r.state, NOW);
  assert.equal(again.message, null);
  resp.up = vec([[{ instance: '10.0.0.2:9100' }, 1], [{ instance: '10.0.0.10:9100' }, 1]]);
  resp['logs:vm1'] = vec([[{}, 42]]);
  const fixed = a.auditEvaluate(inv, resp, kuma, r.state, NOW);
  assert.match(fixed.message, /✅ vm1/);
  assert.doesNotMatch(fixed.message, /ct1/);
});

test('a failed Loki or Prometheus query is unknown, not a gap', () => {
  const r = a.auditEvaluate(inv, { up: { error: 'ECONNREFUSED' }, 'logs:vm1': { error: 'timeout' } }, null, null, NOW);
  assert.equal(r.rows.find((x) => x.entity_id === 'vm1').metrics_ok, null);
  assert.equal(r.rows.find((x) => x.entity_id === 'vm1').logs_ok, null);
  assert.match(r.message, /Prometheus or Loki did not answer/);
});

test('reconcile: lost firing and lost resolved webhooks, with grace periods', () => {
  const prom = { status: 'success', data: { alerts: [
    { state: 'firing', activeAt: '2026-12-07T09:00:00Z', labels: { alertname: 'CpuBusy', qid: 'cpu_busy', instance: '10.0.0.10:9100', severity: 'warning' }, annotations: { summary: 'cpu' } },
    { state: 'firing', activeAt: '2026-12-07T09:58:00Z', labels: { alertname: 'New', qid: 'cpu_busy', instance: '10.0.0.2:9100', severity: 'warning' }, annotations: {} },
    { state: 'pending', activeAt: '2026-12-07T09:00:00Z', labels: { alertname: 'P', qid: 'fs_used', instance: '10.0.0.2:9100' }, annotations: {} }] } };
  const db = [{ fingerprint: 'vm1|cpu_busy|', first_seen: '2026-12-07T09:01:00Z' }, { fingerprint: 'ct1|vm_down|', first_seen: '2026-12-07T08:00:00Z' }, { fingerprint: 'pve|fs_used|x', first_seen: '2026-12-07T09:59:00Z' }];
  const out = a.reconcile(inv, prom, db, NOW);
  assert.deepEqual(out.map((x) => [x.fingerprint, x.status, x.source]), [['ct1|vm_down|', 'resolved', 'reconcile']]);
  const out2 = a.reconcile(inv, prom, [], NOW);
  assert.deepEqual(out2.map((x) => [x.fingerprint, x.status]), [['vm1|cpu_busy|', 'firing']]);
  assert.deepEqual(a.reconcile(inv, { error: 'down' }, db, NOW), []);
});

test('inventoryDiff: guests missing on either side; templates ignored', () => {
  const res = { data: [{ id: 'qemu/100', type: 'qemu', name: 'vm1', status: 'running' }, { id: 'lxc/115', type: 'lxc', name: 'newbox', status: 'running' },
    { id: 'qemu/9001', type: 'qemu', name: 'tmpl', template: 1 }, { id: 'storage/pve/local', type: 'storage' }] };
  const d = a.inventoryDiff(inv, res);
  assert.deepEqual(d.unknown, [{ pve_id: 'lxc/115', name: 'newbox', status: 'running' }]);
  assert.deepEqual(d.gone, ['ct1']);
  assert.match(a.inventoryDiffMessage(d), /lxc\/115 "newbox".*not in the inventory.*ct1/s);
  assert.equal(a.inventoryDiffMessage({ unknown: [], gone: [] }), null);
});

test('logs check: on by default for hosts and guests, off by default for services (opt in with expect_logs: true)', () => {
  const s = baseSource();
  s.global.audit = { log_max_age_minutes: 30 };
  const byId = Object.fromEntries(s.entities.map((e) => [e.id, e]));
  byId.db.observability = Object.assign({}, byId.db.observability, { loki: '{container_name="db"}' });                       // service, default
  byId.app.observability = Object.assign({}, byId.app.observability, { loki: '{container_name="app"}', expect_logs: true }); // service, opted in
  const inv2 = compileInventory(s).inventory;
  assert.equal(a.expectsLogs(inv2.entities.vm1), true);
  assert.equal(a.expectsLogs(inv2.entities.db), false);
  assert.equal(a.expectsLogs(inv2.entities.app), true);
  assert.deepEqual(a.auditRequests(inv2, NOW).map((x) => x.key), ['up', 'alerts', 'logs:vm1', 'logs:app']);
  const quiet = { status: 'success', data: { resultType: 'vector', result: [] } };
  const ev = a.auditEvaluate(inv2, { up: vec([]), 'logs:vm1': vec([[{}, 5]]), 'logs:app': quiet, 'logs:db': quiet }, null, {}, NOW);
  assert.equal(ev.rows.find((r) => r.entity_id === 'db'), undefined); // no metrics instance, no logs check: not audited
  assert.equal(ev.rows.find((r) => r.entity_id === 'app').logs_ok, false);
});
