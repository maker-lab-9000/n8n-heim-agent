'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compileInventory } = require('../lib/inventory');
const { renderNotices, fmtTime } = require('../lib/notify');
const { decodeCallback } = require('../lib/telegram');
const { baseSource } = require('./helpers');
const inv = compileInventory(baseSource()).inventory;
inv.global.environment.timezone = 'Europe/Paris';
inv.global.telegram.chat_id = 42;
const NOW = '2026-12-07T10:00:00.000Z';
const incidents = { new1: { code: 'INC-0007', title: 'CPU <busy> (vm1)', severity: 'critical', category: 'cpu', hosts: ['vm1'], services: ['app'], mode: 'on_demand', opened_at: NOW },
  5: { code: 'INC-0005', title: 'Disk full', severity: 'warning', category: 'disk', hosts: ['vm1'], services: [], mode: 'automatic', opened_at: '2026-12-07T09:37:00Z' } };
const alerts = { 'vm1|cpu_busy|': { summary: 'CPU 97% for 10m', severity: 'critical', host: 'vm1' } };

test('opened on_demand: HTML-escaped card with investigate/mute/dismiss buttons', () => {
  const [m] = renderNotices(inv, [{ type: 'opened', incident: 'new1', fingerprint: 'vm1|cpu_busy|', mode: 'on_demand' }], { incidents, alerts, now: NOW });
  assert.equal(m.method, 'sendMessage');
  assert.equal(m.payload.chat_id, 42);
  assert.equal(m.payload.parse_mode, 'HTML');
  assert.match(m.payload.text, /🔴 <b>INC-0007<\/b> CPU &lt;busy&gt; \(vm1\)/);
  assert.match(m.payload.text, /vm1 · app/);
  assert.match(m.payload.text, /11:00/);
  assert.match(m.payload.text, /CPU 97% for 10m/);
  assert.deepEqual(decodeCallback(m.payload.reply_markup.inline_keyboard[0][0].callback_data).action, 'inv');
  assert.deepEqual([m.kind, m.incident], ['card', 'new1']);
});

test('opened automatic: says it is investigating, mute or close', () => {
  const [m] = renderNotices(inv, [{ type: 'opened', incident: 5, mode: 'automatic' }], { incidents, alerts, now: NOW });
  assert.match(m.payload.text, /Investigating automatically/);
  assert.deepEqual(m.payload.reply_markup.inline_keyboard[0].map((b) => decodeCallback(b.callback_data).action), ['mute', 'cls']);
});

test('joined is silent; recovered offers resolve with duration', () => {
  const ms = renderNotices(inv, [{ type: 'joined', incident: 5, fingerprint: 'vm1|cpu_busy|', reason: 'both on vm1' }, { type: 'recovered', incident: 5 }], { incidents, alerts, now: NOW });
  assert.equal(ms[0].payload.disable_notification, true);
  assert.match(ms[0].payload.text, /INC-0005.*CPU 97%.*both on vm1/s);
  assert.match(ms[1].payload.text, /✅ <b>INC-0005<\/b> recovered after 23 min/);
  assert.deepEqual(ms[1].payload.reply_markup.inline_keyboard[0].map((b) => decodeCallback(b.callback_data).action), ['res', 'cls']);
});

test('summary_only suppresses joined/escalated noise', () => {
  const i2 = JSON.parse(JSON.stringify(inv)); i2.global.telegram.summary_only = true;
  assert.equal(renderNotices(i2, [{ type: 'joined', incident: 5, fingerprint: 'vm1|cpu_busy|' }], { incidents, alerts, now: NOW }).length, 0);
});

test('fmtTime uses the inventory timezone', () => {
  assert.equal(fmtTime(NOW, 'Europe/Paris'), '11:00');
  assert.equal(fmtTime('2026-12-05T10:00:00Z', 'UTC', NOW), 'Dec 5 10:00');
});
