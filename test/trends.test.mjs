import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInventory } from '../scripts/load.mjs';
const require = createRequire(import.meta.url);
const t = require('../lib/trends.js');
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));
const NOW = '2026-12-07T06:00:00.000Z';

test('dailyRequests: one query_range per catalog query over the window', () => {
  const r = t.dailyRequests(inv, NOW);
  assert.equal(r.length, inv.queries.queries.length);
  assert.equal(r[0].url, 'http://192.0.2.24:9090/api/v1/query_range');
  assert.equal(r[0].qs.end - r[0].qs.start, 7 * 86400, 'fetched for the 7-day sparklines');
  assert.equal(r[0].qs.step, '3h');
  assert.equal(r[0].query.qid, 'cpu_busy');
});

test('parseAnalysis tolerates fences and chatter; rejects garbage', () => {
  const good = { overallHealth: 'warning', headline: 'Disk filling', executiveSummary: 'x', categories: {}, findings: [{ severity: 'warning', host: 'web', metric: 'fs', trend: 'rising', summary: 's', detail: 'd', recommendation: 'r' }], watchlist: [] };
  assert.equal(t.parseAnalysis('Sure!\n```json\n' + JSON.stringify(good) + '\n```').analysis.headline, 'Disk filling');
  assert.equal(t.parseAnalysis('<think>hmm {not json}</think>' + JSON.stringify(good)).ok, true);
  assert.equal(t.parseAnalysis('no json here').ok, false);
  assert.equal(t.parseAnalysis('{"headline": 1}').ok, false);
});

test('fallbackAnalysis summarizes the computed flags', () => {
  const payload = { overall: 'critical', counts: { crit: 1, warn: 1, naQueries: 2 }, topAlerts: [
    { sev: 'crit', host: 'web', label: 'FS used', name: '/', current: 97, unit: '%', changePct: 4 }, { sev: 'warn', host: 'pve-lab', label: 'Temp', name: 'cpu', current: 81, unit: '°C', changePct: 0 }] };
  const a = t.fallbackAnalysis(payload, 'models unavailable');
  assert.equal(a.overallHealth, 'critical');
  assert.equal(a.findings.length, 2);
  assert.match(a.findings[0].summary, /FS used \/ at 97%/);
  assert.match(a.executiveSummary, /models unavailable/);
});

test('trendAlerts: warning+ findings fire, info is ignored, vanished findings resolve', () => {
  const f = [{ severity: 'warning', host: 'web', metric: 'Filesystem used /', trend: 'rising', summary: 'disk 91%' }, { severity: 'info', host: 'web', metric: 'x', summary: 'y' }, { severity: 'critical', host: 'Unknown Box', metric: 'temp', summary: 'hot' }];
  const out = t.trendAlerts(inv, f, ['web|trend|old-metric', 'web|trend|filesystem-used'], NOW);
  const byStatus = (s) => out.filter((a) => a.status === s).map((a) => a.fingerprint);
  assert.deepEqual(byStatus('firing'), ['web|trend|filesystem-used', 'pve-lab|trend|temp']);
  assert.deepEqual(byStatus('resolved'), ['web|trend|old-metric']);
  const a = out[0];
  assert.deepEqual([a.source, a.qid, a.severity, a.category], ['daily', 'trend', 'warning', 'other']);
});

test('trendAlerts carries the analyst title, value and unit', () => {
  const out = t.trendAlerts(inv, [{ severity: 'warning', host: 'web', metric: 'Pool-a used', summary: 's', title: 'Pool-a filling', value: 81.8, unit: '%' }], [], NOW);
  assert.deepEqual([out[0].title, out[0].value, out[0].unit, out[0].value_at], ['Pool-a filling', 81.8, '%', NOW]);
});

test('parseAnalysis keeps the short label/title fields, trimmed for the phone', () => {
  const j = { overallHealth: 'warning', headline: 'h', findings: [{ summary: 's', title: 'A very long incident title that keeps going', value: 5 }],
    rows: [{ host: 'h', finding: 'f', label: 'An extremely long row label text', value: '81.8%' }], changes: [{ metric: 'm', label: 'Pool', eta: '~9 days to full' }] };
  const a = t.parseAnalysis(JSON.stringify(j)).analysis;
  assert.equal(a.findings[0].title.length, 28);
  assert.equal(a.rows[0].label.length, 22);
  assert.deepEqual([a.rows[0].value, a.changes[0].label, a.changes[0].eta], ['81.8%', 'Pool', '~9 days to full']);
});

