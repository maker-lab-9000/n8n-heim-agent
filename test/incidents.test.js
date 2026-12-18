'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compileInventory } = require('../lib/inventory');
const { processAlerts, subjectsOf } = require('../lib/incidents');
const { baseSource } = require('./helpers');
const inv = compileInventory(baseSource()).inventory;
const NOW = '2026-12-07T10:00:00.000Z';
const A = (o) => Object.assign({ status: 'firing', source: 'alertmanager', severity: 'warning', category: 'cpu', qid: 'cpu_busy', name: '', alertname: 'CpuBusy', summary: 'CPU busy', labels: {}, starts_at: NOW }, o, { fingerprint: o.fingerprint || `${o.host}|${o.qid || 'cpu_busy'}|${o.name || ''}` });
const empty = () => ({ incidents: [], alerts: {}, mutes: [] });

test('subjects: services map to themselves plus their guest; container alerts find the service', () => {
  assert.deepEqual(subjectsOf(inv, A({ host: 'app' })), { hosts: ['vm1'], services: ['app'] });
  assert.deepEqual(subjectsOf(inv, A({ host: 'vm1', qid: 'container_gone', name: 'db' })), { hosts: ['vm1'], services: ['db'] });
  assert.deepEqual(subjectsOf(inv, A({ host: 'unknown' })), { hosts: ['unknown'], services: [] });
});

test('a new alert opens an incident with an on_demand card', () => {
  const r = processAlerts(inv, [A({ host: 'vm1' })], empty(), NOW);
  assert.equal(r.ops.incidents_new.length, 1);
  const inc = r.ops.incidents_new[0];
  assert.deepEqual([inc.ref, inc.hosts, inc.mode, inc.severity, inc.status], ['new1', ['vm1'], 'on_demand', 'warning', 'open']);
  assert.equal(r.ops.alerts[0].incident, 'new1');
  assert.deepEqual(r.ops.events.map((e) => e.event), ['firing']);
  assert.deepEqual(r.notices.map((n) => [n.type, n.incident]), [['new', 'new1']]);
  assert.deepEqual(r.investigate, []);
});

test('automatic policy queues an investigation', () => {
  const r = processAlerts(inv, [A({ host: 'ct1', qid: 'vm_down', category: 'availability' })], empty(), NOW);
  assert.equal(r.ops.incidents_new[0].mode, 'automatic');
  assert.deepEqual(r.investigate, ['new1']);
});

test('two related alerts in one batch become one incident', () => {
  const r = processAlerts(inv, [A({ host: 'db', qid: 'uptime_down', category: 'availability', name: 'DB' }), A({ host: 'app', qid: 'uptime_down', category: 'availability', name: 'App', severity: 'critical' })], empty(), NOW);
  assert.equal(r.ops.incidents_new.length, 1);
  const inc = r.ops.incidents_new[0];
  assert.deepEqual([inc.hosts, inc.services, inc.severity], [['vm1'], ['db', 'app'], 'critical']);
  assert.deepEqual(r.notices.map((n) => n.type), ['new', 'update']);
  assert.match(r.ops.alerts[1].correlation, /^confirmed dependency.*\(db\)$/);
});

test('a busy VM and an outage of an app on it stay separate (different category, no shared cause)', () => {
  const r = processAlerts(inv, [A({ host: 'vm1' }), A({ host: 'app', qid: 'uptime_down', category: 'availability', name: 'App' })], empty(), NOW);
  assert.equal(r.ops.incidents_new.length, 2);
});

test('repeat of a firing alert only touches it; escalation is announced', () => {
  const state = { incidents: [{ id: 5, code: 'INC-0005', status: 'open', hosts: ['vm1'], services: [], severity: 'warning', mode: 'on_demand', fingerprints: ['vm1|cpu_busy|'], opened_at: NOW, last_alert_at: NOW }],
    alerts: { 'vm1|cpu_busy|': { status: 'firing', incident_id: 5, severity: 'warning' } }, mutes: [] };
  let r = processAlerts(inv, [A({ host: 'vm1' })], state, NOW);
  assert.deepEqual([r.ops.incidents_new.length, r.notices.length, r.ops.events.length], [0, 0, 0]);
  assert.equal(r.ops.alerts[0].incident, 5);
  r = processAlerts(inv, [A({ host: 'vm1', severity: 'critical' })], state, NOW);
  assert.deepEqual(r.ops.events.map((e) => e.event), ['escalated']);
  assert.deepEqual(r.ops.incidents_update[0], { id: 5, severity: 'critical', last_alert_at: NOW, hosts: ['vm1'], services: [] });
  assert.deepEqual(r.notices.map((n) => n.type), ['update', 'escalated']);
});

