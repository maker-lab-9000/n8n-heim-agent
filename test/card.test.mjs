import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { compileInventory } = require('../lib/inventory');
const { baseSource } = require('./helpers');
const { decodeCallback } = require('../lib/telegram');
const { renderCard, renderRecovered, renderEscalation, cardKeyboard, moreKeyboard, cardState } = require('../lib/card.js');

const invWith = (dash) => {
  const src = baseSource();
  src.global.telegram.dashboard_url = dash;
  return compileInventory(src).inventory;
};
const inv = invWith('https://grafana.example/d/x');
const NOW = '2026-12-16T10:04:00Z';
const alert = (o) => Object.assign({ fingerprint: 'pve|host_temp_max|k10temp', qid: 'host_temp_max', name: 'k10temp', status: 'firing', severity: 'critical',
  summary: 'Both sensors reached 90°C at 33% CPU load.', value: 90.4, unit: '°C', threshold: 90, op: '>', peak: null, generator_url: 'http://p/g?g0.expr=x' }, o);
const card = (o) => Object.assign({ id: 38, code: 'INC-0038', title: 'CPU overheating', severity: 'critical', status: 'open', mode: 'on_demand', hosts: ['pve-lab'], services: [],
  opened_at: '2026-12-16T09:57:00Z', recovered_at: null, telegram_message_id: 77, investigation: null, muted_until: null,
  alerts: [alert({}), alert({ fingerprint: 'pve|host_temp_max|it8772', name: 'it8772', value: 90.0 })] }, o);
const labels = (kb) => kb.inline_keyboard.flat().map((b) => b.text);
const preLines = (text) => [...text.matchAll(/<pre>([\s\S]*?)<\/pre>/g)].flatMap((m) => m[1].split('\n'));

test('renderCard: title, where and when, aligned values, one sentence, state line', () => {
  assert.equal(renderCard(inv, card(), NOW).text, [
    '🔴 <b>CPU overheating</b>',
    '<i>INC-0038 · pve-lab · 09:57</i>',
    '<pre>k10temp                       90.4°C',
    'it8772                        90.0°C',
    'Threshold                     90.0°C</pre>',
    'Both sensors reached 90°C at 33% CPU load.',
    '<i>Open · 2 alerts · Updated 10:04</i>',
  ].join('\n'));
});

test('renderCard: table rows fit 36 columns, 6 rows at most then "+N more"', () => {
  const many = card({ alerts: Array.from({ length: 9 }, (_, k) => alert({ fingerprint: `f${k}`, name: `a-very-long-sensor-name-number-${k}`, threshold: 80 + k })) });
  const lines = preLines(renderCard(inv, many, NOW).text);
  assert.ok(lines.every((l) => l.length <= 36), lines.join('\n'));
  assert.equal(lines.length, 7);
  assert.equal(lines[6].trim(), '+3 more');
});

test('renderCard: an alert without a value (Kuma) gives no table, the summary as the sentence', () => {
  const t = renderCard(inv, card({ alerts: [alert({ value: null, threshold: null, generator_url: null, summary: 'Scraper is down' })] }), NOW).text;
  assert.doesNotMatch(t, /<pre>/);
  assert.match(t, /\nScraper is down\n/);
  assert.match(t, /Open · 1 alert · Updated/);
});

test('renderCard: diagnosed shows the diagnosis and confidence; resolved gets ✅', () => {
  const d = card({ status: 'diagnosed', investigation: { status: 'done', summary: 'Fan curve stuck at minimum.', confidence: 'medium', page_key: 'k1' } });
  const t = renderCard(inv, d, NOW).text;
  assert.match(t, /\nFan curve stuck at minimum\.\n/);
  assert.match(t, /<i>Diagnosed · medium confidence · 2 alerts/);
  assert.match(renderCard(inv, card({ status: 'resolved' }), NOW).text, /^✅ <b>CPU overheating<\/b>/);
});

test('cardKeyboard per state', () => {
  assert.deepEqual(labels(cardKeyboard(inv, card(), 'open')), ['🔎 Investigate', 'Grafana ↗', '🔕 Mute 24h', 'More •••']);
  assert.deepEqual(labels(cardKeyboard(invWith('http://grafana.lan'), card(), 'open')), ['🔎 Investigate', '🔕 Mute 24h', 'More •••']);
  assert.deepEqual(labels(cardKeyboard(inv, card(), 'investigating')), ['Grafana ↗', '🔕 Mute 24h', 'More •••']);
  assert.deepEqual(labels(cardKeyboard(inv, card(), 'recovered')), ['📝 Add feedback', '✅ Close']);
  assert.deepEqual(labels(cardKeyboard(inv, card(), 'resolved')), ['↩ Reopen']);
  assert.deepEqual(labels(cardKeyboard(inv, card(), 'dismissed')), ['↩ Reopen']);
  const diag = cardKeyboard(inv, card({ investigation: { status: 'done', page_key: 'k1' } }), 'diagnosed');
  assert.deepEqual(labels(diag), ['🔬 Investigate deeper', '🔕 Mute 24h', 'More •••']);
});

