// Every panel query must run against the real schema (with Grafana macros expanded).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
const root = path.resolve(import.meta.dirname, '..');
const dash = JSON.parse(fs.readFileSync(path.join(root, 'grafana/agent-dashboard.json'), 'utf8'));
const url = process.env.AGENT_DB_URL;

test('dashboard: unique ids, homelab tag, every panel on the hla-postgres datasource', () => {
  const ids = dash.panels.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(dash.tags.includes('homelab'));
  for (const p of dash.panels.filter((x) => x.type !== 'row')) assert.equal(p.datasource.uid, 'hla-postgres', p.title);
});

test('dashboard SQL runs against the schema', { skip: !url && 'AGENT_DB_URL not set' }, async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    for (const f of fs.readdirSync(path.join(root, 'sql')).filter((x) => x.endsWith('.sql')).sort()) await c.query(fs.readFileSync(path.join(root, 'sql', f), 'utf8'));
    for (const p of dash.panels.filter((x) => x.targets)) {
      const sql = p.targets[0].rawSql
        .replace(/\$__timeFilter\((\w+(?:\.\w+)?)\)/g, "$1 > now() - interval '30 days'")
        .replace(/\$__timeGroupAlias\((\w+), '1d'\)/g, "date_trunc('day', $1) AS time");
      await assert.doesNotReject(c.query(sql), p.title);
    }
  } finally { await c.end(); }
});
