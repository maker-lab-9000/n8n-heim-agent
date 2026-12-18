// HLA 10 (cards with Prometheus values) and HLA 60 (edit fallback, card ids), node by node.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadInventory } from '../scripts/load.mjs';
import { renderWorkflow, loadSource } from '../scripts/build.mjs';
import { runCode, node } from './n8nsim.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { inventory: inv0 } = loadInventory(path.join(root, 'inventory'));
const inv = JSON.parse(JSON.stringify(inv0));
Object.assign(inv.global.telegram, { chat_id: 100, allowed_user_ids: [7] });
const host = inv.global.environment.hypervisor;
const load = async (f) => renderWorkflow(await loadSource(path.join(root, 'workflows', f), inv), inv, f).workflow;
const Config = [{ json: { inventory: inv } }];
const NOW = new Date().toISOString();
const gurl = (expr) => `http://prom:9090/graph?g0.expr=${encodeURIComponent(expr)}&g0.tab=1`;

const alert = (o) => Object.assign({ fingerprint: `${host}|host_temp_max|k10temp`, host, qid: 'host_temp_max', name: 'k10temp', category: 'temperature', severity: 'critical',
  status: 'firing', source: 'alertmanager', alertname: 'HostTempHigh', summary: 'CPU 90°C', labels: { chip: 'k10temp', instance: 'x:9100' }, starts_at: NOW,
  generator_url: gurl('max by (chip, instance) (node_hwmon_temp_celsius) > 90') }, o);
const cardOf = (o) => Object.assign({ id: 12, code: 'INC-0012', title: 'CPU overheating', severity: 'critical', status: 'open', hosts: [host], services: [],
  opened_at: NOW, telegram_message_id: null, investigation: null, alerts: [Object.assign(alert({}), { value: 90.4, unit: '°C', threshold: 90, op: '>' })] }, o);

/** Runs HLA 10 from Decide to Cards. prom(i, req) answers each Prometheus request. */
async function run10({ alerts, state, refs = { new1: { id: 12, code: 'INC-0012' } }, prom, cards }) {
  const w = await load('10-incident-manager.mjs');
  const c = (n) => node(w, n).parameters.jsCode;
  const nodes = { Config, 'When called': [{ json: { alerts, source: 'alertmanager' } }], 'Load state': [{ json: { state: state || { incidents: [], alerts: {}, mutes: [] } } }] };
  nodes.Decide = await runCode(c('Decide'), { nodes, input: nodes['Load state'] });
  nodes.Apply = [{ json: { result: { refs } } }];
  nodes['Plan notices'] = await runCode(c('Plan notices'), { nodes, input: nodes.Apply });
  nodes['Value targets'] = await runCode(c('Value targets'), { nodes, input: nodes['Plan notices'] });
  const targets = nodes['Value targets'].map((i) => i.json);
  let values = null;
  if (targets.length && !targets[0].skip) {
    const answers = targets.map((t, i) => ({ json: prom ? prom(i, t) : { statusCode: 200, data: JSON.stringify({ status: 'success', data: { result: [] } }) } }));
    values = (await runCode(c('Store values'), { nodes, input: answers }))[0].json.rows;
  }
  nodes['Load cards'] = [{ json: { cards: cards || {} } }];
  const out = await runCode(c('Cards'), { nodes, input: nodes['Load cards'] });
  return { decide: nodes.Decide[0].json, plan: nodes['Plan notices'][0].json, targets, values, messages: out.length ? out[0].json.messages : [] };
}

const ok = (v) => ({ statusCode: 200, data: JSON.stringify({ status: 'success', data: { resultType: 'vector', result: [{ metric: { chip: 'k10temp', instance: 'x:9100' }, value: [1, String(v)] }] } }) });

test('HLA 10: a new alert opens an incident with its qid title and one notifying card', async () => {
  const r = await run10({ alerts: [alert({})], prom: (i) => ok(i % 2 ? 95 : 90.4), cards: { 12: cardOf({}) } });
  assert.equal(r.decide.ops.incidents_new[0].title, 'CPU overheating');
  assert.deepEqual(r.plan.card_ids, [12]);
  assert.deepEqual(r.targets.map((t) => [t.kind, t.qs.query.startsWith('max_over_time(') || t.qs.query === 'max by (chip, instance) (node_hwmon_temp_celsius)']), [['current', true], ['peak', true]]);
  assert.deepEqual(r.values, [{ fingerprint: alert({}).fingerprint, value: 90.4, peak: 95, threshold: 90, op: '>', unit: '°C' }]);
  assert.deepEqual(r.messages.map((m) => [m.method, m.kind, m.incident_id]), [['sendMessage', 'card', 12]]);
  assert.match(r.messages[0].payload.text, /90\.4°C/);
});

test('HLA 10: an alert joining an incident with a stored card edits it, no new message', async () => {
  const state = { incidents: [{ id: 12, code: 'INC-0012', status: 'open', category: 'temperature', hosts: [host], services: [], severity: 'critical', mode: 'on_demand',
    fingerprints: [alert({}).fingerprint], opened_at: NOW, last_alert_at: NOW }], alerts: { [alert({}).fingerprint]: { status: 'firing', incident_id: 12, severity: 'critical' } }, mutes: [] };
  const second = alert({ fingerprint: `${host}|host_temp_max|it8772`, name: 'it8772', labels: { chip: 'it8772', instance: 'x:9100' } });
  const r = await run10({ alerts: [second], state, refs: {}, cards: { 12: cardOf({ telegram_message_id: 77 }) } });
  assert.deepEqual(r.messages.map((m) => [m.method, m.kind, m.payload.message_id]), [['editMessageText', 'card_edit', 77]]);
});

