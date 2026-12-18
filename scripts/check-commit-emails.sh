#!/usr/bin/env bash
# Fails when a commit in the range has an author or committer address that is
# not a GitHub noreply one: a personal address in a public commit cannot be
# taken back without rewriting history. Usage: check-commit-emails.sh BASE..HEAD
set -euo pipefail
range="${1:?usage: $0 BASE..HEAD}"
bad=$(git log --format='%h %ae %ce' "$range" | awk '{
  for (i = 2; i <= 3; i++) if ($i !~ /@users\.noreply\.github\.com$/ && $i != "noreply@github.com") { print; next } }')
if [ -n "$bad" ]; then
  echo "Commits with a personal email address (set user.email to your GitHub noreply address and amend):"
  echo "$bad"
  exit 1
fi
echo "All commits in $range use GitHub noreply addresses."
