// The test model: /trends @name only. It never answers for another model, and its run leaves no trace.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInventory } from '../scripts/load.mjs';
import { renderWorkflow, loadSource } from '../scripts/build.mjs';
import { runCode, node } from './n8nsim.mjs';
const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const { investigatorRoute, choiceError, testModelError } = require('../lib/models.js');
const { analystStages } = require('../lib/trends.js');
const { compileInventory } = require('../lib/inventory.js');
const inv = structuredClone(loadInventory(path.join(root, 'inventory')).inventory);
inv.global.models.test = { lab: { base_url: 'http://192.0.2.9:1235/v1/', model: 'org/lab-35b', max_tokens: 9000, timeout_s: 600 } };
const none = structuredClone(inv);
delete none.global.models.test;
const load = async (i, f, id) => renderWorkflow(await loadSource(path.join(root, `workflows/${f}.mjs`), i), i, id).workflow;
const wf = await load(inv, '45-daily-trends', '45');
const to = (w, from, out = 0) => ((w.connections[from] || {}).main[out] || []).map((c) => c.node);
const GOOD = { overallHealth: 'warning', headline: 'h', executiveSummary: 'Swap is <old> pages.', findings: [], categories: {}, suggestions: [{ topic: 'Swap' }] };

async function run(start, http, w = wf) {
  const code = (nm) => node(w, nm).parameters.jsCode;
  const nodes = { Config: [{ json: { inventory: inv } }] };
  nodes.Start = await runCode(code('Start'), { nodes, input: [{ json: start }] });
  nodes.Aggregate = [{ json: { started_ms: Date.now() - 43000, payload: { generatedAt: '2026-12-27T00:00:00Z', windowDays: 3, counts: {}, categories: {} } } }];
  nodes.Prompt = [{ json: { system: 'SYS', user: 'USER', system_local: 'sys', user_local: 'user' } }];
  nodes['Test request'] = await runCode(code('Test request'), { nodes, input: nodes.Prompt });
  const msg = await runCode(code('Test message'), { nodes, input: [{ json: http }] });
  return { req: nodes['Test request'][0].json, message: msg[0].json.messages[0], start: nodes.Start[0].json };
}
const reply = (content, extra) => ({ statusCode: 200, data: JSON.stringify({ choices: [Object.assign({ message: { content }, finish_reason: 'stop' }, extra)] }) });

test('a test model is no choice, no fallback and no stage of the daily report', () => {
  const r = investigatorRoute(inv);
  assert.ok(![...r.choices, r.agentFallback, ...r.writer].includes('lab'));
  assert.ok(!analystStages(inv).some((s) => s.key === 'lab'));
  assert.match(choiceError(inv, 'lab'), /Unknown model @lab/);
  const src = (models) => ({ global: Object.assign({}, inv.global, { models: Object.assign({}, inv.global.models, models) }), entities: [], qids: inv.qids, policies: { rules: [] } });
  const errs = (models) => compileInventory(src(models)).errors.filter((e) => /models\.test/.test(e));
  assert.deepEqual(errs({}), []);
  assert.equal(errs({ test: { deepseek: inv.global.models.test.lab } }).length, 1);
  assert.equal(errs({ daily_analyst: { chain: ['deepseek', 'lab'] } }).length, 1);
  assert.equal(errs({ investigator: { choices: ['deepseek', 'lab'] } }).length, 1);
});

test('testModelError: an unknown name lists what there is', () => {
  assert.equal(testModelError(inv, 'lab'), null);
  assert.equal(testModelError(inv, 'gpt'), 'Unknown test model @gpt. Available: @lab.');
  assert.equal(testModelError(none, 'lab'), 'Unknown test model @lab. None is set up (models.test in global.yaml).');
});

test('HLA 45: the test branch ends in the message; without a test model there is none', async () => {
  assert.deepEqual([to(wf, 'Prompt'), to(wf, 'Test model?', 0), to(wf, 'Test model?', 1)], [['Test model?'], ['Analyst'], ['Test request']]);
  assert.deepEqual([to(wf, 'Test request'), to(wf, 'Ask test model'), to(wf, 'Test message')], [['Ask test model'], ['Test message'], ['Send']]);
  const w = await load(none, '45-daily-trends', '45');
  assert.deepEqual(to(w, 'Prompt'), ['Analyst']);
  assert.equal(w.nodes.some((x) => /test/i.test(x.name)), false);
});