test('HLA 10: Prometheus down -> the card still goes out, values unknown', async () => {
  const r = await run10({ alerts: [alert({})], prom: () => ({ statusCode: 500, data: 'boom' }), cards: { 12: cardOf({ alerts: [alert({})] }) } });
  assert.deepEqual(r.values.map((v) => ['value' in v, 'peak' in v]), [[false, false]], 'no answer: keep what is stored');
  assert.equal(r.messages.length, 1);
  assert.doesNotMatch(r.messages[0].payload.text, /<pre>/);
});

test('HLA 10: alerts without a generatorURL need no lookup', async () => {
  const r = await run10({ alerts: [alert({ generator_url: null })], cards: { 12: cardOf({}) } });
  assert.deepEqual(r.targets, [{ skip: true }]);
  assert.equal(r.messages.length, 1);
});

test('HLA 10: at most 10 alerts are looked up per batch', async () => {
  const many = Array.from({ length: 12 }, (_, k) => alert({ fingerprint: `${host}|host_temp_max|s${k}`, name: `s${k}` }));
  const r = await run10({ alerts: many, cards: { 12: cardOf({}) } });
  assert.equal(r.targets.length, 20);
});

test('HLA 10: the last alert resolving edits the card and posts the recovery reply', async () => {
  const fp = alert({}).fingerprint;
  const state = { incidents: [{ id: 12, code: 'INC-0012', status: 'open', category: 'temperature', hosts: [host], services: [], severity: 'critical', mode: 'on_demand',
    fingerprints: [fp], opened_at: NOW, last_alert_at: NOW }], alerts: { [fp]: { status: 'firing', incident_id: 12, severity: 'critical' } }, mutes: [] };
  const card = cardOf({ status: 'recovered', recovered_at: NOW, telegram_message_id: 77, alerts: [Object.assign(alert({ status: 'resolved' }), { value: 64, peak: 90.4, unit: '°C', threshold: 90, op: '>' })] });
  const r = await run10({ alerts: [alert({ status: 'resolved' })], state, refs: {}, prom: (i) => ok(i % 2 ? 90.4 : 64), cards: { 12: card } });
  assert.equal(r.targets.length, 2, 'the resolved alert is looked up for Current');
  assert.deepEqual(r.messages.map((m) => m.kind), ['card_edit', 'recovered']);
  assert.match(r.messages[1].payload.text, /Peak {26}90\.4°C/);
});

test('HLA 60: a failed card edit is resent as a new card and its id stored; "not modified" is no failure', async () => {
  const w = await load('60-telegram-send.mjs');
  const c = (n) => node(w, n).parameters.jsCode;
  const messages = [
    { method: 'editMessageText', kind: 'card_edit', incident_id: 12, fallback_send: true, payload: { chat_id: 100, message_id: 77, text: 'card', parse_mode: 'HTML' } },
    { method: 'editMessageText', kind: 'card_edit', incident_id: 13, fallback_send: true, payload: { chat_id: 100, message_id: 78, text: 'same' } }];
  const nodes = { 'When called': [{ json: { messages } }] };
  nodes.Return = [{ json: { results: [{ ok: false, kind: 'card_edit', incident_id: 12, error: 'Bad Request: message to edit not found' },
    { ok: false, kind: 'card_edit', incident_id: 13, error: 'Bad Request: message is not modified' }], failed: 2 } }];
  nodes.Fallback = await runCode(c('Fallback'), { nodes, input: nodes.Return });
  assert.deepEqual(nodes.Fallback.map((i) => [i.json.method, i.json.kind, i.json.incident_id, i.json.payload.message_id]), [['sendMessage', 'card', 12, undefined]]);
  nodes.Resent = await runCode(c('Resent'), { nodes, input: [{ json: { statusCode: 200, data: '{"ok":true,"result":{"message_id":91}}' } }] });
  const ids = (await runCode(c('Card ids'), { nodes }))[0].json;
  assert.deepEqual(ids.rows, [{ id: 12, mid: 91 }]);
  assert.equal(ids.failed, 0);
});

test('HLA 60: nothing to resend -> one skip item; sent cards still store their ids', async () => {
  const w = await load('60-telegram-send.mjs');
  const c = (n) => node(w, n).parameters.jsCode;
  const nodes = { 'When called': [{ json: { messages: [{ method: 'sendMessage', kind: 'card', incident_id: 12, payload: {} }] } }],
    Return: [{ json: { results: [{ ok: true, kind: 'card', incident_id: 12, message_id: 55 }], failed: 0 } }] };
  assert.deepEqual(await runCode(c('Fallback'), { nodes, input: nodes.Return }), [{ json: { skip: true } }]);
  const ids = (await runCode(c('Card ids'), { nodes }))[0].json;
  assert.deepEqual([ids.rows, ids.failed], [[{ id: 12, mid: 55 }], 0]);
});

test('HLA 10: an answer without the series clears the value (the rule no longer matches)', async () => {
  const r = await run10({ alerts: [alert({})], cards: { 12: cardOf({}) } });
  assert.deepEqual(r.values.map((v) => [v.value, v.peak]), [[null, null]]);
});
