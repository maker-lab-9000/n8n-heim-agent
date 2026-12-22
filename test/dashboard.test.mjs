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
    // $trigger as Grafana sends it: the custom all value, or quoted picked values
    for (const trigger of ["'__all'", "'telegram'", "'telegram','automatic'"]) {
      for (const p of dash.panels.filter((x) => x.targets)) {
        const sql = p.targets[0].rawSql
          .replace(/\$__timeFilter\((\w+(?:\.\w+)?)\)/g, "$1 > now() - interval '30 days'")
          .replace(/\$__timeGroupAlias\((\w+), '1d'\)/g, "date_trunc('day', $1) AS time")
          .replace(/\$trigger/g, trigger);
        await assert.doesNotReject(c.query(sql), `${p.title} (trigger ${trigger})`);
      }
    }
    for (const v of dash.templating.list) await assert.doesNotReject(c.query(v.query), `variable ${v.name}`);
  } finally { await c.end(); }
});

test('dashboard: investigations per day by trigger, with the daily warning level as a threshold line', () => {
  const p = dash.panels.find((x) => x.title === 'Investigations per day by trigger');
  assert.ok(p, 'panel exists');
  assert.match(p.targets[0].rawSql, /trigger AS metric/);
  assert.equal(p.fieldConfig.defaults.custom.thresholdsStyle.mode, 'line');
  assert.deepEqual(p.fieldConfig.defaults.thresholds.steps.map((s) => s.value), [null, 10]);
  const agentRow = dash.panels.find((x) => x.type === 'row' && x.title === 'Agent').gridPos.y;
  const nextRow = dash.panels.find((x) => x.type === 'row' && x.title === 'Trends and observability').gridPos.y;
  assert.ok(p.gridPos.y > agentRow && p.gridPos.y + p.gridPos.h <= nextRow, 'inside the Agent row');
});

test('dashboard: a trigger filter (All by default) on the investigation panels', () => {
  const v = dash.templating.list.find((x) => x.name === 'trigger');
  assert.ok(v, 'variable trigger');
  assert.deepEqual([v.multi, v.includeAll, v.allValue, v.current.value], [true, true, "'__all'", ['$__all']]);
  assert.match(v.query, /SELECT DISTINCT trigger FROM investigations/);
  for (const title of ['Agent tooling feedback', 'Investigations per day by outcome', 'Model tokens per day', 'Tool calls per day', 'Investigations per day by trigger']) {
    const p = dash.panels.find((x) => x.title === title);
    assert.match(p.targets[0].rawSql, /'__all' IN \(\$trigger\)/, title);
  }
});
