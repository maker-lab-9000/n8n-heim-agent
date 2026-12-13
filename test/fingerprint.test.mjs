import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInventory } from '../scripts/load.mjs';

const require = createRequire(import.meta.url);
const { identifyAlert, categoryOfQid, nameFor, seriesIdentity, renderName } = require('../lib/fingerprint.js');
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));

const labels = (qid, extra = {}, instance = '192.0.2.24:9100') =>
  Object.assign({ qid, severity: 'warning', instance, alertname: `Alert_${qid}` }, extra);

test('plain alert: host from instance IP, empty name', () => {
  assert.equal(identifyAlert(inv, labels('cpu_busy')).fingerprint, 'worker-vm|cpu_busy|');
});

test('unknown instance maps to "unknown"', () => {
  assert.equal(identifyAlert(inv, labels('cpu_busy', {}, '10.9.9.9:9100')).fingerprint, 'unknown|cpu_busy|');
});

test('IP match is exact, not prefix (192.0.2.2 is not 192.0.2.24)', () => {
  assert.equal(identifyAlert(inv, labels('mem_used', {}, '192.0.2.2:9100')).fingerprint, 'pve-lab|mem_used|');
  assert.equal(identifyAlert(inv, labels('mem_used', {}, '192.0.2.25:9100')).fingerprint, 'cache|mem_used|');
});

test('net_err is named after the device', () => {
  assert.equal(identifyAlert(inv, labels('net_err', { device: 'eno1' }, '192.0.2.2:9100')).fingerprint, 'pve-lab|net_err|eno1');
});

test('container qids map to the docker host with the container name', () => {
  assert.equal(identifyAlert(inv, labels('container_mem_dev', { name: 'n8n' }, '192.0.2.24:8081')).fingerprint, 'worker-vm|container_mem_dev|n8n');
});

test('n8n_net_spike has a fixed name', () => {
  assert.equal(identifyAlert(inv, labels('n8n_net_spike')).fingerprint, 'worker-vm|n8n_net_spike|n8n');
});

test('gpu alerts belong to the hypervisor and are named igpu (no instance label)', () => {
  const l = labels('gpu_missing', { card: 'card1' }); delete l.instance;
  assert.equal(identifyAlert(inv, l).fingerprint, 'pve-lab|gpu_missing|igpu');
});

test('pve storage with no instance falls back to the hypervisor, storage/ stripped', () => {
  assert.equal(identifyAlert(inv, labels('pve_pool_used', { id: 'storage/local-lvm' }, '')).fingerprint, 'pve-lab|pve_pool_used|local-lvm');
});

test('pve storage with the exporter instance resolves to the hypervisor', () => {
  assert.equal(identifyAlert(inv, labels('pve_pool_used', { id: 'storage/local-lvm' }, '192.0.2.2')).fingerprint, 'pve-lab|pve_pool_used|local-lvm');
});

test('pve guest alerts are attributed to the guest by inventory pve_id', () => {
  assert.equal(identifyAlert(inv, labels('pve_vm_up', { id: 'qemu/402' }, '192.0.2.2')).fingerprint, 'iot-hub|pve_vm_up|');
  assert.equal(identifyAlert(inv, labels('lxc_disk_growth', { id: 'lxc/410' }, '192.0.2.2')).fingerprint, 'cache|lxc_disk_growth|');
});

test('unknown pve guest keeps its raw id as host', () => {
  assert.equal(identifyAlert(inv, labels('pve_vm_up', { id: 'qemu/555' }, '192.0.2.2')).fingerprint, 'qemu/555|pve_vm_up|');
});

test('fs_used uses device and mountpoint', () => {
  assert.equal(identifyAlert(inv, labels('fs_used', { device: '/dev/sda1', mountpoint: '/' })).fingerprint, 'worker-vm|fs_used|/dev/sda1 /');
});

test('exporter_up uses the job', () => {
  assert.equal(identifyAlert(inv, labels('exporter_up', { job: 'cadvisor' })).fingerprint, 'worker-vm|exporter_up|cadvisor');
});

test('disk alerts prefer the role over the kernel name', () => {
  assert.equal(identifyAlert(inv, labels('drive_temp', { disk: 'pool-a', device: 'sdb' }, '192.0.2.2:9633')).fingerprint, 'pve-lab|drive_temp|pool-a');
  assert.equal(identifyAlert(inv, labels('smart_realloc', { device: 'sdc' }, '192.0.2.2:9633')).fingerprint, 'pve-lab|smart_realloc|sdc');
});

test('metric text is alertname plus name, severity normalised', () => {
  const a = identifyAlert(inv, labels('net_err', { device: 'eth0', severity: 'CRITICAL' }));
  assert.equal(a.metric, 'Alert_net_err eth0');
  assert.equal(a.severity, 'critical');
  assert.equal(identifyAlert(inv, labels('net_err', { severity: 'info' })).severity, 'warning');
});

test('categories: exact table first, then prefixes, else other', () => {
  assert.equal(categoryOfQid(inv.qids, 'container_cpu_dev'), 'cpu');
  assert.equal(categoryOfQid(inv.qids, 'container_restart_storm'), 'container');
  assert.equal(categoryOfQid(inv.qids, 'smart_realloc'), 'diskHealth');
  assert.equal(categoryOfQid(inv.qids, 'brand_new_qid'), 'other');
});

test('name templates: first non-empty alternative, literal text kept', () => {
  assert.equal(renderName('{disk|device}', { device: 'sda' }), 'sda');
  assert.equal(renderName('{device} {mountpoint}', { device: 'x' }), 'x');
  assert.equal(renderName('igpu', {}), 'igpu');
  assert.equal(nameFor(inv.qids, 'unlisted', { device: 'x' }), '');
});

test('seriesIdentity (daily path) matches the alert path for the same signal', () => {
  assert.deepEqual(seriesIdentity(inv, { instance: '192.0.2.24:9100', mountpoint: '/', device: '/dev/sda1' }), { host: 'worker-vm', name: '/dev/sda1 /' });
  assert.deepEqual(seriesIdentity(inv, { instance: '192.0.2.2:9221', id: 'lxc/412' }), { host: 'resolver', name: '' });
  assert.deepEqual(seriesIdentity(inv, { instance: '192.0.2.2:9221', id: 'storage/pool-b' }), { host: 'pve-lab', name: 'pool-b' });
  assert.deepEqual(seriesIdentity(inv, { instance: '192.0.2.2:9221', id: 'node/pve-lab' }), { host: 'pve-lab', name: '' });
  assert.deepEqual(seriesIdentity(inv, { instance: '192.0.2.2:9100', chip: 'k10temp', sensor: 'temp1' }), { host: 'pve-lab', name: 'k10temp' });
  assert.deepEqual(seriesIdentity(inv, { instance: '192.0.2.2:9100', sensor: 'temp1' }), { host: 'pve-lab', name: 'temp1' });
});

test('veth devices on docker hosts are dropped (series identity null)', () => {
  assert.equal(seriesIdentity(inv, { instance: '192.0.2.24:9100', device: 'veth12ab' }), null);
  assert.notEqual(seriesIdentity(inv, { instance: '192.0.2.2:9100', device: 'veth12ab' }), null);
});
