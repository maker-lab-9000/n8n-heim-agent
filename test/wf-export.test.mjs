import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { loadInventory } from '../scripts/load.mjs';
import { renderWorkflow, loadSource } from '../scripts/build.mjs';
import { node } from './n8nsim.mjs';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { inventory } = loadInventory(path.join(root, 'inventory'));
const query = async (url) => {
  const inv = structuredClone(inventory);
  if (url) inv.global.endpoints.report_page = { url }; else delete inv.global.endpoints.report_page;
  return node(renderWorkflow(await loadSource(path.join(root, 'workflows/46-export.mjs'), inv), inv, '46').workflow, 'Incidents').parameters.query;
};

test('export: report_url is the last column, only when report pages are configured', async () => {
  assert.match(await query('https://reports.example.com/hla'), /feedback_notes,\s+COALESCE\(\(SELECT 'https:\/\/reports\.example\.com\/hla\?k=' \|\| v\.page_key[\s\S]+AS report_url\s+FROM incident_report/);
  assert.doesNotMatch(await query(null), /report_url|page_key/);
  assert.match(await query("https://x.test/o'k"), /'https:\/\/x\.test\/o''k\?k='/, 'a quote in the URL stays inside the SQL string');
});

const dbUrl = process.env.AGENT_DB_URL;
test('export: links the newest report that exists; no report, no link', { skip: !dbUrl && 'AGENT_DB_URL not set' }, async () => {
  const c = new pg.Client({ connectionString: dbUrl });
  await c.connect();
  try {
    for (const f of fs.readdirSync(path.join(root, 'sql')).filter((x) => x.endsWith('.sql')).sort()) await c.query(fs.readFileSync(path.join(root, 'sql', f), 'utf8'));
    await c.query('TRUNCATE incidents, alerts, alert_events, investigations, feedback RESTART IDENTITY CASCADE; ALTER SEQUENCE incident_code_seq RESTART');
    const start = async (p) => (await c.query('SELECT agent_start_investigation($1::jsonb) AS r', [JSON.stringify({ max_concurrent: 9, ...p })])).rows[0].r;
    const done = (id, page) => c.query("UPDATE investigations SET status = 'done', page = $2::jsonb, created_at = now() - make_interval(mins => 10 - $1::int) WHERE id = $1", [id, page && JSON.stringify(page)]);
    const a = await start({ title: 'A', hosts: ['vm1'] }); await done(a.investigation_id, { v: 1 });
    const a2 = await start({ incident_code: a.incident.code, trigger: 'deeper' }); await done(a2.investigation_id, { v: 1 });
    const a3 = await start({ incident_code: a.incident.code, trigger: 'deeper' }); await done(a3.investigation_id, null);
    const b = await start({ title: 'B', hosts: ['vm2'] }); await done(b.investigation_id, null);
    const key = (await c.query('SELECT page_key FROM investigations WHERE id = $1', [a2.investigation_id])).rows[0].page_key;
    const rows = (await c.query(await query('https://reports.example.com/hla'), [30])).rows;
    const url = (code) => rows.find((r) => r.code === code).report_url;
    assert.equal(url(a.incident.code), `https://reports.example.com/hla?k=${key}`);
    assert.equal(url(b.incident.code), '');
    assert.equal((await c.query(await query(null), [30])).rows.length, 2);
  } finally { await c.end(); }
});
