import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ruleQuery, isStateRule, seriesFor, formatAlertValue, peakQuery } = require('../lib/alertvalue.js');

const url = (expr) => `http://prom:9090/graph?g0.expr=${encodeURIComponent(expr)}&g0.tab=1`;

test('ruleQuery splits a trailing comparison into expr, op and threshold', () => {
  assert.deepEqual(ruleQuery(url('100 * (1 - a / b) > 90')), { expr: '100 * (1 - a / b)', op: '>', threshold: 90 });
});

test('ruleQuery keeps compound expressions whole, without a threshold', () => {
  assert.deepEqual(ruleQuery(url('(a > 1) and (b < 2)')), { expr: '(a > 1) and (b < 2)', op: null, threshold: null });
});

test('ruleQuery ignores comparison characters inside label matchers', () => {
  assert.deepEqual(ruleQuery(url('max(x{l=">5"}) >= 85.5')), { expr: 'max(x{l=">5"})', op: '>=', threshold: 85.5 });
});

test('ruleQuery returns null without a URL or without g0.expr', () => {
  assert.equal(ruleQuery(null), null);
  assert.equal(ruleQuery('http://prom:9090/graph?g0.tab=1'), null);
});

test('isStateRule recognises up/pve_up/probe_success == 0', () => {
  assert.equal(isStateRule(ruleQuery(url('up{job!~"a|b"} == 0'))), true);
  assert.equal(isStateRule(ruleQuery(url('x > 90'))), false);
});

test('isStateRule sees state metrics inside aggregations and range functions', () => {
  for (const e of ['max by (instance) (up{job="web"}) == 0', 'sum without(job)(probe_success) == 1', 'avg_over_time(up[5m]) == 0', 'min ( max(pve_up) ) == 0']) {
    assert.equal(isStateRule(ruleQuery(url(e))), true, e);
  }
  for (const e of ['max by (instance) (uptime_seconds) == 0', 'rate(up_total[5m]) == 0', 'up > 0.5', 'node_up == 0']) {
    assert.equal(isStateRule(ruleQuery(url(e))), false, e);
  }
});

test('isStateRule answers fast on an expression built to stall the regex (CodeQL js/redos)', () => {
  const t = Date.now();
  assert.equal(isStateRule({ expr: `${'aby('.repeat(40)}! `, op: '==', threshold: 0 }), false);
  assert.ok(Date.now() - t < 100, `took ${Date.now() - t} ms`);
});

test('seriesFor picks the series whose labels the alert carries', () => {
  const result = [{ metric: { instance: 'a', chip: 'k' }, value: [1, '90.4'] }, { metric: { instance: 'b' }, value: [1, '1'] }];
  assert.equal(seriesFor(result, { instance: 'a', chip: 'k', alertname: 'X' }), 90.4);
  assert.equal(seriesFor(result, { instance: 'z' }), null);
  assert.equal(seriesFor([{ metric: { instance: 'q' }, value: [1, '7'] }], { instance: 'other' }), null, 'another disk is not this one');
  assert.equal(seriesFor([{ metric: {}, value: [1, '7'] }], { instance: 'any' }), 7, 'a fully aggregated series belongs to every alert');
});

test('formatAlertValue: one decimal for °C and %, down/up for state rules, empty for null', () => {
  assert.equal(formatAlertValue(90.44, '°C'), '90.4°C');
  assert.equal(formatAlertValue(81.83, '%'), '81.8%');
  assert.equal(formatAlertValue(0, null, true), 'down');
  assert.equal(formatAlertValue(null, '%'), '');
});

test('peakQuery uses min_over_time for low-is-bad rules and at least 5 minutes', () => {
  assert.equal(peakQuery({ expr: 'x', op: '<' }, '2026-12-16T10:00:00Z', '2026-12-16T10:02:00Z'), 'min_over_time((x)[5m:1m])');
  assert.equal(peakQuery({ expr: 'x', op: '>' }, '2026-12-16T10:00:00Z', '2026-12-16T11:43:00Z'), 'max_over_time((x)[103m:1m])');
});

const FIX = new URL('./fixtures/alert-rules.json', import.meta.url);
test('every real alert rule parses, and split thresholds round-trip', { skip: !fs.existsSync(FIX) }, (t) => {
  const rules = JSON.parse(fs.readFileSync(FIX, 'utf8'));
  let n = 0;
  for (const r of rules) {
    const q = ruleQuery(url(r.expr));
    assert.ok(q, r.alert);
    if (q.threshold === null) continue;
    n++;
    assert.deepEqual(ruleQuery(url(`${q.expr} ${q.op} ${q.threshold}`)), q, r.alert);
  }
  t.diagnostic(`${n} of ${rules.length} rules have a threshold`);
});

test('ruleQuery works without the URL global (n8n Code-node sandbox) and decodes "+" as a space', async () => {
  const vm = await import('node:vm');
  const src = fs.readFileSync(new URL('../lib/alertvalue.js', import.meta.url), 'utf8').replace(/^.*@node-only.*$/gm, '');
  const q = vm.runInNewContext(`${src}\nruleQuery('http://p/graph?g0.expr=up+%3D%3D+0&g0.tab=1')`, { fmtValue: () => '' });
  assert.deepEqual(JSON.parse(JSON.stringify(q)), { expr: 'up', op: '==', threshold: 0 });
});

test('ruleQuery: a "< 0" forecast (predict_linear) gets no threshold, its value is not the alert unit', () => {
  assert.deepEqual(ruleQuery(url('predict_linear(node_filesystem_avail_bytes[6h], 24*3600) < 0')),
    { expr: 'predict_linear(node_filesystem_avail_bytes[6h], 24*3600) < 0', op: null, threshold: null, forecast: true });
});
