'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compileInventory } = require('../lib/inventory');
const g = require('../lib/graph');
const { baseSource } = require('./helpers');
const inv = compileInventory(baseSource()).inventory;

test('ancestors walk the parent chain up to the node', () => {
  assert.deepEqual(g.ancestors(inv, 'app'), ['vm1', 'pve']);
  assert.deepEqual(g.ancestors(inv, 'pve'), []);
});

test('guestOf returns the nearest vm/lxc (self included)', () => {
  assert.equal(g.guestOf(inv, 'app'), 'vm1');
  assert.equal(g.guestOf(inv, 'ct1'), 'ct1');
  assert.equal(g.guestOf(inv, 'pve'), null);
});

test('dependency closure respects depth', () => {
  assert.deepEqual(g.dependencies(inv, 'app', 2), ['db']);
  assert.deepEqual(g.dependencies(inv, 'db', 2), []);
});

test('effective storage includes storage inherited from the placement chain', () => {
  assert.deepEqual(g.effectiveStorage(inv, 'app').sort(), ['hdd', 'ssd']);
  assert.deepEqual(g.effectiveStorage(inv, 'db'), ['ssd']);
});

test('impacted = dependents + children, transitively', () => {
  assert.deepEqual(g.impacted(inv, 'db').sort(), ['app']);
  assert.deepEqual(g.impacted(inv, 'vm1').sort(), ['app', 'db']);
  assert.deepEqual(g.impacted(inv, 'pve').sort(), ['app', 'ct1', 'db', 'hdd', 'ssd', 'vm1']);
});

test('related: shared guest, storage or dependency', () => {
  assert.equal(g.related(inv, 'app', 'db').related, true);         // same guest + dependency
  assert.match(g.related(inv, 'app', 'ct1').reason, /storage hdd/); // shared storage
  assert.equal(g.related(inv, 'db', 'ct1').related, false);
  assert.equal(g.related(inv, 'pve', 'ct1').related, true);         // the node relates to everything
  assert.equal(g.related(inv, 'unknown', 'ct1').related, false);
});
