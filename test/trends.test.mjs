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

const row = (o) => Object.assign({ host: 'pve-lab', label: 'x', name: '', unit: '', current: 1, day3d: [1, 1, 1], flag: 'ok' }, o);

test('analystStages: chain order, cloud models then local, stable node names', () => {
  const st = t.analystStages(inv);
  assert.deepEqual(st.map((s) => [s.key, s.node]), [['deepseek', 'Analyst'], ['claude', 'Analyst (Claude)'], ['local', 'Analyst (local)']]);
  assert.equal(st[0].model, inv.global.models.providers.deepseek.model);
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

test('renderTrends: header, category grid, warning+ findings only, changes, watch, incidents, footer: all phone-width tables', () => {
  const payload = { generatedAt: '2026-12-10T21:00:00Z', windowDays: 3, counts: { crit: 0, warn: 1, naQueries: 0 },
    categories: { Memory: [row({ host: 'worker-vm', label: 'Swap used', unit: '%', current: 25, flag: 'warn' })] } };
  const a = { overallHealth: 'warning', headline: 'Disk <filling>', executiveSummary: 'long text not shown',
    categories: { CPU: { status: 'ok', insight: 'pve-lab 10%' } },
    findings: [{ severity: 'warning', host: 'web', metric: 'fs /', summary: 'disk 91%', recommendation: 'prune' }, { severity: 'info', host: 'web', summary: 'memory up a bit' }],
    changes: [{ host: 'pve-lab', metric: 'Max sensor temp', from: 55, to: 62, unit: '°C', note: 'stress test' }], watchlist: ['temps'] };
  const incidents = [{ total: 1, code: 'INC-0012', status: 'open', severity: 'warning', title: 'Swap used', hosts: ['worker-vm'] }];
  const ms = t.renderTrends(inv, a, payload, { model: 'deepseek', duration_s: 42, chat_id: 5, incidents, page_url: 'http://n8n/webhook/hla-report?k=abc' });
  const x = ms[0].payload.text;
  assert.equal(ms.length, 1);
  assert.equal(ms[0].payload.chat_id, 5);
  // no analyst overview and no colon in the headline: status = headline, issues = the worst rows; Date last
  assert.match(x, /^🟠 <b>Homelab health<\/b>\n<pre>Health  warning\nStatus  Disk &lt;filling&gt;\nIssues  web fs \/: disk 91%\nDate    Thu 10 Dec 21:00<\/pre>\n📊 <a href="http:\/\/n8n\/webhook\/hla-report\?k=abc">Full report<\/a>/);
  assert.equal(ms[0].payload.reply_markup, undefined, 'a button needs https: the link is in the text');
  assert.doesNotMatch(x, /long text not shown|memory up a bit/);
  // worst first, two columns; no insight prose (that is on the page)
  assert.match(x, /<b>Categories<\/b>\n<pre>W Memory          · CPU\n- Disk            - Disk Health\n- Temperature     - Network\n- Proxmox         - Host<\/pre>/);
  assert.doesNotMatch(x, /pve-lab 10%/);
  assert.match(x, /<b>Watch<\/b>\n<pre>· temps<\/pre>/);
  assert.match(x, /<b>Findings<\/b>\n<pre>S HOST    COMPONENT\nW web     fs \/\n  disk 91%<\/pre>/);
  assert.match(x, /<pre>  HOST    METRIC\nI pve-lab Max sensor temp\n  55°C → 62°C · stress test<\/pre>/);
  for (const l of x.match(/<pre>[\s\S]*?<\/pre>/g).join('\n').replace(/<\/?pre>/g, '').split('\n')) assert.ok(l.length <= 36, l);
  assert.match(x, /<b>Open incidents \(1\)<\/b>\n<pre>S INCIDENT HOST    STATUS\nW INC-0012 worker… open\n  Swap used<\/pre>/);
  assert.match(x, /<i>deepseek · 42 s · 0 crit · 1 warn<\/i> · <a href="https:\/\/[^"]+\/d\/homelab-agent">Grafana<\/a>$/);
  const https = t.renderTrends(inv, Object.assign({}, a, { rows: [{ host: 'pve-lab', component: 'pool-a', finding: '28.4 → 33.4% (+5pt/3d), ~34 d to 100%', severity: 'warn' }, { host: 'pve-lab', component: 'cpu', finding: 'ok', severity: 'ok' }] }),
    payload, { incidents: [], page_url: 'https://reports.example.com/webhook/hla-report?k=abc' })[0].payload;
  assert.deepEqual(https.reply_markup, { inline_keyboard: [[{ text: '📊 Full report', url: 'https://reports.example.com/webhook/hla-report?k=abc' }]] });
  assert.match(https.text, /<pre>S HOST    COMPONENT\nW pve-lab pool-a\n  28\.4 → 33\.4% \(\+5pt\/3d\), ~34 d to\n  100%<\/pre>/, 'rows win over findings; OK rows stay on the page');
  const none = t.renderTrends(inv, a, payload, { incidents: [] }).at(0).payload.text;
  assert.match(none, /<b>Open incidents<\/b>: none/);
  const many = Array.from({ length: 6 }, (_, k) => ({ total: 6, code: `INC-00${k + 10}`, status: 'recovered', severity: 'critical',
    title: 'Filesystem filling within 24h: / on 192.0.2.30:9100 (web)', hosts: ['web', 'pve-lab'] }));
  const mt = t.renderTrends(inv, a, payload, { incidents: many, model: 'deepseek/deepseek-v4-flash' }).at(0).payload.text;
  assert.match(mt, /<pre>S INCIDENT HOST    STATUS\nC INC-0010 web\+1   recovered\n  Filesystem filling within 24h: \/\n/, 'IP:port and (host) are dropped');
  assert.equal(mt.match(/^C INC-/gm).length, 4);
  assert.match(mt, /<\/pre>\n\+2 more: \/status\n<i>deepseek-v4-flash · /);
  for (const l of mt.match(/<pre>[\s\S]*?<\/pre>/g).join('\n').replace(/<\/?pre>/g, '').split('\n')) assert.ok(l.length <= 36, l);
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

test('renderTrends header: analyst overview with one issue per line, extra fields at the bottom, Date last', () => {
  const payload = { generatedAt: '2026-12-10T21:00:00Z', categories: {} };
  const parsed = t.parseAnalysis(JSON.stringify({ overallHealth: 'critical', headline: 'HA degraded', findings: [], categories: {},
    overview: { status: 'Home Assistant degraded', issues: ['service uptime 88% (99.9 → 88)', '536 unavailable entities, automations 23 → 15/h', ''],
      fields: [{ name: 'Backup', value: 'last 02:10, ok' }, { name: 'Date', value: 'not allowed' }, { name: 'Pressure', value: 'none' }, { name: 'x' }] } }));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.analysis.overview.fields, [{ name: 'Backup', value: 'last 02:10, ok' }, { name: 'Pressur', value: 'none' }], 'reserved and empty fields dropped, names cut to 7');
  const x = t.renderTrends(inv, parsed.analysis, payload, {})[0].payload.text;
  const block = /^🔴 <b>Homelab health<\/b>\n<pre>([\s\S]*?)<\/pre>/.exec(x)[1].split('\n');
  assert.deepEqual(block, [
    'Health  critical',
    'Status  Home Assistant degraded',
    'Issues  service uptime 88% (99.9 →',
    '        88)',
    '        536 unavailable entities,',
    '        automations 23 → 15/h',
    'Backup  last 02:10, ok',
    'Pressur none',
    'Date    Thu 10 Dec 21:00',
  ]);
  for (const l of block) assert.ok(l.length <= 36, l);
  // headline "status: issue, issue; issue" without an overview
  const h = t.renderTrends(inv, { overallHealth: 'healthy', headline: 'All nominal: backups ok, DNS ok', findings: [] }, payload, {})[0].payload.text;
  assert.match(h, /<pre>Health  healthy\nStatus  All nominal\nIssues  backups ok\n        DNS ok\nDate    /);
  const none = t.renderTrends(inv, { overallHealth: 'healthy', headline: 'All metrics within thresholds', findings: [] }, payload, {})[0].payload.text;
  assert.match(none, /Status  All metrics within\n        thresholds\nIssues  none\nDate    /);
});