test('Start: only a Telegram run can carry a test model', async () => {
  const go = async (j) => (await runCode(node(wf, 'Start').parameters.jsCode, { input: [{ json: j }] }))[0].json;
  assert.deepEqual(await go({ trigger: 'telegram', chat_id: '7', model: 'lab', focus: 'f' }), { chat_id: '7', trigger: 'telegram', model: 'lab', focus: 'f' });
  assert.equal((await go({ model: 'lab' })).model, null);
  assert.equal((await go({ trigger: 'telegram', chat_id: '7' })).model, null);
});

test('request: compact data by default, the focus after it; the answer is marked as a test', async () => {
  const start = { trigger: 'telegram', chat_id: '7', model: 'lab', focus: 'why does swap stay high' };
  const { req, message } = await run(start, reply('<think>x</think>' + JSON.stringify(GOOD)));
  assert.equal(req.url, 'http://192.0.2.9:1235/v1/chat/completions');
  assert.deepEqual([req.body.model, req.body.max_tokens, req.body.stream, req.body.messages[0]], ['org/lab-35b', 9000, false, { role: 'system', content: 'sys' }]);
  assert.match(req.body.messages[1].content, /^user\n\n\[OPERATOR REQUEST\]\nwhy does swap stay high\n/);
  assert.equal(message.payload.chat_id, '7');
  assert.match(message.payload.text, /^🧪 <b>Test · @lab<\/b> · lab-35b · 4\d s\n<i>why does swap stay high<\/i>\n\nSwap is &lt;old&gt; pages\.\n\n🟠 <b>Homelab health<\/b>/);
  assert.match(message.payload.text, /<b>Worth investigating<\/b>\n🔵 Swap/);
  assert.match(message.payload.text, /Not saved, no incidents\.<\/i>$/);
  assert.equal(message.payload.reply_markup, undefined);
  const list = await run(start, reply(JSON.stringify(Object.assign({}, GOOD, { executiveSummary: ['One.', 'Two, with a comma.'] }))));
  assert.match(list.message.payload.text, /<\/i>\n\nOne\.\nTwo, with a comma\.\n\n🟠/, 'an answer given as a list: one line each');
  const plain = await run({ trigger: 'telegram', chat_id: '7', model: 'lab' }, reply(JSON.stringify(GOOD)));
  assert.equal(plain.req.body.messages[1].content, 'user');
  assert.doesNotMatch(plain.message.payload.text, /Swap is/);
});

test('request: prompt: full sends all the data', async () => {
  const t = inv.global.models.test.lab;
  t.prompt = 'full';
  const { req } = await run({ trigger: 'telegram', chat_id: '7', model: 'lab' }, reply('{}'));
  delete t.prompt;
  assert.deepEqual(req.body.messages.map((m) => m.content), ['SYS', 'USER']);
});

test('failures are said plainly and no other model answers', async () => {
  const s = { trigger: 'telegram', chat_id: '7', model: 'lab' };
  const text = async (http) => (await run(s, http)).message.payload.text;
  assert.match(await text({ error: { message: 'connect ECONNREFUSED 192.0.2.9:1235' } }), /No answer: connect ECONNREFUSED[^\n]*\nIs the computer awake, its server open to the network and the model loaded\?/);
  assert.match(await text({ statusCode: 400, data: '{"error":{"message":"Failed to load model"}}' }), /No answer: HTTP 400: [^\n]*Failed to load model/);
  assert.match(await text(reply('', { finish_reason: 'length' })), /No answer: it used all 9000 output tokens/);
  assert.match(await text(reply('I think <b> all is fine')), /not the report format[^\n]*\n<pre>I think &lt;b&gt; all is fine<\/pre>/);
  assert.ok((await text(reply('x'.repeat(9000)))).length < 3500);
});

test('poller: /trends @lab asks that model and says so; an unknown name starts nothing', async () => {
  const w = await load(inv, '05-telegram-updates', '05');
  const go = async (i, act) => (await runCode(node(w, 'Actions').parameters.jsCode, { nodes: { Config: [{ json: { inventory: i } }], Route: [{ json: { actions: [{ chat_id: 7, user_id: 1, action: act }] } }] } })).map((x) => [x.json.type, x.json.route]);
  assert.deepEqual(await go(inv, { type: 'trends' }), [['trends', 4]]);
  assert.deepEqual(await go(inv, { type: 'trends', model: 'lab', prompt: 'x' }), [['trends', 4], ['trends_test', 0]]);
  assert.deepEqual(await go(inv, { type: 'trends', model: 'gpt' }), [['trends_unknown', 0]]);
  assert.deepEqual(await go(inv, { type: 'trends', model: 'deepseek' }), [['trends_unknown', 0]]);
  const v = node(w, 'Trends').parameters.workflowInputs.value;
  assert.deepEqual([v.model, v.focus], ['={{ $json.model || "" }}', '={{ $json.prompt || "" }}']);
});