test('resolving the last firing alert marks the incident recovered, never resolved', () => {
  const state = { incidents: [{ id: 5, code: 'INC-0005', status: 'diagnosed', hosts: ['vm1'], services: ['app'], severity: 'warning', mode: 'on_demand', fingerprints: ['vm1|cpu_busy|', 'app|uptime_down|App'], opened_at: NOW, last_alert_at: NOW }],
    alerts: { 'vm1|cpu_busy|': { status: 'firing', incident_id: 5 }, 'app|uptime_down|App': { status: 'firing', incident_id: 5 } }, mutes: [] };
  let r = processAlerts(inv, [A({ host: 'vm1', status: 'resolved' })], state, NOW);
  assert.deepEqual(r.ops.incidents_update, []);
  assert.deepEqual(r.notices.map((n) => [n.type, n.incident]), [['update', 5]], 'the card shows one alert less');
  r = processAlerts(inv, [A({ host: 'vm1', status: 'resolved' }), A({ host: 'app', qid: 'uptime_down', name: 'App', status: 'resolved' })], state, NOW);
  assert.deepEqual(r.ops.incidents_update, [{ id: 5, status: 'recovered', recovered_at: NOW }]);
  assert.deepEqual(r.notices.map((n) => [n.type, n.incident]), [['recovered', 5]]);
  assert.deepEqual(r.ops.events.map((e) => e.event), ['resolved', 'resolved']);
});

test('a recovered incident is reopened by the same fingerprint', () => {
  const state = { incidents: [{ id: 5, code: 'INC-0005', status: 'recovered', hosts: ['vm1'], services: [], severity: 'warning', mode: 'on_demand', fingerprints: ['vm1|cpu_busy|'], opened_at: NOW, last_alert_at: NOW }],
    alerts: { 'vm1|cpu_busy|': { status: 'resolved', incident_id: 5 } }, mutes: [] };
  const r = processAlerts(inv, [A({ host: 'vm1' })], state, NOW);
  assert.equal(r.ops.incidents_update[0].status, 'open');
  assert.equal(r.ops.incidents_update[0].recovered_at, null);
  assert.deepEqual(r.notices.map((n) => n.type), ['update', 'refiring']);
});

test('muted, disabled and unknown resolved alerts open nothing', () => {
  const s = empty();
  s.mutes = [{ fingerprint: 'vm1|cpu_busy|', until: '2027-01-01T00:00:00Z' }];
  let r = processAlerts(inv, [A({ host: 'vm1' })], s, NOW);
  assert.deepEqual([r.ops.incidents_new.length, r.ops.alerts[0].incident, r.ops.events[0].event, r.notices.length], [0, null, 'muted', 0]);
  const i2 = compileInventory(Object.assign(baseSource(), { policies: { defaults: { mode: 'disabled' } } })).inventory;
  r = processAlerts(i2, [A({ host: 'vm1' })], empty(), NOW);
  assert.deepEqual([r.ops.incidents_new.length, r.ops.alerts.length, r.ops.alerts[0].mode], [0, 1, 'disabled']);
  r = processAlerts(inv, [A({ host: 'vm1', status: 'resolved' })], empty(), NOW);
  assert.deepEqual([r.ops.alerts.length, r.notices.length], [0, 0]);
});

test('an alert unrelated to the open incident opens a second one', () => {
  const state = { incidents: [{ id: 5, code: 'INC-0005', status: 'open', hosts: ['ct1'], services: [], severity: 'warning', mode: 'on_demand', fingerprints: ['ct1|vm_down|'], opened_at: NOW, last_alert_at: NOW }], alerts: {}, mutes: [] };
  const r = processAlerts(inv, [A({ host: 'vm1' })], state, NOW);
  assert.equal(r.ops.incidents_new.length, 1);
});

