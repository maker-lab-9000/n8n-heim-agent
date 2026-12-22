'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { guardProxmoxPath, guardHaPath, guardLogql, guardPromql } = require('../lib/guards');

test('proxmox allowlist', () => {
  const ok = (p) => guardProxmoxPath(p, 'pve-lab').ok;
  assert.equal(ok('/api2/json/nodes/pve-lab/status'), true);
  assert.equal(ok('/nodes/pve-lab/status'), true);                 // prefix auto-added
  assert.equal(guardProxmoxPath('/nodes/pve-lab/status', 'pve-lab').path, '/api2/json/nodes/pve-lab/status');
  assert.equal(ok('https://192.0.2.2:8006/api2/json/cluster/resources'), true);
  assert.equal(ok('/api2/json/nodes/pve-lab/qemu/401/config'), true);
  assert.equal(ok('/api2/json/nodes/pve-lab/lxc/412/status/current'), true);
  assert.equal(ok('/api2/json/nodes/pve-lab/tasks?limit=40'), true);
  assert.equal(ok('/api2/json/nodes/pve-lab/tasks/UPID:pve-lab:0001:abc:vzdump::root@pam:/log?limit=200'), true);
  assert.equal(ok('/api2/json/nodes/pve-lab/disks/smart?disk=/dev/sda'), true);
  assert.equal(ok('/api2/json/nodes/pve-lab/storage'), true);
  assert.equal(ok('/api2/json/nodes/other/status'), false);
  assert.equal(ok('/api2/json/nodes/pve-lab/qemu/401/status/stop'), false);
  assert.equal(ok('/api2/json/access/users'), false);
  assert.equal(ok('/api2/json/nodes/pve-lab/../../access'), false);
  assert.equal(ok('/api2/json/nodes/pve-lab/status x'), false);
  assert.equal(ok('/api2/json/nodes/pve-lab/disks/smart?disk=/dev/sda;rm'), false);
});

test('home assistant allowlist', () => {
  const ok = (p) => guardHaPath(p).ok;
  assert.equal(ok('/api/states/sensor.x'), true);
  assert.equal(ok('/api/states'), true);
  assert.equal(ok('/api/error_log'), false);
  assert.equal(ok('/api/config'), true);
  assert.equal(ok('/api/logbook/2026-12-07T08:00:00Z?end_time=2026-12-07T10:00:00Z'), true);
  assert.equal(ok('/api/history/period/2026-12-07T08:00:00Z?filter_entity_id=sensor.x&minimal_response'), true);
  assert.equal(ok('/api/services/light/turn_on'), false);
  assert.equal(ok('/api/template'), false);
  assert.equal(ok('/api/states/../config'), false);
});

test('logql must have a narrowing stream matcher', () => {
  assert.equal(guardLogql('{host="model"}').ok, true);
  assert.equal(guardLogql('sum(count_over_time({host="model"}[5m]))').ok, true);
  assert.equal(guardLogql('{host=~".+"} |~ "oom"').ok, true); // regex with a line filter is allowed
  assert.equal(guardLogql('{host=~".*"}').ok, false);
  assert.equal(guardLogql('{}').ok, false);
  assert.equal(guardLogql('').ok, false);
});

test('promql: non-empty, bounded length', () => {
  assert.equal(guardPromql('up').ok, true);
  assert.equal(guardPromql('').ok, false);
  assert.equal(guardPromql('x'.repeat(3000)).ok, false);
});
