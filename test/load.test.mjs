import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadInventory } from '../scripts/load.mjs';

const root = path.resolve(import.meta.dirname, '..');

test('the reference inventory loads and compiles', () => {
  const { errors, inventory } = loadInventory(path.join(root, 'inventory'));
  assert.deepEqual(errors, []);
  assert.equal(inventory.entities.cache.lifecycle, 'maintenance');
  assert.equal(inventory.entities.gateway.observability.expect_logs, true);
  assert.equal(inventory.index.by_pve_id['lxc/412'], 'resolver');
  assert.equal(inventory.queries.queries.length, 55);
});

test('examples/minimal compiles with the generic parts inherited from inventory/', () => {
  const r = loadInventory(path.join(root, 'examples/minimal'));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(Object.keys(r.inventory.entities).sort(), ['docker-vm', 'pve', 'wiki']);
  assert.ok(r.inventory.tools.prometheus && r.inventory.prompts.investigator && r.inventory.queries.queries.length > 10);
});

test('schema: models.investigator takes choices and fallback, or the old chain; not both', async () => {
  const { default: Ajv2020 } = await import('ajv/dist/2020.js');
  const fs = await import('node:fs');
  const YAML = (await import('yaml')).default;
  const validate = new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(fs.readFileSync(path.join(root, 'schema/global.schema.json'), 'utf8')));
  const global = YAML.parse(fs.readFileSync(path.join(root, 'inventory/global.yaml'), 'utf8'));
  const ok = (investigator) => validate({ ...global, models: { ...global.models, investigator } });
  assert.equal(ok({ choices: ['deepseek', 'mistral'], fallback: ['claude', 'local'] }), true);
  assert.equal(ok({ chain: ['deepseek', 'claude'] }), true);
  assert.equal(ok({ chain: ['claude'], choices: ['claude'] }), false);
  assert.equal(ok({ choices: [] }), false);
  assert.equal(ok({ fallback: ['claude'] }), false);
});

test('an alert whose qid has no category is a warning, not an error: the agent files it under other', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hla-inv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(root, 'examples/minimal'), dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'global.yaml'), '\nalert_rules_file: alerts.yml\n');
  const rule = (alert, qid) => `      - {alert: ${alert}, expr: up == 0, labels: {qid: ${qid}}}\n`;
  fs.writeFileSync(path.join(dir, 'alerts.yml'), `groups:\n  - name: a\n    rules:\n${rule('Busy', 'cpu_busy')}${rule('NewFailed', 'brand_new')}${rule('NewStale', 'brand_new')}`);
  const r = loadInventory(dir);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, ['alert NewFailed: qid "brand_new" has no category in qids.yaml; its incidents go under "other"']);
  assert.ok(r.inventory);
});