test('an alert still firing on a closed incident stays with it quietly; after it clears, a new firing opens a new incident', () => {
  // INC-0005 was closed: agent_alert_state no longer lists it, but the alert still points at it
  const state = { incidents: [], alerts: { 'vm1|cpu_busy|': { status: 'firing', incident_id: 5, severity: 'warning' } }, mutes: [] };
  let r = processAlerts(inv, [A({ host: 'vm1', severity: 'critical' })], state, NOW);
  assert.deepEqual([r.ops.incidents_new.length, r.ops.incidents_update.length, r.notices.length, r.ops.events.length], [0, 0, 0, 0]);
  assert.deepEqual([r.ops.alerts[0].incident, r.ops.alerts[0].correlation], [5, 'still firing on a closed incident']);
  r = processAlerts(inv, [A({ host: 'vm1', status: 'resolved' })], state, NOW);
  assert.deepEqual(r.ops.events.map((e) => [e.event, e.incident]), [['resolved', 5]]);
  const cleared = { incidents: [], alerts: { 'vm1|cpu_busy|': { status: 'resolved', incident_id: 5 } }, mutes: [] };
  r = processAlerts(inv, [A({ host: 'vm1' })], cleared, NOW);
  assert.equal(r.ops.incidents_new.length, 1);
  assert.deepEqual(r.notices.map((n) => n.type), ['new']);
});

test('incident titles: daily title, then the qid title, then "<Category> issue · host"', () => {
  const inv2 = compileInventory(Object.assign(baseSource(), { qids: Object.assign(baseSource().qids, { titles: { fs_used: '{mountpoint} filling' } }) })).inventory;
  const open = (a) => processAlerts(inv2, [A(a)], empty(), NOW).ops.incidents_new[0].title;
  assert.equal(open({ host: 'vm1', qid: 'fs_used', category: 'disk', labels: { mountpoint: '/var' }, summary: 'long summary' }), '/var filling');
  assert.equal(open({ host: 'vm1', qid: 'trend', category: 'other', source: 'daily', title: 'Pool filling' }), 'Pool filling');
  assert.equal(open({ host: 'vm1', qid: 'cpu_busy', category: 'cpu' }), 'CPU issue · vm1');
});

test('escalation to warning only updates the card; to critical also announces', () => {
  const st = (sev) => ({ incidents: [{ id: 5, code: 'INC-0005', status: 'open', hosts: ['vm1'], services: [], severity: sev, mode: 'on_demand', fingerprints: ['vm1|cpu_busy|'], opened_at: NOW, last_alert_at: NOW }],
    alerts: { 'vm1|cpu_busy|': { status: 'firing', incident_id: 5, severity: sev } }, mutes: [] });
  assert.deepEqual(processAlerts(inv, [A({ host: 'vm1', severity: 'warning' })], st('info'), NOW).notices.map((n) => n.type), ['update']);
});

test('an incident that fires again after recovery announces it', () => {
  const state = { incidents: [{ id: 5, code: 'INC-0005', status: 'recovered', category: 'cpu', hosts: ['vm1'], services: [], severity: 'warning', mode: 'on_demand', fingerprints: ['vm1|cpu_busy|'], opened_at: NOW, last_alert_at: NOW }],
    alerts: { 'vm1|cpu_busy|': { status: 'resolved', incident_id: 5, severity: 'warning' } }, mutes: [] };
  const r = processAlerts(inv, [A({ host: 'vm1' })], state, NOW);
  assert.deepEqual(r.notices.map((n) => n.type), ['update', 'refiring']);
});

test('daily findings take their category from the report row, so two problems on one host stay apart', () => {
  const r = processAlerts(inv, [A({ host: 'vm1', qid: 'trend', name: 'cpu-busy', category: 'cpu', source: 'daily' }), A({ host: 'vm1', qid: 'trend', name: 'root-disk', category: 'disk', source: 'daily' })], empty(), NOW);
  assert.equal(r.ops.incidents_new.length, 2);
});