test('trendAlerts: the category comes from the report row the finding names', () => {
  const payload = { categories: { CPU: [{ host: 'web', label: 'CPU busy', name: '' }], 'Disk Health': [{ host: 'web', label: 'Media errors', name: 'sda' }] } };
  const out = t.trendAlerts(inv, [{ severity: 'warning', host: 'web', metric: 'CPU busy', summary: 's' }, { severity: 'warning', host: 'web', metric: 'Media errors sda', summary: 's' },
    { severity: 'warning', host: 'web', metric: 'Something new', summary: 's' }], [], NOW, payload);
  assert.deepEqual(out.map((a) => a.category), ['cpu', 'diskHealth', 'other']);
});

const row = (o) => Object.assign({ host: 'pve-lab', label: 'x', name: '', unit: '', current: 1, day3d: [1, 1, 1], flag: 'ok' }, o);

test('analystStages: chain order, cloud models then local, stable node names', () => {
  const st = t.analystStages(inv);
  assert.deepEqual(st.map((s) => [s.key, s.node]), [['deepseek', 'Analyst'], ['claude', 'Analyst (Claude)'], ['local', 'Analyst (local)']]);
  assert.equal(st[0].model, inv.global.models.providers.deepseek.model);
  assert.deepEqual(st.map((s) => s.retry || null), ['Analyst (DeepSeek retry)', null, null], 'retry_empty: one more DeepSeek try');
});

test('compactPayload: only flagged rows, ok rows counted per category, no 7-day series', () => {
  const payload = { generatedAt: 'x', counts: { warn: 1 }, topAlerts: [{ host: 'h', day7d: [1] }],
    categories: { CPU: [row({ flag: 'ok', day7d: [1] }), row({ label: 'CPU busy', flag: 'warn', current: 95, day7d: [1] })], Memory: [row({}), row({})], Disk: [] } };
  const c = t.compactPayload(payload);
  assert.deepEqual(Object.keys(c.categories), ['CPU']);
  assert.deepEqual(c.categories.CPU.map((r) => [r.label, r.flag, 'day7d' in r]), [['CPU busy', 'warn', false]]);
  assert.deepEqual(c.okRows, { CPU: 1, Memory: 2, Disk: 0 });
  assert.equal('day7d' in c.topAlerts[0], false);
  assert.match(c.note, /flag "ok" are left out/);
  assert.deepEqual(c.counts, { warn: 1 });
});

test('categoryStatus: all eight categories; worse of flags and analyst; flagged rows explain a missing insight', () => {
  const payload = { categories: {
    Memory: [row({ host: 'worker-vm', label: 'Swap used', unit: '%', current: 25.04, flag: 'warn' }), row({ flag: 'ok' })],
    CPU: [row({ flag: 'ok' })],
    Temperature: [row({ flag: 'ok' })] } };
  const an = { categories: { CPU: { status: 'warn', insight: 'pve-lab 99% for 2 days' }, Temperature: { status: 'ok', insight: '' } } };
  const c = Object.fromEntries(t.categoryStatus(payload, an).map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(c), t.CATEGORIES);
  assert.deepEqual([c.CPU.status, c.CPU.insight], ['warn', 'pve-lab 99% for 2 days']);
  assert.deepEqual([c.Memory.status, c.Memory.insight], ['warn', 'worker-vm Swap used 25%']);
  assert.deepEqual([c.Temperature.status, c.Temperature.insight], ['ok', 'all 1 series within thresholds']);
  assert.deepEqual([c.Network.status, c.Network.insight], ['na', 'no data']);
});

test('notableChanges: day-average moves by unit; noise and tiny rates ignored; largest first', () => {
  const payload = { categories: {
    Temperature: [row({ label: 'Max sensor temp', unit: '°C', day3d: [55, 58, 62] }), row({ label: 'Drive temp', name: 'pool-a', unit: '°C', day3d: [40, 41, 42] })],
    Disk: [row({ label: 'Filesystem used', name: '/', unit: '%', day3d: [50, 53, 61] }),
      row({ label: 'Disk write rate', name: 'system', unit: 'B/s', day3d: [2e6, 3e6, 9e6] }),
      row({ label: 'Disk write rate', name: 'raid1-a', unit: 'B/s', day3d: [1000, 50000, 90000] })],
    'Disk Health': [row({ label: 'CRC errors', name: 'pool-b', day3d: [185, 185, 187] }), row({ label: 'CRC errors', name: 'pool-a', day3d: [3, 3, 3] })],
  } };
  const ch = t.notableChanges(payload);
  assert.deepEqual(ch.map((c) => c.metric).sort(), ['CRC errors pool-b', 'Disk write rate system', 'Filesystem used /', 'Max sensor temp'].sort());
  assert.equal(ch[0].metric, 'CRC errors pool-b');
  assert.deepEqual([ch.find((c) => c.metric === 'Max sensor temp').from, ch.find((c) => c.metric === 'Max sensor temp').to], [55, 62]);
});

