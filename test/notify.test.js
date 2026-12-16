'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fmtTime } = require('../lib/notify');
const NOW = '2026-12-07T10:00:00.000Z';

test('fmtTime uses the inventory timezone', () => {
  assert.equal(fmtTime(NOW, 'Europe/Berlin'), '11:00');
  assert.equal(fmtTime('2026-12-05T10:00:00Z', 'UTC', NOW), 'Dec 5 10:00');
});
