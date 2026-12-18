import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInventory } from '../scripts/load.mjs';
const require = createRequire(import.meta.url);
const { aggregate, flagFor, toFixed } = require('../lib/aggregate.js');
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));

const DAY = 86400;
const NOW = '2026-01-10T06:00:00.000Z';
const mq = (o = {}) => Object.assign({ qid: 'q1', category: 'CPU', label: 'Test metric', unit: '%', dir: 'high', warn: 80, crit: 95, promql: 'up' }, o);
const series = (metric, pts) => ({ metric, values: pts.map(([t, v]) => [t, String(v)]) });
const matrix = (...result) => ({ status: 'success', data: { resultType: 'matrix', result } });
const item = (query, data = null, error = null) => ({ query, data, error });
const WORKER = { instance: '192.0.2.24:9100' };
const HYPERVISOR = { instance: '192.0.2.2:9100' };
const HA = { instance: '192.0.2.30:8123' };
const flat = (m, v) => series(m, [[0, v], [DAY, v]]);
const agg = (items) => aggregate(inv, items, NOW);

test('flags by direction, boundaries inclusive', () => {
  assert.equal(flagFor(95, mq()), 'crit');
  assert.equal(flagFor(80, mq()), 'warn');
  assert.equal(flagFor(79.9, mq()), 'ok');
  assert.equal(flagFor(5, mq({ dir: 'low', warn: 20, crit: 10 })), 'crit');
  assert.equal(flagFor(15, mq({ dir: 'low', warn: 20, crit: 10 })), 'warn');
  assert.equal(flagFor(1, mq({ dir: 'one' })), 'ok');
  assert.equal(flagFor(0, mq({ dir: 'one' })), 'crit');
  assert.equal(flagFor(1, mq({ dir: 'zero' })), 'crit');
  assert.equal(flagFor(999, mq({ dir: 'info' })), 'ok');
  assert.equal(flagFor(0, mq({ dir: 'vmup' })), 'na');
  assert.equal(flagFor(null, mq()), 'na');
});

test('toFixed rounds half away from zero', () => {
  assert.equal(toFixed(-66.66666, 1), -66.7);
  assert.equal(toFixed(2.345, 2), 2.35);
});

test('per-day averages and stats', () => {
  const pts = [[0, 10], [DAY / 2, 20], [DAY, 30], [DAY * 1.5, 40], [2 * DAY, 50], [2.5 * DAY, 60], [3 * DAY, 70]];
  const out = agg([item(mq({ dir: 'info' }), matrix(series(WORKER, pts)))]);
  const [row] = out.payload.categories.CPU;
  assert.deepEqual(row.day3d, [20, 45, 65]);
  assert.deepEqual([row.current, row.avg, row.min, row.max, row.changePct], [70, 40, 10, 70, 600]);
});

test('changePct rounding and zero first; null for state/online units', () => {
  const out = agg([
    item(mq({ qid: 'down', dir: 'info' }), matrix(series(WORKER, [[0, 3], [DAY, 1]]))),
    item(mq({ qid: 'from_zero', dir: 'info' }), matrix(series(WORKER, [[0, 0], [DAY, 5]]))),
    item(mq({ qid: 'all_zero', dir: 'info' }), matrix(series(WORKER, [[0, 0], [DAY, 0]]))),
    item(mq({ qid: 'pool', dir: 'one', unit: 'online', category: 'Proxmox' }), matrix(series(HYPERVISOR, [[0, 0], [DAY, 1]]))),
  ]);
  const rows = Object.fromEntries(out.payload.categories.CPU.map((r) => [r.qid, r]));
  assert.deepEqual([rows.down.changePct, rows.from_zero.changePct, rows.all_zero.changePct], [-66.7, 100, 0]);
  assert.equal(out.payload.categories.Proxmox[0].changePct, null);
});

test('errored queries degrade gracefully', () => {
  const out = agg([item(mq({ qid: 'dead' }), null, 'timeout'), item(mq({ qid: 'bad' }), { status: 'error' }), item(mq({ qid: 'alive' }), matrix(flat(WORKER, 10)))]);
  assert.deepEqual(out.payload.counts, { crit: 0, warn: 0, naQueries: 2 });
  assert.equal(out.payload.overall, 'healthy');
});

test('hosts from inventory; veth skipped on docker hosts only', () => {
  const out = agg([item(mq({ dir: 'info', category: 'Network' }), matrix(
    flat(Object.assign({ device: 'veth0abc' }, WORKER), 1), flat(Object.assign({ device: 'eth0' }, WORKER), 2),
    flat(Object.assign({ device: 'veth9' }, HYPERVISOR), 3), flat(HA, 4)))]);
  assert.deepEqual(out.payload.categories.Network.map((r) => [r.host, r.name]), [['worker-vm', 'eth0'], ['pve-lab', 'veth9'], ['iot-hub', '']]);
  assert.deepEqual(out.payload.hosts, ['iot-hub', 'pve-lab', 'worker-vm']);
});

