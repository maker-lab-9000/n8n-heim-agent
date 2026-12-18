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