test('cardState: investigation running -> investigating, done -> diagnosed, recovered and closed win', () => {
  assert.equal(cardState(card()), 'open');
  assert.equal(cardState(card({ investigation: { status: 'running' } })), 'investigating');
  assert.equal(cardState(card({ investigation: { status: 'done' } })), 'diagnosed');
  assert.equal(cardState(card({ status: 'recovered', investigation: { status: 'done' } })), 'recovered');
  assert.equal(cardState(card({ status: 'dismissed' })), 'dismissed');
});

test('moreKeyboard: Close, Dismiss, Resolve, Back', () => {
  const kb = moreKeyboard('INC-0038');
  assert.deepEqual(labels(kb), ['✅ Close', '✖ Dismiss', '📝 Resolve', '‹ Back']);
  assert.deepEqual(kb.inline_keyboard.flat().map((b) => decodeCallback(b.callback_data).action), ['cls', 'dis', 'res', 'bck']);
});

test('renderRecovered: peak, current, duration and the closing buttons', () => {
  const c = card({ status: 'recovered', recovered_at: '2026-12-16T11:40:00Z', alerts: [alert({ value: 64, peak: 90.4, value_at: '2026-12-16T11:40:05Z' })] });
  const r = renderRecovered(inv, c, '2026-12-16T11:40:00Z');
  assert.equal(r.text, [
    '🟢 <b>k10temp recovered</b>',
    '<i>INC-0038 · pve-lab · 11:40</i>',
    '<pre>Peak                          90.4°C',
    'Current                       64.0°C',
    'Duration                      1h 43m</pre>',
    'Returned below threshold.',
    '<i>Recovered · Awaiting closure</i>',
  ].join('\n'));
  assert.deepEqual(labels(r.reply_markup), ['📝 Add feedback', '✅ Close']);
});

test('renderRecovered: "<" rules show Lowest; no values leave only Duration', () => {
  const low = renderRecovered(inv, card({ alerts: [alert({ op: '<', value: 30, peak: 4, unit: '%', value_at: '2026-12-16T10:22:00Z' })] }), '2026-12-16T10:22:00Z').text;
  assert.match(low, /Lowest {26}4\.0%/);
  assert.match(low, /Returned above threshold\./);
  const none = renderRecovered(inv, card({ alerts: [alert({ value: null, peak: null })] }), '2026-12-16T10:22:00Z').text;
  assert.deepEqual(preLines(none), ['Duration                         25m']);
});

test('renderEscalation names the alert and its value', () => {
  assert.equal(renderEscalation(card(), alert({ value: 95 })), '⬆️ now critical · k10temp 95.0°C');
});

const { planCards } = require('../lib/card.js');
const { editFallbacks, cardIdRows } = require('../lib/telegram');

test('planCards: a new incident gets a notifying card', () => {
  const m = planCards(inv, [{ type: 'new', incident_id: 38 }], { 38: card({ telegram_message_id: null }) }, NOW);
  assert.deepEqual(m.map((x) => [x.method, x.kind, x.incident_id]), [['sendMessage', 'card', 38]]);
  assert.equal(m[0].payload.disable_notification, undefined);
  assert.match(m[0].payload.text, /CPU overheating/);
});

test('planCards: an update edits the stored card, silently, with a send fallback', () => {
  const m = planCards(inv, [{ type: 'update', incident_id: 38 }, { type: 'update', incident_id: 38 }], { 38: card() }, NOW);
  assert.equal(m.length, 1);
  assert.deepEqual([m[0].method, m[0].kind, m[0].payload.message_id, m[0].fallback_send], ['editMessageText', 'card_edit', 77, true]);
});

test('planCards: an update of a card that was never stored sends it', () => {
  const m = planCards(inv, [{ type: 'update', incident_id: 38 }], { 38: card({ telegram_message_id: null }) }, NOW);
  assert.deepEqual([m[0].method, m[0].kind], ['sendMessage', 'card']);
});

test('planCards: escalation edits the card and replies to it', () => {
  const c = card({ alerts: [alert({ value: 95 })] });
  const m = planCards(inv, [{ type: 'update', incident_id: 38 }, { type: 'escalated', incident_id: 38, fingerprint: c.alerts[0].fingerprint }], { 38: c }, NOW);
  assert.deepEqual(m.map((x) => x.kind), ['card_edit', 'escalation']);
  assert.equal(m[1].payload.reply_parameters.message_id, 77);
  assert.match(m[1].payload.text, /now critical · k10temp 95\.0°C/);
});