test('short: first sentence when it fits, else a word-boundary cut', () => {
  assert.equal(t.short('Stable. More words here.', 50), 'Stable. More words here.');
  assert.equal(t.short('Pool stable at 33%. Then a very long second sentence that goes on and on.', 30), 'Pool stable at 33%');
  assert.equal(t.short('one two three four five six seven', 15), 'one two three…');
});

test('fmtValue: units read naturally', () => {
  assert.equal(t.fmtValue(9e6, 'B/s'), '8.6 MB/s');
  assert.equal(t.fmtValue(25.043, '%'), '25%');
  assert.equal(t.fmtValue(61.7, '°C'), '62°C');
  assert.equal(t.fmtValue(null, '%'), '—');
});


// The daily message (design section 4): count line, one Active findings table, short trends, green-only
// system checks, open (not from this report) and recovered incidents, two URL buttons.
const cells = (l) => l.replace(/[\u{1F300}-\u{1FAFF}]/gu, 'xx').length;
const preOf = (x) => (x.match(/<pre>[\s\S]*?<\/pre>/g) || []).join('\n').replace(/<\/?pre>/g, '').split('\n').filter(Boolean);
const DAILY = {
  payload: { generatedAt: '2026-12-16T09:55:00Z', windowDays: 3, counts: { crit: 1, warn: 2 },
    categories: { CPU: [row({ label: 'CPU busy', unit: '%', current: 30 })], Memory: [row({ label: 'Memory used', unit: '%', current: 40 })],
      Temperature: [row({ label: 'Chip temp', name: 'k10temp', unit: '°C', current: 90.4, flag: 'crit' })], Disk: [row({ label: 'Pool used', name: 'Pool-a', unit: '%', current: 81.8, flag: 'warn' })] } },
  a: { overallHealth: 'critical', headline: 'CPU hot', findings: [], categories: {},
    rows: [{ host: 'pve-lab', component: 'k10temp', label: 'CPU temperature', value: '90.4°C', finding: 'x', severity: 'crit' },
      { host: 'pve-lab', component: 'Pool-a', label: 'Pool-a', value: '81.8%', finding: 'x', severity: 'warn' },
      { host: 'cache', component: 'root', label: 'Cache root', value: '60.7%', finding: 'x', severity: 'warn' },
      { host: 'pve-lab', component: 'cpu', label: 'CPU', finding: 'ok', severity: 'ok' }],
    changes: [{ host: 'pve-lab', metric: 'Pool-a', label: 'Pool-a', from: 75.7, to: 81.8, unit: '%', eta: '~9 days to full' },
      { host: 'cache', metric: 'root', label: 'Cache root', from: 28, to: 61, unit: '%' },
      { host: 'worker-vm', metric: 'scraper uptime', label: 'Scraper', from: 84, to: 0, unit: '%' }] },
  incidents: [{ code: 'INC-0040', status: 'open', severity: 'critical', title: 'Docs down', hosts: ['worker-vm'], source: 'alertmanager' },
    { code: 'INC-0038', status: 'open', severity: 'critical', title: 'CPU overheating', hosts: ['pve-lab'], source: 'daily' },
    { code: 'INC-0034', status: 'recovered', severity: 'warning', title: 'Backup pool', hosts: ['pve-lab'], source: 'daily' }],
};

test('renderTrends: the compact daily message', () => {
  const ms = t.renderTrends(inv, DAILY.a, DAILY.payload, { model: 'deepseek', duration_s: 42, chat_id: 5, incidents: DAILY.incidents, page_url: 'https://h.example/webhook/hla-report?k=abc' });
  assert.equal(ms.length, 1);
  assert.equal(ms[0].payload.chat_id, 5);
  assert.equal(ms[0].payload.text, [
    '🔴 <b>Homelab health</b>',
    '<i>Wed 16 Dec · 09:55 UTC</i>',
    '<b>1 critical · 2 warnings</b>',
    '',
    '<b>Active findings</b>',
    '<pre>🔴 ' + 'pve-lab CPU temperature'.padEnd(27) + '90.4°C',
    '🟠 ' + 'pve-lab Pool-a'.padEnd(28) + '81.8%',
    '🟠 ' + 'Cache root'.padEnd(28) + '60.7%</pre>',
    '',
    '<b>Trends · 3 days</b>',
    'pve-lab Pool-a · ~9 days to full',
    'worker-vm Scraper · 84% → 0.0%',
    '',
    '<b>System checks</b>',
    '🟢 CPU',
    '🟢 Memory',
    '',
    '<b>Open</b>',
    '🔴 INC-0040 · Docs down',
    '',
    '<b>Recovered</b>',
    '⚪ INC-0034 · Backup pool',
  ].join('\n'));
  assert.deepEqual(ms[0].payload.reply_markup.inline_keyboard[0].map((b) => b.text), ['Full report ↗', 'Grafana ↗']);
  for (const l of preOf(ms[0].payload.text)) assert.ok(cells(l) <= 36, l);
});

