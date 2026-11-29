#!/usr/bin/env bash
# Self-test for teamctl: uses a throwaway DSH_HOME, never the real one.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
home="$(mktemp -d "${TMPDIR:-/tmp}/teamctl-selftest.XXXXXX")"
trap 'rm -rf "$home"' EXIT

run() {
  node "$here/teamctl.mjs" "$@" --dsh-home "$home"
}

echo "== enable --create"
run enable --profile selftest --create
echo "== verify"
run verify --profile selftest
echo "== idempotent enable"
run enable --profile selftest
echo "== verify --json"
json="$(run verify --profile selftest --json)"
node -e 'const value = JSON.parse(process.argv[1]); if (!value.ok || value.rows.length !== 3) process.exit(1)' "$json"
echo "== disable"
run disable --profile selftest
echo "== verify fails after disable"
if run verify --profile selftest >/dev/null 2>&1; then
  echo "FAIL: verify succeeded after disable" >&2
  exit 1
fi
echo "== re-enable"
run enable --profile selftest
echo "== start passthrough (web --help)"
node "$here/teamctl.mjs" start --profile selftest --dsh-home "$home" -- --help >/dev/null
echo "== brief"
run brief | grep -q '工人初始任务'

echo "PASS: teamctl self-test"
