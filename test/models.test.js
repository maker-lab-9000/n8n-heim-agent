'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { investigatorRoute, modelLabel } = require('../lib/models');

const inv = (investigator) => ({ global: { models: { investigator, providers: {
  deepseek: { model: 'deepseek/deepseek-v4-flash-0731', via: 'openrouter', cloud: true },
  mistral: { model: 'mistralai/mistral-5-flash', via: 'openrouter', cloud: true },
  claude: { model: 'claude-sonnet-5-5', cloud: true },
  local: { model: 'qwen3-8b', cloud: false },
} } } });

test('investigatorRoute: choices and fallback', () => {
  assert.deepEqual(investigatorRoute(inv({ choices: ['deepseek', 'mistral'], fallback: ['claude', 'local'] })),
    { choices: ['deepseek', 'mistral'], agentFallback: 'claude', writer: ['claude', 'local'] });
  assert.deepEqual(investigatorRoute(inv({ choices: ['deepseek'], fallback: ['local'] })),
    { choices: ['deepseek'], agentFallback: null, writer: ['local'] });
  assert.deepEqual(investigatorRoute(inv({ choices: ['mistral'] })), { choices: ['mistral'], agentFallback: null, writer: ['mistral'] },
    'no fallback: the Writer uses the default choice');
});

test('investigatorRoute: the old chain form = one choice, the rest fallback', () => {
  assert.deepEqual(investigatorRoute(inv({ chain: ['deepseek', 'claude'] })), { choices: ['deepseek'], agentFallback: 'claude', writer: ['claude'] });
  assert.deepEqual(investigatorRoute(inv({ chain: ['claude'] })), { choices: ['claude'], agentFallback: null, writer: ['claude'] });
  assert.deepEqual(investigatorRoute({ global: { models: { investigator: { chain: ['claude'] } } } }),
    { choices: ['claude'], agentFallback: null, writer: ['claude'] }, 'no providers listed');
});

test('investigatorRoute: the local model drives no tools', () => {
  assert.throws(() => investigatorRoute(inv({ choices: ['local'] })), /local.*cannot be a choice/);
  assert.throws(() => investigatorRoute(inv({ chain: ['local', 'claude'] })), /local.*cannot be a choice/);
});

test('modelLabel: the model id without its vendor; the key when unknown', () => {
  const i = inv({ chain: ['claude'] });
  assert.equal(modelLabel(i, 'mistral'), 'mistral-5-flash');
  assert.equal(modelLabel(i, 'claude'), 'claude-sonnet-5-5');
  assert.equal(modelLabel(i, 'nope'), 'nope');
});
