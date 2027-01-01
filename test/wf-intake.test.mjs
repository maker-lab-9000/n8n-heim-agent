import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadInventory } from '../scripts/load.mjs';
import { renderWorkflow, loadSource } from '../scripts/build.mjs';
import { runCode, node } from './n8nsim.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { encodeCallback } = require('../lib/telegram.js');
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv0 } = loadInventory(path.join(root, 'inventory'));
const inv = JSON.parse(JSON.stringify(inv0));
Object.assign(inv.global.telegram, { chat_id: 100, allowed_user_ids: [7] });
const load = async (f) => renderWorkflow(await loadSource(path.join(root, 'workflows', f), inv), inv, f).workflow;
const Config = [{ json: { inventory: inv } }];

test('alertmanager webhook -> incident manager -> one card with buttons', async () => {
  const w1 = await load('01-intake-alertmanager.mjs');
  const body = { receiver: 'n8n', alerts: [{ status: 'firing', labels: { alertname: 'HostDiskFull', qid: 'fs_used', instance: '192.0.2.43:9100', mountpoint: '/', device: 'sda1', severity: 'critical' }, annotations: { summary: 'web / 96% full' }, startsAt: '2026-12-07T09:00:00Z' }] };
  const norm = await runCode(node(w1, 'Normalize').parameters.jsCode, { nodes: { Config, Alertmanager: [{ json: { body } }] } });
  const alerts = norm[0].json.alerts;
  assert.equal(alerts[0].host, 'web');

  const w10 = await load('10-incident-manager.mjs');
  const c = (n) => node(w10, n).parameters.jsCode;
  const nodes = { Config, 'When called': [{ json: { alerts, source: 'alertmanager' } }], 'Load state': [{ json: { state: { incidents: [], alerts: {}, mutes: [] } } }] };
  nodes.Decide = await runCode(c('Decide'), { nodes, input: nodes['Load state'] });
  assert.equal(nodes.Decide[0].json.ops.incidents_new.length, 1);
  nodes.Apply = [{ json: { result: { refs: { new1: { id: 12, code: 'INC-0012' } } } } }];
  nodes['Plan notices'] = await runCode(c('Plan notices'), { nodes, input: nodes.Apply });
  const pn = nodes['Plan notices'][0].json;
  assert.deepEqual([pn.card_ids, pn.notices.map((x) => x.type)], [[12], ['new']]);
  assert.equal(nodes.Decide[0].json.ops.incidents_new[0].title, '/ filling');
  // no generatorURL in this payload: no Prometheus lookup, straight to the card
  assert.deepEqual(await runCode(c('Value targets'), { nodes, input: nodes['Plan notices'] }), [{ json: { skip: true } }]);
  const card = { id: 12, code: 'INC-0012', title: '/ filling', severity: 'critical', status: 'open', hosts: ['web'], services: [], opened_at: '2026-12-07T09:00:00Z',
    telegram_message_id: null, investigation: null, alerts: [{ fingerprint: alerts[0].fingerprint, name: 'sda1 /', severity: 'critical', status: 'firing', summary: 'web / 96% full' }] };
  const msgs = await runCode(c('Cards'), { nodes, input: [{ json: { cards: { 12: card } } }] });
  assert.deepEqual(msgs[0].json.messages.map((m) => [m.method, m.kind, m.incident_id]), [['sendMessage', 'card', 12]]);
  assert.match(msgs[0].json.messages[0].payload.text, /INC-0012/);
  assert.deepEqual(await runCode(c('Investigations'), { nodes }), []);
});

test('telegram poller: commands and buttons are routed; strangers ignored; bad token throws', async () => {
  const w = await load('05-telegram-updates.mjs');
  const c = (n) => node(w, n).parameters.jsCode;
  const upd = (id, text, from = 7) => ({ update_id: id, message: { message_id: id, from: { id: from }, chat: { id: 100 }, text } });
  const body = { ok: true, result: [upd(10, '/status'), upd(11, '/investigate wiki 2h'), upd(12, '/status', 9),
    { update_id: 13, callback_query: { id: 'cb', from: { id: 7 }, message: { message_id: 3, chat: { id: 100 } }, data: encodeCallback('inv', 'INC-0004') } },
    { update_id: 14, callback_query: { id: 'cb2', from: { id: 7 }, message: { message_id: 4, chat: { id: 100 } }, data: encodeCallback('fb', 'INC-0004', 'fp:no') } }] };
  const nodes = { Config };
  nodes['When called'] = [{ json: { data: JSON.stringify(body) } }];
  nodes.Route = await runCode(c('Route'), { nodes, input: Config });
  assert.equal(nodes.Route[0].json.next_offset, 15);
  const acts = (await runCode(c('Actions'), { nodes })).map((i) => i.json);
  assert.deepEqual(acts.map((a) => [a.type, a.route]), [['status', 0], ['investigate', 1], ['unauthorized', 0], ['choose_model', 0], ['feedback', 2]]);
  assert.equal(acts[1].range, '2h');
  assert.equal(acts[4].value, 'no');
  const fmt = await runCode(c('Format'), { nodes, input: [{ json: { a: acts[0], r: { incidents: [], firing: 0 } } }, { json: { a: acts[2], r: {} } }, { json: { a: acts[3], r: {} } }] });
  assert.deepEqual(fmt[0].json.messages.map((m) => m.method), ['sendMessage', 'answerCallbackQuery', 'sendMessage']);
  const route = (data) => runCode(c('Route'), { nodes: { Config, 'When called': [{ json: { data } }] }, input: Config });
  assert.deepEqual(await route('{"ok":true,"result":[]}'), []);
  assert.deepEqual(await route('<html>502 Bad Gateway</html>'), [], 'a network blip is silent');
  await assert.rejects(route('{"ok":false,"error_code":401,"description":"Unauthorized"}'), /rejected the bot token/);
});