test('guest names: inventory first, pve_guest_info for unknown guests; vmup and storage', () => {
  const info = item(mq({ qid: 'pve_guest_info', dir: 'info', category: 'Proxmox' }), matrix(series({ id: 'qemu/301', name: 'scratch-vm' }, [[0, 1]])));
  const up = item(mq({ qid: 'pve_vm_up', dir: 'vmup', unit: 'state', category: 'Proxmox' }), matrix(
    series({ id: 'qemu/402', instance: '192.0.2.2:9221' }, [[0, 1], [DAY, 1]]),
    series({ id: 'qemu/301', instance: '192.0.2.2:9221' }, [[0, 1], [DAY, 1]]),
    series({ id: 'qemu/302', instance: '192.0.2.2:9221' }, [[0, 1], [DAY, 0]])));
  const pool = item(mq({ qid: 'pve_pool_up', dir: 'one', unit: 'online', category: 'Proxmox' }), matrix(series({ id: 'storage/pve-lab/local-lvm', instance: '192.0.2.2:9221' }, [[0, 1]])));
  const out = agg([info, up, pool]);
  const rows = Object.fromEntries(out.payload.categories.Proxmox.map((r) => [r.qid + '|' + r.host, r]));
  assert.ok(rows['pve_vm_up|iot-hub']);
  assert.ok(rows['pve_vm_up|scratch-vm']);
  assert.equal(rows['pve_vm_up|qemu/302'].flag, 'na');
  assert.equal(rows['pve_pool_up|pve-lab'].name, 'local-lvm');
  assert.deepEqual(out.payload.counts, { crit: 0, warn: 0, naQueries: 0 });
});

test('alerts sorted by severity then |changePct|, top capped at 15', () => {
  const q = mq({ dir: 'high', warn: 10, crit: 1000 });
  const out = agg([
    item(Object.assign({}, q, { qid: 'warn_small' }), matrix(series(WORKER, [[0, 10], [DAY, 15]]))),
    item(Object.assign({}, q, { qid: 'warn_big' }), matrix(series(HYPERVISOR, [[0, 50], [DAY, 15]]))),
    item(Object.assign({}, q, { qid: 'crit_flat' }), matrix(flat(HA, 2000))),
  ]);
  assert.deepEqual(out.alerts.map((a) => [a.sev, a.qid]), [['crit', 'crit_flat'], ['warn', 'warn_big'], ['warn', 'warn_small']]);
  const many = agg(Array.from({ length: 20 }, (_, i) => item(mq({ qid: `w${i}`, warn: 1, crit: 1000 }), matrix(flat(WORKER, 5)))));
  assert.equal(many.alerts.length, 20);
  assert.equal(many.payload.topAlerts.length, 15);
});

test('payload shape', () => {
  const out = agg([item(mq(), matrix(flat(WORKER, 50)))]);
  assert.deepEqual(Object.keys(out.payload).sort(), ['categories', 'counts', 'generatedAt', 'hosts', 'overall', 'topAlerts', 'windowDays']);
  assert.equal(out.payload.generatedAt, NOW);
  assert.deepEqual(Object.keys(out.payload.categories.CPU[0]).sort(), ['avg', 'category', 'changePct', 'current', 'day3d', 'day7d', 'flag', 'host', 'label', 'max', 'min', 'name', 'qid', 'unit']);
});

test('7 days fetched: day7d for the page; current/avg/min/max/day3d/changePct from the last 3 days only', () => {
  const end = Date.parse(NOW) / 1000;
  const pts = []; for (let d = 6; d >= 0; d--) for (const h of [3, 12, 21]) pts.push([end - d * DAY - h * 3600 + 3 * 3600, 10 + (6 - d) * 10]);
  pts.sort((x, y) => x[0] - y[0]);
  const row = agg([item(mq(), matrix(series(WORKER, pts)))]).payload.categories.CPU[0];
  assert.deepEqual(row.day7d, [10, 20, 30, 40, 50, 60, 70]);
  // the sample exactly 3 days old (40) still counts, in the oldest day, as before the 7-day fetch
  assert.deepEqual(row.day3d, [47.5, 60, 70]);
  assert.deepEqual([row.min, row.max, row.current], [40, 70, 70]);
  assert.equal(row.changePct, 75);
});

