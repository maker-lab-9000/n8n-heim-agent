'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compileInventory } = require('../lib/inventory');
const { resolveMode, isMuted } = require('../lib/policy');
const { baseSource } = require('./helpers');

function inv(mut) { const s = baseSource(); if (mut) mut(s); return compileInventory(s).inventory; }
const alert = (o) => Object.assign({ host: 'app', qid: 'cpu_busy', category: 'cpu', severity: 'warning', source: 'alertmanager' }, o);

test('default mode applies when no rule matches', () => {
  assert.deepEqual(resolveMode(inv(), alert()), { mode: 'on_demand', rule: 'default' });
});

test('first matching rule wins; all match keys must match', () => {
  const i = inv((s) => { s.policies.rules = [
    { match: { host: 'app', severity: 'critical' }, mode: 'automatic' },
    { match: { category: 'cpu' }, mode: 'disabled' },
  ]; });
  assert.equal(resolveMode(i, alert()).mode, 'disabled');
  assert.equal(resolveMode(i, alert({ severity: 'critical' })).mode, 'automatic');
});

test('host globs and qid globs', () => {
  const i = inv((s) => { s.policies.rules = [{ match: { host: 'c*', qid: 'cpu_*' }, mode: 'automatic' }]; });
  assert.equal(resolveMode(i, alert({ host: 'ct1' })).mode, 'automatic');
  assert.equal(resolveMode(i, alert({ host: 'app' })).mode, 'on_demand');
});

test('a host rule also covers services placed on that host', () => {
  const i = inv((s) => { s.policies.rules = [{ match: { host: 'vm1' }, mode: 'disabled' }]; });
  assert.equal(resolveMode(i, alert({ host: 'app' })).mode, 'disabled');
});

test('maintenance or disabled lifecycle forces record-only', () => {
  const i = inv((s) => { s.entities.find((e) => e.id === 'vm1').lifecycle = 'maintenance'; s.policies.rules = [{ match: { host: 'app' }, mode: 'automatic' }]; });
  assert.deepEqual(resolveMode(i, alert({ host: 'app' })), { mode: 'disabled', rule: 'lifecycle:vm1=maintenance' });
});

test('mutes: active, expired, forever', () => {
  const now = '2026-12-07T10:00:00Z';
  assert.equal(isMuted([{ fingerprint: 'a', until: '2026-12-08T00:00:00Z' }], 'a', now), true);
  assert.equal(isMuted([{ fingerprint: 'a', until: '2026-12-01T00:00:00Z' }], 'a', now), false);
  assert.equal(isMuted([{ fingerprint: 'a', until: null }], 'a', now), true);
  assert.equal(isMuted([], 'a', now), false);
});
