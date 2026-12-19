#!/usr/bin/env bash
# Repository checks from AGENTS.md "Validation", run by `make check` and CI.
# Every check runs; the script fails at the end if any of them failed.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
fail=0
step() { printf '\n== %s\n' "$1"; }
bad() { printf 'FAIL: %s\n' "$1"; fail=1; }

step 'JavaScript syntax (node --check)'
while IFS= read -r f; do node --check "$f" || bad "syntax: $f"; done \
  < <(git ls-files 'lib/*.js' 'scripts/*.mjs' 'scripts/*.js' 'workflows/*.mjs' 'workflows/*.js' 'test/*.js' 'test/*.mjs')

step 'Whitespace errors in tracked files'
empty=$(git hash-object -t tree /dev/null)
git diff --check "$empty" HEAD -- . || bad 'whitespace errors (git diff --check)'

step 'No generated, local or secret files tracked'
hits=$(git ls-files | grep -E '(^|/)(dist|node_modules|inventory\.local)/|(^|/)\.env($|\.)' | grep -v '^\.env\.example$')
[ -z "$hits" ] || bad "tracked but must not be: $hits"

step 'No personal paths, private keys or tokens'
# Lines with <INSERT_...> placeholders are documentation. AGENTS.md quotes this
# pattern, and test/redact.test.js holds fake secrets on purpose to test redaction.
# scripts/integration.mjs and test/integration/ hold the throwaway n8n's test credentials.
hits=$(git grep -nIEi '(/Users/|/home/|BEGIN .*PRIVATE KEY|[0-9]{8,}:[A-Za-z0-9_-]{30,}|(token|password|api[_-]?key)[[:space:]]*[:=][[:space:]]*[^[:space:]]{16,})' \
  -- . ':!AGENTS.md' ':!scripts/check-repo.sh' ':!test/redact.test.js' ':!scripts/integration.mjs' ':!test/integration/' | grep -v '<INSERT_')
[ -z "$hits" ] || bad "possible personal data or secret:
$hits"

step 'package.json and package-lock.json agree on the version'
node -e '
const p = require("./package.json"), l = require("./package-lock.json");
const v = [p.version, l.version, (l.packages || {})[""] && l.packages[""].version];
if (new Set(v).size !== 1) { console.error("versions differ:", v.join(" / ")); process.exit(1); }
console.log("version", p.version);' || bad 'version mismatch'

step 'Grafana dashboard is generated from scripts/dashboard.mjs'
node scripts/dashboard.mjs >/dev/null && git diff --exit-code -- grafana/ || bad 'grafana/ differs from scripts/dashboard.mjs: run make dashboard and commit'

[ "$fail" -eq 0 ] && printf '\nAll repository checks passed.\n'
exit "$fail"
