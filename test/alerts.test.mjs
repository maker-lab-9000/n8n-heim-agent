import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInventory } from '../scripts/load.mjs';
const require = createRequire(import.meta.url);
const { normalizeAlertmanager } = require('../lib/alerts.js');
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));

const payload = {
  version: '4', status: 'firing', receiver: 'n8n', groupKey: 'g',
  alerts: [
    { status: 'firing', labels: { alertname: 'HighCpu', qid: 'cpu_busy', severity: 'warning', instance: '192.0.2.24:9100' },
      annotations: { summary: 'CPU busy', description: 'CPU over 90%' }, startsAt: '2026-12-07T10:00:00Z', endsAt: '0001-01-01T00:00:00Z',
      generatorURL: 'http://prom/graph?g0.expr=x', fingerprint: 'abc' },
    { status: 'resolved', labels: { alertname: 'KeyVMDown', qid: 'pve_vm_up', severity: 'critical', id: 'lxc/412', instance: '192.0.2.2' },
      annotations: { summary: 'DNS down' }, startsAt: '2026-12-07T09:00:00Z', endsAt: '2026-12-07T09:30:00Z' },
    { status: 'firing', labels: { alertname: 'NoQid', severity: 'warning', instance: '192.0.2.2:9100' }, annotations: {}, startsAt: '2026-12-07T10:00:00Z' },
  ],
};

test('normalizes every alert with identity, timing and text', () => {
  const out = normalizeAlertmanager(inv, payload);
  assert.equal(out.length, 3);
  const [a, b, c] = out;
  assert.equal(a.fingerprint, 'worker-vm|cpu_busy|');
  assert.equal(a.status, 'firing');
  assert.equal(a.category, 'cpu');
  assert.equal(a.source, 'alertmanager');
  assert.equal(a.starts_at, '2026-12-07T10:00:00Z');
  assert.equal(a.ends_at, null);
  assert.equal(a.summary, 'CPU busy');
  assert.equal(a.description, 'CPU over 90%');
  assert.equal(a.generator_url, 'http://prom/graph?g0.expr=x');
  assert.equal(b.fingerprint, 'resolver|pve_vm_up|');
  assert.equal(b.status, 'resolved');
  assert.equal(b.ends_at, '2026-12-07T09:30:00Z');
  assert.equal(c.qid, 'unknown');
  assert.equal(c.fingerprint, 'pve-lab|unknown|');
});

test('within one payload, the same fingerprint keeps the critical one', () => {
  const p = { alerts: [
    { status: 'firing', labels: { qid: 'fs_used', severity: 'warning', device: 'd', mountpoint: '/', instance: '192.0.2.24:9100' }, annotations: {} },
    { status: 'firing', labels: { qid: 'fs_used', severity: 'critical', device: 'd', mountpoint: '/', instance: '192.0.2.24:9100' }, annotations: {} },
  ] };
  const out = normalizeAlertmanager(inv, p);
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, 'critical');
});

test('garbage payloads yield an empty list', () => {
  assert.deepEqual(normalizeAlertmanager(inv, null), []);
  assert.deepEqual(normalizeAlertmanager(inv, { alerts: 'x' }), []);
});
