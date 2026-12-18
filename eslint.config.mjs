// ESLint flat config. `make lint` / `npm run lint`.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import js from '@eslint/js';
import globals from 'globals';

const require = createRequire(import.meta.url);
const root = path.dirname(new URL(import.meta.url).pathname);

// n8n Code node bodies (workflows/code) see what scripts/inject.mjs inlines for
// "// @lib a, b": every name a lib/*.js exports. Declaring them all lets the
// linter catch a misspelt helper without parsing the markers.
const libExports = {};
for (const f of fs.readdirSync(path.join(root, 'lib')).filter((x) => x.endsWith('.js'))) {
  for (const name of Object.keys(require(path.join(root, 'lib', f)))) libExports[name] = 'readonly';
}

// What n8n gives a Code node ("Run Once for All Items").
const n8n = { $: 'readonly', $input: 'readonly', $json: 'readonly', $node: 'readonly', $env: 'readonly', $now: 'readonly',
  $execution: 'readonly', $workflow: 'readonly', $getWorkflowStaticData: 'readonly', DateTime: 'readonly', helpers: 'readonly' };

const rules = {
  'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true }],
  'no-empty': ['error', { allowEmptyCatch: true }],
  eqeqeq: ['error', 'smart'],
  'no-var': 'error',
  'prefer-const': ['error', { destructuring: 'all' }],
};

export default [
  { ignores: ['dist/**', 'node_modules/**', 'inventory.local/**'] },
  js.configs.recommended,
  { files: ['**/*.js'], languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: { ...globals.node } }, rules },
  { files: ['**/*.mjs'], languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node } }, rules },
  // a table row asserted character by character: the spaces are the columns
  { files: ['test/**'], rules: { 'no-regex-spaces': 'off' } },
  {
    files: ['workflows/code/**/*.js'],
    languageOptions: { sourceType: 'script', parserOptions: { ecmaFeatures: { globalReturn: true } }, globals: { ...n8n, ...libExports } },
  },
];
