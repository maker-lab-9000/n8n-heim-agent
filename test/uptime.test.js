'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compileInventory } = require('../lib/inventory');
const { kumaDecide } = require('../lib/uptime');
const { baseSource } = require('./helpers');
const inv = compileInventory(baseSource()).inventory;
inv.policies.on_demand_monitors = ['Lab'];
const mon = (name, status) => ({ name, status, status_text: { 0: 'down', 1: 'up', 2: 'pending', 3: 'maintenance' }[status], type: 'http', url: '', hostname: '', response_ms: 10 });
const NOW = '2026-12-07T10:00:00Z';

test('down twice in a row fires; once does not', () => {
  let r = kumaDecide(inv, [mon('App', 0)], {}, NOW);
  assert.deepEqual(r.alerts, []);
  r = kumaDecide(inv, [mon('App', 0)], r.state, NOW);
  assert.equal(r.alerts.length, 1);
  const a = r.alerts[0];
  assert.deepEqual([a.status, a.fingerprint, a.host, a.qid, a.category, a.source], ['firing', 'app|uptime_down|App', 'app', 'uptime_down', 'availability', 'kuma']);
  assert.equal(r.kuma_firing['app|uptime_down|App'], true);
});

test('up twice after firing resolves; a single up does not', () => {
  const s = { monitors: { App: { down: 2, up: 0, firing: true, host: 'app' } } };
  let r = kumaDecide(inv, [mon('App', 1)], s, NOW);
  assert.deepEqual(r.alerts, []);
  r = kumaDecide(inv, [mon('App', 1)], r.state, NOW);
  assert.equal(r.alerts[0].status, 'resolved');
});

test('pending and maintenance hold state; on-demand monitors are ignored', () => {
  const r = kumaDecide(inv, [mon('App', 2), mon('Lab', 0)], { monitors: { App: { down: 1, up: 0, firing: false } } }, NOW);
  assert.equal(r.state.monitors.App.down, 1);
  assert.equal(r.state.monitors.Lab, undefined);
});

test('unmapped monitors go to the Kuma host... or unknown, and are listed', () => {
  let r = kumaDecide(inv, [mon('Mystery', 0)], {}, NOW);
  r = kumaDecide(inv, [mon('Mystery', 0)], r.state, NOW);
  assert.equal(r.alerts[0].host, 'unknown');
  assert.deepEqual(r.unmapped, ['Mystery']);
});

test('Kuma unreachable 3 times fires one observability alert', () => {
  let r = kumaDecide(inv, null, {}, NOW);
  r = kumaDecide(inv, null, r.state, NOW);
  assert.deepEqual(r.alerts, []);
  r = kumaDecide(inv, null, r.state, NOW);
  assert.equal(r.alerts[0].qid, 'kuma_unreachable');
  r = kumaDecide(inv, [mon('App', 1)], r.state, NOW);
  assert.equal(r.alerts.find((a) => a.qid === 'kuma_unreachable').status, 'resolved');
});

test('a monitor that disappears while firing is resolved', () => {
  const r = kumaDecide(inv, [], { monitors: { App: { down: 3, up: 0, firing: true } } }, NOW);
  assert.equal(r.alerts[0].status, 'resolved');
});

test('a firing monitor that gets mapped to a host moves: resolved on the old host, firing on the new one', () => {
  // state written before the monitor was in the inventory (no host recorded = it fired as unknown)
  let r = kumaDecide(inv, [mon('App', 0)], { monitors: { App: { down: 5, up: 0, firing: true } } }, NOW);
  assert.deepEqual(r.alerts.map((a) => [a.status, a.fingerprint]), [['resolved', 'unknown|uptime_down|App'], ['firing', 'app|uptime_down|App']]);
  assert.equal(r.state.monitors.App.host, 'app');
  assert.deepEqual(r.kuma_firing, { 'app|uptime_down|App': true });
  // steady afterwards; recovery resolves on the new host
  r = kumaDecide(inv, [mon('App', 0)], r.state, NOW);
  assert.deepEqual(r.alerts, []);
  r = kumaDecide(inv, [mon('App', 1)], r.state, NOW);
  r = kumaDecide(inv, [mon('App', 1)], r.state, NOW);
  assert.deepEqual(r.alerts.map((a) => [a.status, a.fingerprint]), [['resolved', 'app|uptime_down|App']]);
});

test('a firing monitor removed from Kuma resolves on the host it fired on', () => {
  const r = kumaDecide(inv, [], { monitors: { Gone: { down: 3, up: 0, firing: true, host: 'app' } } }, NOW);
  assert.deepEqual(r.alerts.map((a) => [a.status, a.fingerprint]), [['resolved', 'app|uptime_down|Gone']]);
});
