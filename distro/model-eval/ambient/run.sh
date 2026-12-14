#!/bin/sh
# Runs the ambient demo N times with resource sampling (SKK-233).
#   run.sh <out dir> <runs> <sample pattern> -- <demo args...>
out=$1; runs=$2; pat=$3; shift 4
mkdir -p "$out"
here=$(cd "$(dirname "$0")" && pwd)
desk="$here/../../../ui/desktop"
"$here/sample.sh" "$out/resources.tsv" "$pat" & sampler=$!
trap 'kill $sampler 2>/dev/null' EXIT INT TERM
i=1
while [ $i -le $runs ]; do
  start=$(date +%s)
  (cd "$desk" && npx tsx src/skink/ambient/demo.ts "$@" --out "$out/report-$i.json") > "$out/run-$i.log" 2>&1
  echo "run=$i exit=$? s=$(( $(date +%s) - start ))" >> "$out/runs.txt"
  i=$((i + 1))
done
node "$here/score.mjs" "$out"/report-*.json > "$out/score.txt" 2>&1
echo "score_exit=$?" >> "$out/runs.txt"