// The analyst returns host and label separately; the message has no host column, so the label must say which machine.
test('renderTrends: every finding and trend names its host, once', () => {
  const payload = { generatedAt: '2026-12-16T09:55:00Z', windowDays: 3, counts: { warn: 1 }, categories: {
    Memory: [row({ host: 'web', label: 'Swap used', unit: '%', current: 32.9, flag: 'warn' })] } };
  const f = (host, component, label) => ({ host, component, label, value: '50.0%', finding: 'x', severity: 'warn' });
  const a = { overallHealth: 'warning', headline: 'x', findings: [], categories: {},
    rows: [f('web', 'Swap used', 'Swap usage'), f('web', 'swap', 'Swap'), f('web', 'Network RX ens18', 'Network RX'), f('web', 'Filesystem used /', 'Root filesystem'),
      f('pve-lab', 'Pool used pool-a', 'pool-a'), f('pve-lab', 'k10temp', 'CPU temperature'),
      f('worker-vm', 'CPU busy', 'worker-vm CPU'), f('web', 'Memory used', 'Web memory')],
    changes: [{ host: 'worker-vm', metric: 'Swap used', label: 'Swap usage', from: 1, to: 9, unit: '%' },
      { host: 'pve-lab', metric: 'Pool used pool-b', label: 'pool-b pool', from: 71, to: 74, unit: '%' },
      { host: 'web', metric: 'Swap used', label: 'Swap usage', from: 20, to: 33, unit: '%' }] };
  const x = t.renderTrends(inv, a, payload, {})[0].payload.text;
  const u = inv.entities.web.short || 'web';
  assert.deepEqual(preOf(x).map((l) => l.slice(3).replace(/\s+50\.0%$/, '')),
    [`${u} Swap usage`, `${u} Swap`, `${u} Network RX`, `${u} Root filesystem`, 'pve-lab pool-a', 'pve-lab CPU temperature', 'worker-vm CPU', 'Web memory']);
  for (const l of preOf(x)) assert.ok(cells(l) <= 36, l);
  assert.match(x, /^worker-vm Swap usage · 1\.0% → 9\.0%$/m);
  assert.match(x, /^pve-lab pool-b pool · 71% → 74%$/m);
  assert.doesNotMatch(x, /Swap usage · 20%/, 'a trend that is already a finding is not repeated');
});

test('renderTrends: a host with a display_name is written that way, also where the model used its short name', () => {
  const x = structuredClone(inv);
  Object.assign(x.entities['iot-hub'], { short: 'hub', display_name: 'IoT-Hub' });
  const a = Object.assign({}, DAILY.a, {
    rows: [{ host: 'iot-hub', component: 'disk', label: 'Disk usage', value: '43%', finding: 'x', severity: 'warn' }],
    changes: [{ host: 'iot-hub', metric: 'automations', label: 'Hub automations', from: 21, to: 16, unit: '' }] });
  const text = t.renderTrends(x, a, DAILY.payload, {})[0].payload.text;
  assert.match(text, /<pre>🟠 IoT-Hub Disk usage +43%<\/pre>/);
  assert.match(text, /^IoT-Hub automations · 21 → 16$/m);
});

test('suggestions: parsed, trimmed, at most four; one line each with the host; none, no section', () => {
  const base = { headline: 'h', overallHealth: 'healthy', findings: [] };
  const parse = (suggestions) => t.parseAnalysis(JSON.stringify(Object.assign({ suggestions }, base))).analysis.suggestions;
  assert.deepEqual(parse(undefined), []);
  assert.deepEqual(parse('swap'), []);
  const sg = parse([{ host: 'web', topic: ' Why swap stays\nabove 30% ', why: 'w' }, 'Slow <DNS> answers', null, { why: 'no topic' }, { topic: 'c' }, { topic: 'd' }, { topic: 'e' }]);
  assert.deepEqual(sg.map((x) => x.topic), ['Why swap stays above 30%', 'Slow <DNS> answers', 'c', 'd']);
  assert.deepEqual([sg[0].host, sg[0].why, sg[1].host], ['web', 'w', '']);
  const text = (suggestions) => t.renderTrends(inv, Object.assign({}, DAILY.a, { suggestions }), DAILY.payload, {})[0].payload.text;
  const u = inv.entities['web'].short || 'web';
  assert.ok(text(sg.slice(0, 2)).includes(`\n\n<b>Worth investigating</b>\n🔵 ${u} · Why swap stays above 30%\n🔵 Slow &lt;DNS&gt; answers\n\n<b>System checks</b>`));
  assert.doesNotMatch(text([]), /Worth investigating/);
  assert.deepEqual(t.fallbackAnalysis(DAILY.payload, 'x').suggestions, []);
});

