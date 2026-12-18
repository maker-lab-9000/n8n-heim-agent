'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compileInventory } = require('../lib/inventory');
const { correlate } = require('../lib/correlate');
const { baseSource } = require('./helpers');
const inv = compileInventory(baseSource()).inventory;
const NOW = '2026-12-07T10:00:00Z';

const incident = (id, hosts, opened, extra = {}) => Object.assign({ id, code: `INC-${id}`, status: 'open', hosts, services: [], opened_at: opened, last_alert_at: opened }, extra);

test('no open incidents -> open a new one', () => {
  assert.deepEqual(correlate(inv, { host: 'app' }, [], NOW), { action: 'open', reason: 'no open incident' });
});

test('joins a recent incident on a related entity', () => {
  const d = correlate(inv, { host: 'db' }, [incident(7, ['app'], '2026-12-07T09:55:00Z')], NOW);
  assert.equal(d.action, 'join');
  assert.equal(d.incident_id, 7);
  assert.match(d.reason, /app/);
});

test('ignores incidents outside the correlation window (by last alert)', () => {
  const d = correlate(inv, { host: 'db' }, [incident(7, ['app'], '2026-12-07T09:00:00Z')], NOW);
  assert.equal(d.action, 'open');
});

test('an old incident with a recent alert still correlates', () => {
  const d = correlate(inv, { host: 'db' }, [incident(7, ['app'], '2026-12-07T08:00:00Z', { last_alert_at: '2026-12-07T09:58:00Z' })], NOW);
  assert.equal(d.action, 'join');
});

test('does not join unrelated or resolved incidents', () => {
  assert.equal(correlate(inv, { host: 'db' }, [incident(7, ['ct1'], '2026-12-07T09:59:00Z')], NOW).action, 'open');
  assert.equal(correlate(inv, { host: 'db' }, [incident(7, ['app'], '2026-12-07T09:59:00Z', { status: 'resolved' })], NOW).action, 'open');
});

test('an existing incident with the same fingerprint always wins', () => {
  const d = correlate(inv, { host: 'db', fingerprint: 'db|x|' }, [incident(3, ['ct1'], '2026-12-01T00:00:00Z', { fingerprints: ['db|x|'] })], NOW);
  assert.deepEqual([d.action, d.incident_id], ['existing', 3]);
});

test('prefers the most recent related incident', () => {
  const d = correlate(inv, { host: 'db' }, [incident(1, ['app'], '2026-12-07T09:51:00Z'), incident(2, ['app'], '2026-12-07T09:59:00Z')], NOW);
  assert.equal(d.incident_id, 2);
});

// Evidence scores (design section 6): join at 3 or more.
test('a daily finding on a guest does not join a hypervisor incident (INC-0038)', () => {
  const d = correlate(inv, { host: 'vm1', category: 'disk', source: 'daily', starts_at: NOW },
    [incident(38, ['pve'], '2026-12-07T09:59:00Z', { category: 'temperature', source: 'daily' })], NOW);
  assert.equal(d.action, 'open');
});

test('same entity and same category joins', () => {
  const d = correlate(inv, { host: 'vm1', category: 'disk' }, [incident(5, ['vm1'], '2026-12-07T09:59:00Z', { category: 'disk' })], NOW);
  assert.equal(d.action, 'join');
  assert.match(d.reason, /same entity and category/);
});

test('same entity, other category joins only with matching timestamps', () => {
  const inc = incident(5, ['vm1'], '2026-12-07T09:59:30Z', { category: 'cpu' });
  const d = correlate(inv, { host: 'vm1', category: 'memory', starts_at: NOW }, [inc], NOW);
  assert.equal(d.action, 'join');
  assert.match(d.reason, /matching timestamps/);
  const daily = correlate(inv, { host: 'vm1', category: 'memory', source: 'daily', starts_at: NOW }, [Object.assign({}, inc, { source: 'daily' })], NOW);
  assert.equal(daily.action, 'open');
});

test('a failing dependency joins the incident of the service that needs it', () => {
  const d = correlate(inv, { host: 'db', category: 'availability' }, [incident(9, ['app'], '2026-12-07T09:58:00Z', { category: 'availability' })], NOW);
  assert.equal(d.action, 'join');
  assert.match(d.reason, /confirmed dependency/);
});
