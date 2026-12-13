'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { exploreUrl } = require('../lib/evidence');

test('builds a Grafana Explore URL for a datasource uid and query', () => {
  const u = exploreUrl('http://g:3000', 'uid1', 'up{job="x"}', 1765100000, 1765103600);
  assert.match(u, /^http:\/\/g:3000\/explore\?schemaVersion=1&panes=/);
  const panes = JSON.parse(decodeURIComponent(u.split('panes=')[1].split('&')[0]));
  const p = Object.values(panes)[0];
  assert.equal(p.datasource, 'uid1');
  assert.equal(p.queries[0].expr, 'up{job="x"}');
  assert.equal(p.range.from, '1765100000000');
  assert.equal(exploreUrl('', 'uid', 'q', 1, 2), null);
});
