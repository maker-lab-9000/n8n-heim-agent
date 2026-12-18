#!/usr/bin/env node
// The version bump a range of commits needs, by AGENTS.md "Versioning", against
// the bump package.json actually got. Usage: node scripts/check-version.mjs BASE HEAD
import { execFileSync } from 'node:child_process';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' });
const LEVEL = { none: 0, patch: 1, minor: 2, major: 3 };

/** Bump a commit needs from its message (subject and body). */
export function needed(message) {
  const [subject] = message.split('\n');
  const m = /^(\w+)(\([^)]*\))?(!)?:/.exec(subject);
  if (!m) return 'none';
  if (m[3] || /^BREAKING[ -]CHANGE:/m.test(message)) return 'major';
  if (m[1] === 'feat') return 'minor';
  if (['fix', 'perf'].includes(m[1])) return 'patch';
  return 'none';
}

/** Bump from one version to another: none | patch | minor | major | invalid. */
export function bumpOf(from, to) {
  const p = (v) => (/^(\d+)\.(\d+)\.(\d+)$/.exec(v) || []).slice(1).map(Number);
  const [a, b] = [p(from), p(to)];
  if (a.length !== 3 || b.length !== 3) return 'invalid';
  if (b[0] === a[0] && b[1] === a[1] && b[2] === a[2]) return 'none';
  if (b[0] === a[0] + 1 && b[1] === 0 && b[2] === 0) return 'major';
  if (b[0] === a[0] && b[1] === a[1] + 1 && b[2] === 0) return 'minor';
  if (b[0] === a[0] && b[1] === a[1] && b[2] === a[2] + 1) return 'patch';
  return 'invalid';
}

/** While on 0.x a breaking change bumps MINOR. */
export function required(levels, fromVersion) {
  let need = levels.reduce((x, l) => (LEVEL[l] > LEVEL[x] ? l : x), 'none');
  if (need === 'major' && fromVersion.startsWith('0.')) need = 'minor';
  return need;
}

function main() {
  const [base, head] = process.argv.slice(2);
  if (!base || !head) { console.error('usage: check-version.mjs BASE HEAD'); process.exit(2); }
  const version = (ref) => JSON.parse(git('show', `${ref}:package.json`)).version;
  const from = version(base); const to = version(head);
  const messages = git('log', '--no-merges', '--format=%B%x00', `${base}..${head}`).split('\0').map((s) => s.trim()).filter(Boolean);
  const need = required(messages.map(needed), from);
  const got = bumpOf(from, to);
  console.log(`commits need: ${need}; package.json ${from} -> ${to} (${got})`);
  if (got === 'invalid') { console.error(`${from} -> ${to} is not one MAJOR, MINOR or PATCH step.`); process.exit(1); }
  if (LEVEL[got] < LEVEL[need]) {
    console.error(`The commits need a ${need} bump (AGENTS.md "Versioning"): add a final "chore: vX.Y.Z" commit.`);
    process.exit(1);
  }
}

if (import.meta.filename === process.argv[1]) main();
