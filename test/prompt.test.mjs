import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInventory } from '../scripts/load.mjs';

const require = createRequire(import.meta.url);
const { matchPrompt } = require('../lib/prompt.js');
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { inventory: inv } = loadInventory(path.join(root, 'inventory'));

test('matchPrompt: a service in the text brings in its host; the range comes from the text', () => {
  const m = matchPrompt(inv, 'saving pages in the wiki is slow since 2h');
  assert.deepEqual(m.entities, ['wiki']);
  assert.deepEqual(m.services, ['wiki']);
  assert.deepEqual(m.hosts, ['worker-vm']);
  assert.equal(m.range, '2h');
});

test('matchPrompt: range words', () => {
  assert.equal(matchPrompt(inv, 'wiki slow since 30 min').range, '30m');
  assert.equal(matchPrompt(inv, 'wiki slow for 3 days').range, '3d');
  assert.equal(matchPrompt(inv, 'wiki slow today').range, '24h');
  assert.equal(matchPrompt(inv, 'wiki slow since yesterday').range, '48h');
  assert.equal(matchPrompt(inv, 'wiki uses 1500 MB').range, '', 'a size is not a range');
});

test('matchPrompt: whole words only; -, _ and space are the same; the longer name wins', () => {
  assert.deepEqual(matchPrompt(inv, 'wikis everywhere').entities, []);
  assert.deepEqual(matchPrompt(inv, 'Wiki DB is slow').entities, ['wiki-db']);
  assert.deepEqual(matchPrompt(inv, 'wiki_db is slow').entities, ['wiki-db']);
});

test('matchPrompt: container names and Kuma monitor names find their entity', () => {
  assert.deepEqual(matchPrompt(inv, 'wiki-web-1 restarts').entities, ['wiki']);
  assert.deepEqual(matchPrompt(inv, 'CT 412 is flapping').entities, [], 'part of a monitor name is not the monitor');
  assert.deepEqual(matchPrompt(inv, 'Resolver web (CT 412) is down').entities, ['resolver']);
});

test('matchPrompt: nothing named = the hypervisor; at most 5 entities in order of appearance', () => {
  const none = matchPrompt(inv, 'everything feels sluggish');
  assert.deepEqual([none.entities, none.hosts, none.services], [[], [inv.global.environment.hypervisor], []]);
  const many = matchPrompt(inv, 'batch cache web worker-vm wiki gateway iot-hub');
  assert.deepEqual(many.entities, ['batch', 'cache', 'web', 'worker-vm', 'wiki']);
});
