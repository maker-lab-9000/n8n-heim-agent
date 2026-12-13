'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compileInventory } = require('../lib/inventory');
const { baseSource } = require('./helpers');

function errorsOf(mutate) {
  const src = baseSource();
  mutate(src);
  return compileInventory(src).errors.join('\n');
}

test('compiles a valid inventory with indexes', () => {
  const { errors, inventory } = compileInventory(baseSource());
  assert.deepEqual(errors, []);
  assert.equal(inventory.entities.app.lifecycle, 'active');
  assert.equal(inventory.entities.app.criticality, 'medium');
  assert.deepEqual(inventory.index.children.vm1.sort(), ['app', 'db']);
  assert.deepEqual(inventory.index.dependents.db, ['app']);
  assert.deepEqual(inventory.index.storage_users.hdd.sort(), ['app', 'ct1']);
  assert.equal(inventory.index.by_ip['10.0.0.10'], 'vm1');
  assert.equal(inventory.index.by_pve_id['lxc/110'], 'ct1');
  assert.equal(inventory.index.by_kuma['App'], 'app');
  assert.equal(inventory.index.by_cadvisor['db'], 'db');
  assert.equal(inventory.index.by_instance['10.0.0.10:9100'], 'vm1');
  assert.equal(inventory.runbook_for_category.cpu, 'cpu');
  assert.equal(inventory.knowledge.app, 'App facts.');
});

test('rejects duplicate ids', () => {
  assert.match(errorsOf((s) => s.entities.push({ id: 'db', kind: 'service', parent: 'vm1' })), /duplicate id "db"/);
});

test('rejects unknown parent, dependency, storage and knowledge refs', () => {
  const e = errorsOf((s) => {
    s.entities.find((x) => x.id === 'app').parent = 'nope';
    s.entities.find((x) => x.id === 'app').depends_on = ['ghost'];
    s.entities.find((x) => x.id === 'app').storage = ['tape'];
    s.entities.find((x) => x.id === 'app').knowledge = ['missing'];
  });
  assert.match(e, /app: parent "nope" is not defined/);
  assert.match(e, /app: depends_on "ghost" is not defined/);
  assert.match(e, /app: storage "tape" is not defined/);
  assert.match(e, /app: knowledge "missing" has no knowledge\/missing\.md/);
});

test('storage refs must point at storage entities', () => {
  assert.match(errorsOf((s) => { s.entities.find((x) => x.id === 'app').storage = ['db']; }), /app: storage "db" is a service, not storage/);
});

test('rejects parent cycles', () => {
  assert.match(errorsOf((s) => {
    s.entities.find((x) => x.id === 'db').parent = 'app';
    s.entities.find((x) => x.id === 'app').parent = 'db';
  }), /parent cycle: (app -> db -> app|db -> app -> db)/);
});

test('rejects dependency cycles', () => {
  assert.match(errorsOf((s) => { s.entities.find((x) => x.id === 'db').depends_on = ['app']; }), /depends_on cycle/);
});

test('hypervisor must exist and be a node', () => {
  assert.match(errorsOf((s) => { s.global.environment.hypervisor = 'vm1'; }), /environment.hypervisor "vm1" must be a node/);
});

test('rejects duplicate IPs and pve ids', () => {
  const e = errorsOf((s) => {
    s.entities.find((x) => x.id === 'ct1').network.ip = '10.0.0.10';
    s.entities.find((x) => x.id === 'ct1').observability.pve_id = 'qemu/100';
  });
  assert.match(e, /IP 10.0.0.10 used by both vm1 and ct1/);
  assert.match(e, /pve_id qemu\/100 used by both vm1 and ct1/);
});

test('policy rules must match something', () => {
  const e = errorsOf((s) => {
    s.policies.rules.push({ match: { host: 'unused-*' }, mode: 'disabled' });
    s.policies.rules.push({ match: { qid: 'not_a_qid' }, mode: 'disabled' });
    s.policies.rules.push({ match: { category: 'nonsense' }, mode: 'disabled' });
  });
  assert.match(e, /policies.rules\[1\]: host "unused-\*" matches no entity/);
  assert.match(e, /policies.rules\[2\]: qid "not_a_qid" is unknown/);
  assert.match(e, /policies.rules\[3\]: category "nonsense" is unknown/);
});

test('policy host globs and prefixed qids are accepted', () => {
  const e = errorsOf((s) => {
    s.policies.rules.push({ match: { host: 'ct*' }, mode: 'disabled' });
    s.policies.rules.push({ match: { qid: 'container_restart' }, mode: 'disabled' });
  });
  assert.equal(e, '');
});

test('runbook baseline functions must exist and categories must be known', () => {
  const e = errorsOf((s) => {
    s.runbooks.push({ id: 'x', categories: ['bogus'], baseline: [{ tool: 'loki', function: 'nope' }] });
  });
  assert.match(e, /runbook x: category "bogus" is unknown/);
  assert.match(e, /runbook x: loki.nope is not defined in tools/);
});

test('a category may have only one runbook', () => {
  assert.match(errorsOf((s) => { s.runbooks.push({ id: 'cpu2', categories: ['cpu'], baseline: [] }); }), /category "cpu" has two runbooks: cpu, cpu2/);
});

test('endpoint host references must exist', () => {
  assert.match(errorsOf((s) => { s.global.endpoints.uptime_kuma = { url: 'x', host: 'nowhere' }; }), /endpoints.uptime_kuma.host "nowhere" is not defined/);
});

test('qid host_overrides must name an entity or "hypervisor"', () => {
  assert.match(errorsOf((s) => { s.qids.host_overrides.gpu_missing = 'ghost'; }), /qids.host_overrides.gpu_missing: "ghost" is not defined/);
});
