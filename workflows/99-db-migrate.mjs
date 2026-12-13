import fs from 'node:fs';
import path from 'node:path';
import { wf, n } from '../scripts/wf.mjs';

const dir = path.resolve(import.meta.dirname, '..', 'sql');
const files = fs.readdirSync(dir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
const nodes = [n.manual()];
const edges = [];
let prev = 'Run';
for (const f of files) {
  const name = `Apply ${f.replace(/\.sql$/, '')}`;
  nodes.push(n.pg(name, `@file:../sql/${f}`));
  edges.push([prev, name]);
  prev = name;
}
nodes.push(n.pg('Applied migrations', 'SELECT version, applied_at FROM schema_migrations ORDER BY version;'));
edges.push([prev, 'Applied migrations']);

export default wf('HLA 99 DB: Apply migrations',
  `Manual: applies ${files.join(', ')} to the homelab_agent database in order. Idempotent (IF NOT EXISTS / CREATE OR REPLACE, schema_migrations).`,
  nodes, edges);
