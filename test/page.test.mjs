import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInventory } from '../scripts/load.mjs';
import { renderWorkflow, loadSource } from '../scripts/build.mjs';
import { runCode, node } from './n8nsim.mjs';
const require = createRequire(import.meta.url);
const p = require('../lib/page.js');
const root = path.resolve(import.meta.dirname, '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));

test('pageUrl: from endpoints.report_page, none without it', () => {
  assert.equal(p.pageUrl(inv, 'ab'), 'https://reports.example.com/webhook/hla-report?k=ab');
  assert.equal(p.pageUrl({ global: { endpoints: {} } }, 'ab'), null);
  assert.equal(p.pageUrl(inv, null), null);
});

test('investigationPage: rows, root cause, actions; a free-form report keeps its root cause and action list', () => {
  const pg = p.investigationPage({ summary: 's', confidence: 'low', findings: [{ host: 'h', component: 'c', finding: 'f', severity: 'critical', evidence: 'E1' }],
    rc: { kind: 'confirmed', statement: 'x', items: [] }, action_plan: [{ kind: 'fix', priority: 'P1', title: 't', risk: '', steps: [], verify: '' }], timeline: [], needs: [] }, { validation: { problems: ['cites E9'] } });
  assert.deepEqual([pg.rows[0].severity, pg.rc.kind, pg.actions[0].title, pg.problems], ['crit', 'confirmed', 't', ['cites E9']]);
  const old = p.investigationPage({ root_cause: 'OOM', actions: ['restart'], rc: { kind: '', statement: '', items: [] } });
  assert.deepEqual([old.rc.statement, old.actions[0].title, old.rows], ['OOM', 'restart', []]);
});

test('dailyPage: a sparkline for each change found in the payload, then for flagged rows; rows fall back to findings', () => {
  const row = (o) => Object.assign({ host: 'pve-lab', label: 'Pool used', name: 'pool-a', unit: '%', current: 33, day7d: [1, 2, 3, 4, 5, 6, 7] }, o);
  const payload = { generatedAt: 'g', windowDays: 3, counts: {}, categories: { Disk: [row({}), row({ host: 'web', label: 'FS used', name: '/' })] },
    topAlerts: [Object.assign({ sev: 'warn' }, row({ host: 'web', label: 'FS used', name: '/' }))] };
  const a = { overallHealth: 'warning', changes: [{ host: 'pve-lab', metric: 'Pool used pool-a', from: 1, to: 7, unit: '%', note: 'n' }, { host: 'x', metric: 'unknown' }],
    findings: [{ host: 'web', metric: 'FS used /', summary: '91%', severity: 'warning' }] };
  const pg = p.dailyPage(inv, a, payload, { categories: [{ name: 'Disk', status: 'warn', insight: 'i' }], incidents: [{ code: 'INC-1', status: 'open', severity: 'warning', title: 't', hosts: ['web'] }] });
  assert.deepEqual(pg.trends.map((t) => [t.host, t.metric, t.series.length, t.note]), [['pve-lab', 'Pool used pool-a', 7, 'n'], ['web', 'FS used /', 7, 'flag warn']]);
  assert.deepEqual(pg.rows, [{ host: 'web', component: 'FS used /', finding: '91%', severity: 'warn' }]);
  assert.deepEqual([pg.cats[0].status, pg.incidents[0].code, pg.overall], ['warn', 'INC-1', 'warning']);
});

test('dailyPage: display names for hosts, and the suggestions with their reason', () => {
  const x = structuredClone(inv);
  x.entities['iot-hub'].display_name = 'IoT-Hub';
  const row = { host: 'iot-hub', label: 'Disk used', unit: '%', current: 43, day7d: [40, 43] };
  const pg = p.dailyPage(x, { rows: [{ host: 'iot-hub', component: 'disk', finding: '43%', severity: 'warn' }], changes: [{ host: 'iot-hub', metric: 'Disk used', from: 40, to: 43 }],
    suggestions: [{ host: 'iot-hub', topic: 'Disk growth', why: '+3 points' }] }, { categories: { Disk: [row] } }, { incidents: [{ code: 'INC-1', hosts: ['iot-hub'] }] });
  assert.deepEqual([pg.rows[0].host, pg.trends[0].host, pg.incidents[0].hosts[0]], ['IoT-Hub', 'IoT-Hub', 'IoT-Hub']);
  assert.deepEqual(pg.suggestions, [{ host: 'IoT-Hub', topic: 'Disk growth', why: '+3 points' }]);
  assert.match(p.renderPage({ kind: 'daily', page: pg }), /Worth investigating/);
});

test('renderPage: data cannot close its script tag; unknown key is a not-found page', () => {
  const html = p.renderPage({ kind: 'incident', page: null, incident: { code: 'INC-1', title: '</script><script>alert(1)</script>' }, investigation: {}, steps: [] });
  assert.equal(html.match(/<\/script>/g).length, 2, 'only the two real script ends');
  assert.match(html, /\\u003c\/script>/);
  assert.match(html, /<title>INC-1 report<\/title>/);
  assert.match(p.renderPage(null), /<title>Report not found<\/title>/);
});

test('HLA 48: webhook -> key check -> lookup -> HTML; malformed keys never reach the database', async () => {
  const wf = renderWorkflow(await loadSource(path.join(root, 'workflows/48-report-page.mjs'), inv), inv, '48').workflow;
  const code = (n) => node(wf, n).parameters.jsCode;
  assert.deepEqual([node(wf, 'Request').parameters.path, node(wf, 'Request').parameters.responseMode], ['hla-report', 'responseNode']);
  const key = async (k) => (await runCode(code('Key'), { nodes: {}, input: [{ json: { query: { k } } }] }))[0].json.k;
  assert.equal(await key('AB'.repeat(16)), 'ab'.repeat(16));
  assert.equal(await key("x' OR 1=1"), '');
  assert.equal(await key(undefined), '');
  const nf = (await runCode(code('Render'), { nodes: {}, input: [{ json: { r: null } }] }))[0].json;
  assert.deepEqual([nf.status, /Report not found/.test(nf.html)], [404, true]);
  const ok = (await runCode(code('Render'), { nodes: {}, input: [{ json: { r: { kind: 'daily', page: {}, run: { id: 1 } } } }] }))[0].json;
  assert.equal(ok.status, 200);
  assert.equal(node(wf, 'Respond').parameters.options.responseHeaders.entries[0].value, 'text/html; charset=utf-8');
  const noPage = await loadSource(path.join(root, 'workflows/48-report-page.mjs'), Object.assign({}, inv, { global: Object.assign({}, inv.global, { endpoints: Object.assign({}, inv.global.endpoints, { report_page: undefined }) }) }));
  assert.equal(noPage, null, 'off without endpoints.report_page');
});

test('page: the root cause explanation is rendered, and older reports without one still work', () => {
  const src = String(p.client);
  assert.match(src, /P\.rc\.detail \? `<div class="why">\$\{esc\(P\.rc\.detail\)\}<\/div>` : ''/);
});

test('page: root-cause points are grouped under headings', () => {
  const src = String(p.client);
  for (const h of ['Evidence', 'Still open', 'Ruled out']) assert.ok(src.includes(`'${h}'`), h);
});

test('page: a summary that only repeats the root cause is not shown twice', () => {
  assert.match(String(p.client), /P\.summary && !\(P\.rc\.statement && P\.summary\.startsWith\(P\.rc\.statement\)\)/);
});
