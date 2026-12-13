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
  const d = correlate(inv, { host: 'db' }, [incident(1, ['app'], '2026-12-07T09:51:00Z'), incident(2, ['vm1'], '2026-12-07T09:59:00Z')], NOW);
  assert.equal(d.incident_id, 2);
});