test('pick lowest: one row per host, the worst series named by the name template, +N more flagged', () => {
  const q = mq({ qid: 'ha_svc_uptime', category: 'Host', label: 'Kuma monitor uptime (24h)', dir: 'low', warn: 99, crit: 95, name: '{monitor}', pick: 'lowest' });
  const mon = (monitor, v) => flat(Object.assign({ monitor, entity: `sensor.${monitor}_uptime_1_day` }, HA), v);
  const r = agg([item(q, matrix(mon('grafana', 100), mon('scraper', 0), mon('wiki', 97), mon('dns', 99.95)))]).payload;
  assert.equal(r.categories.Host.length, 1, 'one row, not one per monitor');
  assert.deepEqual([r.categories.Host[0].name, r.categories.Host[0].current, r.categories.Host[0].flag], ['scraper +1', 0, 'crit'], 'wiki (warn) counts, dns (ok) does not');
  assert.deepEqual(r.counts, { crit: 1, warn: 0, naQueries: 0 }, 'the hidden series do not count twice');
  assert.equal(r.topAlerts[0].name, 'scraper +1');
  const ok = agg([item(q, matrix(mon('grafana', 100), mon('dns', 99.95)))]).payload.categories.Host[0];
  assert.deepEqual([ok.name, ok.current, ok.flag], ['dns', 99.95, 'ok']);
  // without pick every series is a row; name falls back to the default naming
  assert.equal(agg([item(mq({ category: 'Host', name: '{monitor}' }), matrix(mon('a', 1), mon('b', 2)))]).payload.categories.Host.map((x) => x.name).join(), 'a,b');
});

test('container last seen: one row per container on its Docker host, minutes since cAdvisor saw it; stopped flags', () => {
  const q = inv.queries.queries.find((x) => x.qid === 'container_last_seen');
  assert.ok(q, 'the catalog has a container_last_seen row');
  assert.equal(q.category, 'Host');
  assert.equal(q.unit, 'min');
  const CADV = { instance: '192.0.2.24:8081' };
  const r = agg([item(q, matrix(flat(Object.assign({ name: 'wiki-web-1' }, CADV), 0.2), flat(Object.assign({ name: 'wiki-db' }, CADV), 90)))]).payload;
  assert.deepEqual(r.categories.Host.map((x) => [x.host, x.name, x.flag]), [['worker-vm', 'wiki-web-1', 'ok'], ['worker-vm', 'wiki-db', 'crit']]);
});

test('entities not active in the inventory are left out of the daily container and Kuma rows', () => {
  // PromQL regex from `label!~"..."` in a catalog query, anchored as Prometheus anchors it
  const excluded = (qid, label) => {
    const m = new RegExp(`${label}!~"((?:[^"\\\\]|\\\\.)*)"`).exec(inv.queries.queries.find((x) => x.qid === qid).promql);
    assert.ok(m, `${qid} excludes by ${label}`);
    return new RegExp(`^(?:${m[1].replace(/\\\\/g, '\\')})$`);
  };
  const off = Object.values(inv.entities).filter((e) => (e.lifecycle || 'active') !== 'active');
  for (const e of off) {
    const o = e.observability || {};
    if (o.cadvisor_name) assert.ok(excluded('container_last_seen', 'name').test(o.cadvisor_name), `${e.id}: container ${o.cadvisor_name} excluded`);
    for (const k of o.kuma || []) {
      const ent = `sensor.${k.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}_uptime_1_day`;
      assert.ok(excluded('ha_svc_uptime', 'entity').test(ent), `${e.id}: Kuma monitor ${k} (${ent}) excluded`);
    }
  }
});

test('HA unavailable rows: total, per device group and dropped in 24h all leave out the same by-design groups', () => {
  const q = (qid) => inv.queries.queries.find((x) => x.qid === qid);
  for (const qid of ['ha_unavail_group', 'ha_unavail_new']) assert.ok(q(qid), `catalog has ${qid}`);
  assert.equal(q('ha_unavail_group').name, '{group}');
  assert.equal(q('ha_unavail_new').dir, 'high');
  const excl = (qid) => (/entity!~"([^"]+)"/.exec(q(qid).promql) || [])[1];
  assert.ok(excl('ha_unavail'), 'the total leaves out by-design groups');
  for (const qid of ['ha_unavail_group', 'ha_unavail_new']) assert.ok(q(qid).promql.split(excl('ha_unavail')).length > 1, `${qid} uses the same exclusion`);
  const re = new RegExp(`^(?:${excl('ha_unavail').replace(/\\\\/g, '\\')})$`);
  for (const e of ['sensor.desktop_vcore', 'sensor.lab_w1_cpu', 'binary_sensor.lab']) assert.ok(re.test(e), e);
  assert.ok(!re.test('sensor.tomorrow_io_temp'));
});

test('byte-rate rows average over the whole step, so a copy between two samples is not missed', () => {
  // a large copy that took half an hour read as 0 B/s with rate(...[5m]) sampled every 3 h
  const step = inv.queries.window.step;
  const rows = inv.queries.queries.filter((q) => q.unit === 'B/s');
  assert.ok(rows.length >= 7);
  for (const q of rows) {
    const windows = [...q.promql.matchAll(/\[([0-9]+[smhd])\]/g)].map((m) => m[1]);
    assert.ok(windows.length, q.qid);
    assert.deepEqual([...new Set(windows)], [step], `${q.qid} rates over ${step}`);
  }
});
