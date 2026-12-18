import test from 'node:test';
import assert from 'node:assert/strict';
import { needed, bumpOf, required } from '../scripts/check-version.mjs';

test('the bump a commit needs follows its Conventional Commit type', () => {
  assert.equal(needed('feat: new row'), 'minor');
  assert.equal(needed('feat(trends): new row'), 'minor');
  assert.equal(needed('fix: wrong query'), 'patch');
  assert.equal(needed('perf: faster'), 'patch');
  assert.equal(needed('docs: readme'), 'none');
  assert.equal(needed('chore: v0.2.1'), 'none');
  assert.equal(needed('Merge pull request #9'), 'none');
  assert.equal(needed('feat!: drop a setting'), 'major');
  assert.equal(needed('refactor: x\n\nBREAKING CHANGE: settings renamed'), 'major');
});

test('a version step is one MAJOR, MINOR or PATCH bump with the lower parts reset', () => {
  assert.equal(bumpOf('0.2.1', '0.2.1'), 'none');
  assert.equal(bumpOf('0.2.1', '0.2.2'), 'patch');
  assert.equal(bumpOf('0.2.1', '0.3.0'), 'minor');
  assert.equal(bumpOf('0.2.1', '1.0.0'), 'major');
  assert.equal(bumpOf('0.2.1', '0.3.1'), 'invalid', 'MINOR resets PATCH');
  assert.equal(bumpOf('0.2.1', '0.2.0'), 'invalid', 'never backwards');
});

test('the highest need wins; on 0.x a breaking change needs MINOR', () => {
  assert.equal(required(['none', 'patch', 'minor'], '0.2.1'), 'minor');
  assert.equal(required(['none'], '0.2.1'), 'none');
  assert.equal(required(['major'], '0.2.1'), 'minor');
  assert.equal(required(['major'], '1.4.0'), 'major');
});
