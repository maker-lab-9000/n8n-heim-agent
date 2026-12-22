import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInventory } from '../scripts/load.mjs';
const require = createRequire(import.meta.url);
const { buildContext, renderPrompt, historyKey } = require('../lib/context.js');
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));

const incident = { code: 'INC-0042', title: 'Wiki unavailable', category: 'availability', severity: 'critical',
  hosts: ['worker-vm'], services: ['wiki'], opened_at: '2026-12-07T09:58:00Z',
  alerts: [{ fingerprint: 'worker-vm|container_gone|wiki-web-1', summary: 'wiki gone', severity: 'critical', starts_at: '2026-12-07T09:57:00Z' }] };

test('context slice: subject, dependencies, placement chain, storage and its other users', () => {
  const c = buildContext(inv, incident);
  const ids = c.entities.map((e) => e.id);
  for (const id of ['wiki', 'wiki-db', 'wiki-redis', 'worker-vm', 'pve-lab', 'pool-a']) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes('gateway'));
  assert.ok(!ids.includes('resolver'));
  const pool = c.entities.find((e) => e.id === 'pool-a');
  assert.ok(pool.shared_with.includes('batch'));
});

test('knowledge attached and capped per entity; exceptions included', () => {
  const c = buildContext(inv, incident);
  assert.ok(c.knowledge['worker-vm'].length <= inv.global.context.knowledge_cap_chars + 20);
  assert.ok(c.exceptions.some((x) => /cache/.test(x)));
});

test('the runbook for the category is selected', () => {
  assert.equal(buildContext(inv, incident).runbook.id, 'availability');
  assert.equal(buildContext(inv, Object.assign({}, incident, { category: 'brand-new' })).runbook.id, 'generic');
});

test('context stays inside the token budget', () => {
  const c = buildContext(inv, incident);
  assert.ok(c.tokens < 4000, `tokens ${c.tokens}`);
});

test('a hypervisor incident lists the guests that may suffer but not their knowledge', () => {
  const c = buildContext(inv, Object.assign({}, incident, { hosts: ['pve-lab'], services: [] }));
  assert.ok(c.impacted.includes('resolver'));
  assert.equal(c.knowledge.resolver, undefined);
});

test('renderPrompt fills every placeholder', () => {
  const c = buildContext(inv, incident);
  const p = renderPrompt(inv.prompts.investigator, inv, incident, c, { baseline: '[E1] x', history: 'none', now: '2026-12-07T10:00:00Z' });
  assert.doesNotMatch(p, /\{\{\w+\}\}/);
  assert.match(p, /INC-0042/);
  assert.match(p, /wiki-db/);
});

test('historyKey is what the history query matches on', () => {
  assert.deepEqual(historyKey(incident), { hosts: ['worker-vm'], services: ['wiki'], category: 'availability', qids: ['container_gone'] });
});

test('baselineCalls resolves runbook targets and skips what the target cannot do', () => {
  const { baselineCalls } = require('../lib/context.js');
  const c = buildContext(inv, incident);
  const calls = baselineCalls(inv, incident, c);
  const keys = calls.map((x) => `${x.tool}.${x.function}@${x.target}`);
  assert.ok(keys.includes('kuma.monitor_status@wiki'), keys.join(' '));
  assert.ok(keys.includes('proxmox.guest_status@worker-vm'));
  assert.ok(keys.includes('prometheus.host_health@pve-lab'));
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(calls.length <= 6);
});

test('toolDoc renders a tool description for the agent from the inventory', () => {
  const { toolDoc } = require('../lib/context.js');
  const d = toolDoc(inv, 'prometheus');
  assert.match(d, /host_health: CPU busy/);
  assert.match(d, /promql/);
  assert.ok(d.length < 4000, String(d.length));
});

test('context: what the alert names is a subject too, before the host it was filed under', () => {
  const c = buildContext(inv, { code: 'INC-0043', title: 'Public gateway slipping', category: 'other', severity: 'warning', hosts: ['iot-hub'], services: [],
    alerts: [{ name: 'kuma-monitor-uptime-24h-public-gateway', summary: '98.6% 24h uptime; wiki container up' }] });
  assert.deepEqual(c.subjects, ['gateway', 'wiki', 'iot-hub']);
  assert.equal(c.entities.find((e) => e.id === 'gateway').loki, '{container_name="gateway"}');
  // nothing named: the filed host stays the only subject
  assert.deepEqual(buildContext(inv, { title: 'CPU overheating', category: 'cpu', hosts: ['pve-lab'], services: [], alerts: [{ name: '', summary: 'k10temp 90 C' }] }).subjects, ['pve-lab']);
});

test('context: the internet line is a dependency of the gateway, with its own monitor', () => {
  const c = buildContext(inv, { title: 'Public gateway slipping', category: 'other', hosts: ['iot-hub'], services: [], alerts: [] });
  const net = c.entities.find((e) => e.id === 'internet');
  assert.deepEqual([net.role, net.kind, net.kuma], ['dependency', 'external', ['Internet check']]);
  assert.match(c.knowledge.internet, /Internet check/);
  assert.equal(inv.index.by_kuma['Internet check'], 'internet');
});