test('renderTrends: no C/W/I letters, each finding once, at most 8 findings and 4 trends', () => {
  const rows = Array.from({ length: 10 }, (_, k) => ({ host: 'web', component: `c${k}`, label: `Thing ${k}`, value: `${k}%`, finding: 'x', severity: 'warn' }));
  const changes = Array.from({ length: 6 }, (_, k) => ({ host: 'web', metric: `m${k}`, label: `Move ${k}`, from: 1, to: 9, unit: '%' }));
  const x = t.renderTrends(inv, Object.assign({}, DAILY.a, { rows, changes }), DAILY.payload, {})[0].payload.text;
  assert.equal((x.match(/🟠 web Thing/g) || []).length, 8);
  assert.equal((x.match(/^web Move /gm) || []).length, 4);
  assert.match(x, /<b>0 critical · 10 warnings<\/b>/);
  assert.doesNotMatch(x, /^[CWI] /m);
});

test('renderTrends: thresholds only still lists flagged rows and system checks, and says no model answered', () => {
  const payload = { generatedAt: '2026-12-16T09:55:00Z', windowDays: 3, counts: { warn: 1 },
    categories: { Memory: [row({ host: 'worker-vm', label: 'Swap used', unit: '%', current: 25, flag: 'warn' })], CPU: [row({ label: 'CPU busy', unit: '%', current: 5 })] } };
  const a = t.fallbackAnalysis(payload, 'no model');
  const x = t.renderTrends(inv, a, payload, { model: 'none (thresholds only)' })[0].payload.text;
  assert.match(x, /<b>Active findings<\/b>\n<pre>🟠 \S+ Swap used +25\.0%<\/pre>/);
  assert.match(x, /<b>System checks<\/b>\n🟢 CPU/);
  assert.match(x, /<i>Thresholds only: no model answered\.<\/i>/);
});

test('renderTrends: all clear, and buttons only for https URLs', () => {
  const payload = { generatedAt: '2026-12-16T09:55:00Z', windowDays: 3, counts: {}, categories: { CPU: [row({ unit: '%', current: 5 })] } };
  const quiet = JSON.parse(JSON.stringify(inv));
  quiet.global.telegram.dashboard_url = 'http://grafana.lan';
  const ms = t.renderTrends(quiet, { overallHealth: 'healthy', headline: 'fine', findings: [], rows: [], changes: [] }, payload, { page_url: 'https://h.example/r?k=1', incidents: [] });
  const x = ms[0].payload.text;
  assert.match(x, /^🟢 <b>Homelab health<\/b>\n<i>[^<]+<\/i>\n<b>All clear<\/b>/);
  assert.doesNotMatch(x, /Active findings|<b>Open<\/b>|Recovered|Trends/);
  assert.deepEqual(ms[0].payload.reply_markup.inline_keyboard[0].map((b) => b.text), ['Full report ↗']);
  const none = t.renderTrends(quiet, { overallHealth: 'healthy', headline: 'fine', findings: [] }, payload, { page_url: 'http://n8n/r?k=1' })[0].payload;
  assert.equal(none.reply_markup, undefined);
});

test('fallbackAnalysis carries deterministic changes', () => {
  const payload = { overall: 'healthy', counts: {}, topAlerts: [], categories: { Temperature: [row({ label: 'GPU temp', unit: '°C', day3d: [50, 60, 70] })] } };
  const a = t.fallbackAnalysis(payload, 'x');
  assert.deepEqual(a.changes.map((c) => [c.metric, c.from, c.to]), [['GPU temp', 50, 70]]);
});

test('parseAnalysis keeps changes and defaults them', () => {
  const base = { overallHealth: 'healthy', headline: 'h', findings: [] };
  assert.deepEqual(t.parseAnalysis(JSON.stringify(base)).analysis.changes, []);
  assert.equal(t.parseAnalysis(JSON.stringify(Object.assign({ changes: [{ metric: 'm' }, null] }, base))).analysis.changes.length, 1);
});
