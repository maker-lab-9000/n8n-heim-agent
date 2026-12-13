import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInventory } from '../scripts/load.mjs';
const require = createRequire(import.meta.url);
const u = require('../lib/usage.js');
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
const fixture = (f) => JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/executions', f), 'utf8'));

test('usageFromExecution: a synthetic investigation, 8 DeepSeek calls summed, DeepSeek answered', () => {
  const x = u.usageFromExecution(inv, fixture('investigation.json'), 'investigator');
  assert.equal(x.execution_id, 802);
  assert.equal(x.investigation_id, 5);
  assert.equal(x.answered_model, 'deepseek/deepseek-v4-flash-0731');
  assert.equal(x.written_without_tools, false);
  assert.equal(x.rows.length, 1, 'only nodes that ran');
  const r = x.rows[0];
  assert.deepEqual([r.node, r.provider, r.calls, r.ok], ['DeepSeek', 'deepseek', 8, true]);
  assert.ok(r.input_tokens > 50000 && r.output_tokens > 1000, JSON.stringify(r));
  const p = inv.global.models.providers.deepseek;
  assert.equal(r.cost, Math.round((r.input_tokens * p.price_in + r.output_tokens * p.price_out) / 1e6 * 10000) / 10000);
});

test('usageFromExecution: a synthetic daily report carries its trend run', () => {
  const x = u.usageFromExecution(inv, fixture('daily.json'), 'daily_analyst');
  assert.equal(x.trend_run_id > 0, true);
  assert.equal(x.investigation_id, null);
  assert.equal(x.answered_model, 'deepseek/deepseek-v4-flash-0731');
  assert.equal(x.rows[0].calls, 1);
});

test('usageFromExecution: an empty answer is not the answer; the writer answering is flagged; failed nodes count', () => {
  const gen = (text, t, inT, outT) => ({ startTime: t, executionTime: 100, data: { ai_languageModel: [[{ json: { response: { generations: [[{ text }]] }, tokenUsage: { promptTokens: inT, completionTokens: outT } } }]] } });
  const exec = { id: '9', startedAt: '2026-12-11T00:00:00Z', workflowData: { nodes: [
    { name: 'DeepSeek', type: '@n8n/n8n-nodes-langchain.lmChatOpenRouter', parameters: { model: 'deepseek/deepseek-v4-flash-0731' } },
    { name: 'Claude', type: '@n8n/n8n-nodes-langchain.lmChatAnthropic', parameters: { model: { __rl: true, value: 'claude-sonnet-5-5' } } },
    { name: 'DeepSeek (writer)', type: '@n8n/n8n-nodes-langchain.lmChatOpenRouter', parameters: { model: 'deepseek/deepseek-v4-flash-0731' } }] },
  data: { resultData: { runData: {
    DeepSeek: [gen('', 1, 100, 8192)],
    Claude: [{ startTime: 2, executionTime: 50, error: { message: 'Bad request' }, data: {} }],
    'DeepSeek (writer)': [gen('## Summary\nok', 3, 200, 300)],
    Start: [{ data: { main: [[{ json: { r: { investigation_id: 7 } } }]] } }] } } } };
  const x = u.usageFromExecution(inv, exec, 'investigator');
  assert.equal(x.answered_model, 'deepseek/deepseek-v4-flash-0731');
  assert.equal(x.written_without_tools, true);
  const by = Object.fromEntries(x.rows.map((r) => [r.node, r]));
  assert.deepEqual([by.Claude.ok, by.Claude.calls, by.Claude.input_tokens, by.Claude.provider], [false, 1, 0, 'claude']);
  assert.equal(by.DeepSeek.output_tokens, 8192);
});

test('pickExecutions: newer than the watermark, oldest first, never past a running one, capped', () => {
  const lists = [
    { key: '20', task: 'investigator', data: [{ id: '15', status: 'running' }, { id: '14', status: 'success', stoppedAt: 'x' }, { id: '12', status: 'error', stoppedAt: 'x' }, { id: '10', status: 'success', stoppedAt: 'x' }] },
    { key: '45', task: 'daily_analyst', data: [{ id: '13', status: 'success', stoppedAt: 'x' }, { id: '11', status: 'success', stoppedAt: 'x' }] }];
  assert.deepEqual(u.pickExecutions(lists, { 20: 10 }, 10).map((p) => [p.key, p.id]), [['45', 11], ['20', 12], ['45', 13], ['20', 14]]);
  assert.deepEqual(u.pickExecutions(lists, { 20: 10 }, 2).map((p) => p.id), [11, 12]);
  const stuck = [{ key: '20', task: 'investigator', data: [{ id: '16', status: 'success', stoppedAt: 'x' }, { id: '15', status: 'running' }] }];
  assert.deepEqual(u.pickExecutions(stuck, { 20: 14 }, 10), []);
});

test('nextWatermark: advances per workflow up to the first read that failed', () => {
  const picked = [{ key: '20', id: 12 }, { key: '20', id: 14 }, { key: '20', id: 16 }, { key: '45', id: 13 }];
  assert.deepEqual(u.nextWatermark({ 20: 10, 45: 11 }, picked, { 12: true, 14: false, 16: true, 13: true }), { 20: 12, 45: 13 });
});