// n8n stores a copy of the whole workflow with every run, also one it does not keep: 8,640 polls a day
// of the old 134 KB poller plus the 106 KB HLA 00 it called wore the disk.
test('telegram poller: stays small, does not load the config, and hands over only a reply that holds something', async () => {
  const w = await load('02-telegram-poller.mjs');
  assert.ok(JSON.stringify(w.nodes).length < 6000, `the poller is ${JSON.stringify(w.nodes).length} bytes`);
  assert.deepEqual(w.nodes.filter((x) => /executeWorkflow$/.test(x.type)).map((x) => x.name), ['Handle updates']);
  const evaluate = (expr, $json) => new Function('$json', `return ${/^=\{\{([\s\S]*)\}\}$/.exec(expr)[1]}`)($json);
  const out = (json) => evaluate(node(w, 'Any updates').parameters.output, json);
  assert.equal(out({ statusCode: 200, data: '{"ok":true,"result":[]}' }), 1, 'nothing new: stop');
  assert.equal(out({ error: { message: 'ETIMEDOUT' } }), 1, 'no reply at all: stop, silent');
  assert.equal(out({ statusCode: 200, data: '{"ok":true,"result":[{"update_id":10}]}' }), 0);
  assert.equal(out({ statusCode: 401, data: '{"ok":false,"error_code":401,"description":"Unauthorized"}' }), 0, 'HLA 05 reports a rejected token');
  assert.deepEqual(w.connections['Any updates'].main.map((o) => o.map((x) => x.node)), [['Handle updates']]);
  assert.match(node(w, 'getUpdates').parameters.jsonBody, /timeout: 6,/, 'HLA 05 needs time to save the offset before the next poll');
  const h = node(w, 'Handle updates').parameters;
  assert.equal(h.workflowId.value, '{{WF:05-telegram-updates}}');
  assert.equal(h.options.waitForSubWorkflow, false);
  assert.equal(evaluate(h.workflowInputs.value.data, { data: '{"ok":true}' }), '{"ok":true}');
  const w5 = await load('05-telegram-updates.mjs');
  assert.deepEqual(node(w5, 'When called').parameters.workflowInputs.values, [{ name: 'data' }]);
});

// n8n 2.43 HTTP Request (fullResponse + text) returns { data, headers, statusCode, statusMessage }: no `body`.
test('kuma poller reads the metrics text from `data`; no text = unreachable', async () => {
  const w = await load('04-kuma-poller.mjs');
  const code = node(w, 'Decide').parameters.jsCode;
  const nodes = { Config, 'Load state': [{ json: { value: {} } }] };
  const text = '# HELP monitor_status x\nmonitor_status{monitor_name="Resolver DNS (CT 412)",monitor_type="dns"} 1\n';
  const up = (await runCode(code, { nodes, input: [{ json: { statusCode: 200, statusMessage: 'OK', headers: {}, data: text } }] }))[0].json;
  assert.equal(up.state.reachable, true);
  const down = (await runCode(code, { nodes, input: [{ json: { statusCode: 401, statusMessage: 'Unauthorized', headers: {}, data: 'Unauthorized' } }] }))[0].json;
  assert.equal(down.state.reachable, false);
});

test('telegram send reads the Bot API reply from `data`, success and error', async () => {
  const w = await load('60-telegram-send.mjs');
  const code = node(w, 'Return').parameters.jsCode;
  const nodes = { Split: [{ json: { last: true, kind: 'card', incident: 'INC-0001', incident_id: 1 } }, { json: { last: true, kind: 'reply' } }] };
  const out = (await runCode(code, { nodes, input: [
    { json: { statusCode: 200, data: '{"ok":true,"result":{"message_id":55}}' } },
    { json: { statusCode: 400, data: '{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}' } }] }))[0].json;
  assert.deepEqual(out.results.map((r) => [r.ok, r.message_id, r.error]), [[true, 55, null], [false, null, 'Bad Request: chat not found']]);
  assert.equal(out.failed, 1);
});