test('planCards: recovery edits the card and posts a silent recovery reply', () => {
  const c = card({ status: 'recovered', recovered_at: NOW, alerts: [alert({ value: 64, peak: 90.4 })] });
  const m = planCards(inv, [{ type: 'recovered', incident_id: 38 }], { 38: c }, NOW);
  assert.deepEqual(m.map((x) => x.kind), ['card_edit', 'recovered']);
  assert.equal(m[1].payload.disable_notification, true);
  assert.equal(m[1].payload.reply_parameters.message_id, 77);
  assert.match(m[1].payload.text, /Peak/);
});

test('planCards: an incident without card data is skipped', () => {
  assert.deepEqual(planCards(inv, [{ type: 'new', incident_id: 1 }], {}, NOW), []);
});

test('editFallbacks: a failed card edit is sent anew; "not modified" is fine; replies are not retried', () => {
  const messages = [
    { method: 'editMessageText', kind: 'card_edit', incident_id: 1, fallback_send: true, payload: { chat_id: 5, message_id: 7, text: 'a', parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } } },
    { method: 'editMessageText', kind: 'card_edit', incident_id: 2, fallback_send: true, payload: { chat_id: 5, message_id: 8, text: 'b' } },
    { method: 'editMessageText', kind: 'card_edit', incident_id: 3, fallback_send: false, payload: { chat_id: 5, message_id: 9, text: 'c' } },
  ];
  const results = [
    { ok: false, kind: 'card_edit', incident_id: 1, error: 'Bad Request: message to edit not found' },
    { ok: false, kind: 'card_edit', incident_id: 2, error: 'Bad Request: message is not modified: specified new message content is the same' },
    { ok: false, kind: 'card_edit', incident_id: 3, error: 'Bad Request: message to edit not found' },
  ];
  const re = editFallbacks(messages, results);
  assert.deepEqual(re, [{ method: 'sendMessage', kind: 'card', incident_id: 1, payload: { chat_id: 5, text: 'a', parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } } }]);
});

test('cardIdRows: stored ids come from sent cards only', () => {
  assert.deepEqual(cardIdRows([{ ok: true, kind: 'card', incident_id: 1, message_id: 9 }, { ok: true, kind: 'card_edit', incident_id: 2, message_id: 4 },
    { ok: false, kind: 'card', incident_id: 3 }, { ok: true, kind: 'reply', message_id: 5 }]), [{ id: 1, mid: 9 }]);
});

test('planCards: summary_only drops the escalation reply, the card is still edited', () => {
  const quiet = invWith('https://grafana.example/d/x');
  quiet.global.telegram.summary_only = true;
  const m = planCards(quiet, [{ type: 'update', incident_id: 38 }, { type: 'escalated', incident_id: 38 }], { 38: card() }, NOW);
  assert.deepEqual(m.map((x) => x.kind), ['card_edit']);
});

const { cardEdit } = require('../lib/card.js');
test('cardEdit: an edit of the stored card, or null without one', () => {
  const m = cardEdit(inv, card({ investigation: { status: 'running' } }), NOW, true);
  assert.deepEqual([m.method, m.kind, m.incident_id, m.fallback_send, m.payload.message_id, m.payload.chat_id], ['editMessageText', 'card_edit', 38, true, 77, 1]);
  assert.match(m.payload.text, /<i>Investigating · 2 alerts/);
  assert.equal(cardEdit(inv, card({ telegram_message_id: null }), NOW, true), null);
  assert.equal(cardEdit(inv, null, NOW, true), null);
});

test('renderRecovered: a value read while the alert still fired is not shown as Current', () => {
  const c = card({ status: 'recovered', recovered_at: '2026-12-16T11:40:00Z', alerts: [alert({ value: 67, peak: 90.4, value_at: '2026-12-16T11:10:00Z' })] });
  const lines = preLines(renderRecovered(inv, c, '2026-12-16T11:40:00Z').text);
  assert.deepEqual(lines.map((l) => l.split(/\s+/)[0]), ['Peak', 'Duration']);
});

test('planCards: an incident firing again edits the card and replies, notifying', () => {
  const m = planCards(inv, [{ type: 'update', incident_id: 38 }, { type: 'refiring', incident_id: 38, fingerprint: alert({}).fingerprint }], { 38: card() }, NOW);
  assert.deepEqual(m.map((x) => x.kind), ['card_edit', 'refiring']);
  assert.match(m[1].payload.text, /^🔁 firing again · k10temp 90\.4°C/);
  assert.equal(m[1].payload.disable_notification, undefined);
  assert.equal(m[1].payload.reply_parameters.message_id, 77);
});
