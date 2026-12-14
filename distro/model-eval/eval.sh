#!/bin/bash
# Runs Skink's model eval. See README.md.
#
#   eval.sh [-r repeats] [-o out dir] [-g goose binary] <provider>:<model> ...
#
#   local:<repo>:<quant>   download into a throwaway cache, test, delete
#   ollama:<name>          a model already pulled into Ollama (never pulled here)
#   <provider>:<model>     any other goose provider; pass its settings by
#                          naming their variables in EVAL_PASS_ENV
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
REPEAT=3
OUT="$HOME/.skink-dev/model-eval"
GOOSE=/Applications/Skink.app/Contents/Resources/bin/goose
while getopts "r:o:g:" opt; do
  case $opt in
    r) REPEAT=$OPTARG ;;
    o) OUT=$OPTARG ;;
    g) GOOSE=$OPTARG ;;
    *) sed -n '2,10p' "$0"; exit 2 ;;
  esac
done
shift $((OPTIND - 1))
[ $# -gt 0 ] || { sed -n '2,10p' "$0"; exit 2; }
[ -x "$GOOSE" ] || { echo "No goose at $GOOSE; pass one with -g." >&2; exit 2; }

NODE_DIR="$(dirname "$(command -v node)")"
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/skink-model-eval.XXXXXX")
trap 'rm -rf "$ROOT"' EXIT
mkdir -p "$ROOT/home" "$ROOT/config/skills/web-search"
node -e 'process.stdout.write(require(process.argv[1]).webSearchSkill)' "$HERE/skink-agent.json" \
  > "$ROOT/config/skills/web-search/SKILL.md"

# Only the toolchain, the throwaway data dir and named provider settings reach
# goose: a model looking for an answer may read its environment.
BASE_ENV=(env -i HOME="$ROOT/home" PATH="$NODE_DIR:/usr/bin:/bin" GOOSE_PATH_ROOT="$ROOT" GOOSE_DISABLE_KEYRING=1)
for name in ${EVAL_PASS_ENV:-}; do BASE_ENV+=("$name=${!name-}"); done

STAMP=$(date +%Y-%m-%d)
VERSION=$("$GOOSE" --version 2>/dev/null | head -1 | xargs)
SUMMARY="$OUT/summary.md"
mkdir -p "$OUT"
[ -f "$SUMMARY" ] || printf '| date | model | download | %s | median secs | goose |\n|---|---|---|%s---|---|\n' \
  "$(node -e 'console.log(require(process.argv[1]).map((t) => t.id).join(" | "))' "$HERE/tasks.js")" \
  "$(node -e 'console.log("---|".repeat(require(process.argv[1]).length))' "$HERE/tasks.js")" > "$SUMMARY"

run_model() {
  local provider=$1 model=$2 label=$3 size=$4
  for r in $(seq 1 "$REPEAT"); do
    local dir="$OUT/$STAMP-$label/r$r"
    rm -rf "$dir"; mkdir -p "$dir"
    node "$HERE/prompts.js" "$dir" || exit 1
    for prompt in "$dir"/*.prompt; do
      local id; id=$(basename "$prompt" .prompt)
      local start=""; [ -f "$dir/$id.start" ] && start=$(cat "$dir/$id.start")
      local xdg; xdg=$(mktemp -d)
      local s; s=$(date +%s)
      "${BASE_ENV[@]}" XDG_CONFIG_HOME="$xdg" GOOSE_PROVIDER="$provider" GOOSE_MODEL="$model" \
        FAKEWEB_LOG="$dir/$id.calls.jsonl" FAKEWEB_START="$start" \
        timeout 300 "$GOOSE" run --no-session --no-profile --max-turns 8 --with-extension "$HERE/pages" \
        --output-format json -t "$(cat "$prompt")" > "$dir/$id.out.json" 2> "$dir/$id.err.txt" < /dev/null
      echo "exit=$? secs=$(( $(date +%s) - s ))" > "$dir/$id.meta"
      rm -rf "$xdg"
    done
    node "$HERE/score.js" "$dir" > "$dir/score.json"
    node -e 'console.log(process.argv[2], require(process.argv[1]).map((x) => `${x.id}:${x.pass ? "PASS" : "fail"}(${x.secs}s)`).join(" "))' \
      "$dir/score.json" "$label/r$r"
  done
  node "$HERE/summarize.js" "$OUT/$STAMP-$label" "$STAMP" "$provider:$model" "$size" "$VERSION" >> "$SUMMARY"
  tail -1 "$SUMMARY"
}

for spec in "$@"; do
  provider=${spec%%:*} model=${spec#*:}
  label=$(echo "$spec" | tr '/:' '__')
  echo "### $spec $(date +%T)"
  size=""
  if [ "$provider" = local ]; then
    "${BASE_ENV[@]}" "$GOOSE" local-models download "$model" 2>&1 | tr '\r' '\n' | grep -v '%' | tail -1
    size=$(du -sh "$ROOT/home" | cut -f1)
  fi
  run_model "$provider" "$model" "$label" "$size"
  [ "$provider" = local ] && "${BASE_ENV[@]}" "$GOOSE" local-models delete "$model" < /dev/null > /dev/null 2>&1
done
echo "Results: $SUMMARY"
