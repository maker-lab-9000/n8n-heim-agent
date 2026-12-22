'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const s = require('../lib/summarize');

const T0 = 1765100000;
const series = (vals, metric = { instance: 'a' }) => ({ metric, values: vals.map((v, i) => [T0 + i * 60, String(v)]) });

test('seriesStats: current/avg/min/max and trend', () => {
  const st = s.seriesStats(series([1, 1, 1, 1, 2, 3, 4, 5]).values);
  assert.equal(st.current, 5);
  assert.equal(st.min, 1);
  assert.equal(st.max, 5);
  assert.equal(st.avg, 2.25);
  assert.equal(st.trend, 'rising');
  assert.equal(s.seriesStats(series([5, 5, 5, 5]).values).trend, 'stable');
  assert.equal(s.seriesStats(series([9, 8, 3, 1]).values).trend, 'falling');
  assert.equal(s.seriesStats(series([1, 1, 1, 50, 1, 1, 1, 1]).values).trend, 'spike');
});

test('seriesStats: onset = first point clearly above the early level', () => {
  const st = s.seriesStats(series([8, 8, 9, 8, 8, 120, 180, 184]).values);
  assert.equal(st.onset, new Date((T0 + 5 * 60) * 1000).toISOString().slice(0, 19) + 'Z');
  assert.equal(s.seriesStats(series([5, 5, 5, 5]).values).onset, null);
});

test('seriesStats ignores NaN samples and handles empty input', () => {
  assert.equal(s.seriesStats([[T0, 'NaN'], [T0 + 60, '2']]).current, 2);
  assert.equal(s.seriesStats([]), null);
});

test('summarizeMatrix caps series and attaches baselines by label signature', () => {
  const data = { status: 'success', data: { resultType: 'matrix', result: [series([1, 2], { instance: 'a', device: 'x' }), series([3, 4], { instance: 'a', device: 'y' })] } };
  const base = { status: 'success', data: { resultType: 'vector', result: [{ metric: { instance: 'a', device: 'x' }, value: [T0, '1.5'] }] } };
  const out = s.summarizeMatrix(data, base, 1);
  assert.equal(out.series.length, 1);
  assert.equal(out.series[0].baseline_24h, 1.5);
  assert.equal(out.omitted, 1);
});

test('summarizeVector prunes cadvisor noise labels and rounds', () => {
  const v = { status: 'success', data: { resultType: 'vector', result: [{ metric: { name: 'n8n', image: 'x', id: '/docker/abc', container_label_foo: 'z' }, value: [T0, '0.123456'] }] } };
  assert.deepEqual(s.summarizeVector(v, 10).series, [{ labels: { name: 'n8n' }, value: 0.123 }]);
});

test('compactStreams groups repeats by shape and counts them', () => {
  const ns = (sec) => String(sec * 1e9);
  const streams = [{ stream: { host: 'worker-vm', container_name: 'wiki' }, values: [
    [ns(T0 + 30), 'Database connection timeout after 5000ms (attempt 12)'],
    [ns(T0 + 20), 'Database connection timeout after 5000ms (attempt 11)'],
    [ns(T0 + 10), '\x1b[31mDatabase connection timeout after 5000ms (attempt 10)\x1b[0m'],
    [ns(T0), 'worker started'],
  ] }];
  const out = s.compactStreams(streams, 10);
  assert.equal(out.raw_lines, 4);
  assert.equal(out.patterns.length, 2);
  assert.equal(out.patterns[0].count, 3);
  assert.equal(out.patterns[0].source, 'worker-vm/wiki');
  assert.match(out.patterns[0].example, /^Database connection timeout/);
  assert.ok(out.patterns[0].first_seen < out.patterns[0].last_seen);
});

test('parseKumaMetrics reads monitor_status lines', () => {
  const text = [
    '# HELP monitor_status Monitor Status (1 = UP, 0= DOWN, 2= PENDING, 3= MAINTENANCE)',
    'monitor_status{monitor_name="Resolver DNS (CT 412)",monitor_type="dns",monitor_url="https://",monitor_hostname="192.0.2.42",monitor_port="53"} 1',
    'monitor_status{monitor_name="Wiki",monitor_type="http",monitor_url="http://192.0.2.24:8000",monitor_hostname="null",monitor_port="null"} 0',
    'monitor_response_time{monitor_name="Wiki",monitor_type="http",monitor_url="http://192.0.2.24:8000",monitor_hostname="null",monitor_port="null"} 1234',
    'monitor_cert_days_remaining{monitor_name="Wiki",monitor_type="http",monitor_url="x",monitor_hostname="null",monitor_port="null"} 20',
  ].join('\n');
  const m = s.parseKumaMetrics(text);
  assert.equal(m.length, 2);
  const p = m.find((x) => x.name === 'Wiki');
  assert.deepEqual([p.status, p.status_text, p.response_ms, p.cert_days, p.type], [0, 'down', 1234, 20, 'http']);
  assert.equal(p.hostname, '');
});

test('clip keeps JSON under the budget with a marker', () => {
  const out = s.clip('x'.repeat(100), 20);
  assert.equal(out.length <= 40, true);
  assert.match(out, /truncated/);
});

test('a spike says when it peaked', () => {
  const st = s.seriesStats([1, 1, 1, 50, 1, 1, 1, 1].map((v, i) => [1000 + i * 60, String(v)]));
  assert.equal(st.trend, 'spike');
  assert.equal(st.max_at, '1970-01-01T00:19:40Z');
  assert.equal(s.seriesStats([[1, '1'], [2, '1'], [3, '1'], [4, '1']]).max_at, undefined);
});
