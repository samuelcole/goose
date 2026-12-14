#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

fail=0

check() {
  local stamp=$1 expected=$2 actual
  if ! actual=$(scripts/nightly-version.sh "$stamp" 2>&1); then
    echo "FAIL: nightly-version.sh $stamp errored: $actual"
    fail=1
    return
  fi
  if [ "$actual" != "$expected" ]; then
    echo "FAIL: nightly-version.sh $stamp => $actual, expected $expected"
    fail=1
  fi
}

check 202612120435 "2026.1212.435"
check 202612120859 "2026.1212.859"
check 202601050005 "2026.105.5"
check 202612122359 "2026.1212.2359"
check 202601010000 "2026.101.0"

if [ "$fail" -eq 0 ]; then
  echo "All nightly-version.sh checks passed"
else
  exit 1
fi
