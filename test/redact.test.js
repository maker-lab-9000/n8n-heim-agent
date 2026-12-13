'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { redactText, redactObject } = require('../lib/redact');
const cfg = { patterns: ['secret-project-\\w+'], ha_entity_denylist: ['person.*', 'device_tracker.*'], keep_lan_ips: true };

test('removes tokens, keys, passwords, auth headers, emails', () => {
  const t = redactText([
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
    'PVEAPIToken=prometheus@pve!ro=1234abcd-1234-1234-1234-1234567890ab',
    'password=hunter22 api_key: "sk-ant-api03-AAAA"',
    'mail sample@example.com about secret-project-falcon',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijk',
  ].join('\n'), cfg);
  assert.doesNotMatch(t, /abcdefghijklmnopqrstuvwxyz123456|1234abcd-1234|hunter22|sk-ant|sample@example|falcon|eyJhbGci/);
  assert.match(t, /\[REDACTED/);
});

test('keeps LAN IPs unless told otherwise; public IPs always masked', () => {
  assert.match(redactText('from 10.0.0.24 and 8.8.8.8', cfg), /10\.0\.0\.24.*\[IP\]/);
  assert.doesNotMatch(redactText('from 10.0.0.24', Object.assign({}, cfg, { keep_lan_ips: false })), /10\.0\.0\.24/);
});

test('redactObject drops denylisted HA entities and redacts strings deeply', () => {
  const o = redactObject({ states: [{ entity_id: 'person.sample', state: 'home' }, { entity_id: 'sensor.cpu', state: '40', attributes: { token: 'abc', note: 'password=x1' } }] }, cfg);
  assert.equal(o.states.length, 1);
  assert.equal(o.states[0].attributes.token, '[REDACTED]');
  assert.match(o.states[0].attributes.note, /REDACTED/);
});