test('telegram send: a chunked message fails if an earlier chunk failed; chunks go out one at a time', async () => {
  const w = await load('60-telegram-send.mjs');
  assert.equal(node(w, 'Bot API').parameters.options.batching.batch.batchSize, 1, 'parallel sends reorder the chunks in the chat');
  const code = node(w, 'Return').parameters.jsCode;
  const nodes = { Split: [{ json: { last: false, kind: 'report', incident_id: 20 } }, { json: { last: true, kind: 'report', incident_id: 20 } }, { json: { last: true, kind: 'reply' } }] };
  const out = (await runCode(code, { nodes, input: [
    { json: { statusCode: 400, data: '{"ok":false,"description":"Bad Request: can\'t parse entities"}' } },
    { json: { statusCode: 200, data: '{"ok":true,"result":{"message_id":213}}' } },
    { json: { statusCode: 200, data: '{"ok":true,"result":{"message_id":214}}' } }] }))[0].json;
  assert.deepEqual(out.results.map((r) => [r.ok, r.message_id, r.error]), [[false, 213, "chunk failed: Bad Request: can't parse entities"], [true, 214, null]]);
  assert.equal(out.failed, 1);
});

test('HLA 41: resolving through the dialog edits the incident card to Resolved', async () => {
  const w = await load('41-feedback.mjs');
  const card = { id: 3, code: 'INC-0003', title: 'Disk filling', severity: 'warning', status: 'resolved', hosts: ['web'], services: [], opened_at: '2026-12-07T09:00:00Z',
    telegram_message_id: 44, alerts: [], investigation: null };
  const nodes = { Config, Step: [{ json: { messages: [{ method: 'sendMessage', payload: { chat_id: 100, text: 'Saved.' } }], p: { save: { incident_id: 3 } } } }] };
  const out = await runCode(node(w, 'Messages').parameters.jsCode, { nodes, input: [{ json: { card } }] });
  assert.deepEqual(out[0].json.messages.map((m) => m.method), ['sendMessage', 'editMessageText']);
  assert.match(out[0].json.messages[1].payload.text, /^✅ <b>Disk filling<\/b>/);
  assert.deepEqual(w.connections.Save.main[0].map((c) => c.node), ['Card']);
});

test('telegram poller: Investigate and Dig deeper ask for the model when there is a choice, then run with it', async () => {
  const go = async (investigator, data, text) => {
    const i2 = JSON.parse(JSON.stringify(inv)); i2.global.models.investigator = investigator;
    const w = renderWorkflow(await loadSource(path.join(root, 'workflows/05-telegram-updates.mjs'), i2), i2, '05').workflow;
    const nodes = { Config: [{ json: { inventory: i2 } }] };
    const upd = text ? { update_id: 1, message: { message_id: 3, from: { id: 7 }, chat: { id: 100 }, text } }
      : { update_id: 1, callback_query: { id: 'cb', from: { id: 7 }, message: { message_id: 3, chat: { id: 100 } }, data } };
    nodes['When called'] = [{ json: { data: JSON.stringify({ ok: true, result: [upd] }) } }];
    nodes.Route = await runCode(node(w, 'Route').parameters.jsCode, { nodes, input: nodes.Config });
    return (await runCode(node(w, 'Actions').parameters.jsCode, { nodes })).map((i) => i.json);
  };
  const two = { choices: ['deepseek', 'mistral'], fallback: ['claude'] };
  assert.deepEqual((await go(two, 'deep|INC-0004|')).map((a) => [a.type, a.route, a.ref]), [['choose_deeper', 0, 'INC-0004']]);
  const run = await go(two, 'deep|INC-0004|mistral');
  assert.deepEqual(run.map((a) => [a.type, a.route, a.model]), [['investigate_deeper', 1, 'mistral'], ['ack', 0, undefined]]);
  assert.deepEqual(run[1].picked, { ref: 'INC-0004', model: 'mistral', deeper: true });
  assert.deepEqual((await go(two, 'inv|INC-0004|')).map((a) => [a.type, a.route, a.ref]), [['choose_model', 0, 'INC-0004']]);
  const first = await go(two, 'inv|INC-0004|mistral');
  assert.deepEqual(first.map((a) => [a.type, a.route, a.model]), [['investigate', 1, 'mistral'], ['ack', 0, undefined]]);
  assert.deepEqual(first[1].picked, { ref: 'INC-0004', model: 'mistral', deeper: false });
  assert.deepEqual((await go(two, null, '/investigate INC-0004')).map((a) => [a.type, a.route]), [['investigate', 1]], 'a typed command keeps the default: @model picks another');
  assert.deepEqual((await go({ choices: ['deepseek'] }, 'inv|INC-0004|')).map((a) => [a.type, a.route]), [['investigate', 1], ['ack', 0]], 'one model: starts at once');
  assert.deepEqual((await go({ choices: ['deepseek'] }, 'deep|INC-0004|')).map((a) => [a.type, a.route]), [['investigate_deeper', 1], ['ack', 0]], 'one model: starts at once');
});
