#!/bin/bash
# Usage: run-goose.sh <label> <start url or -> <prompt>
# goose (stock 1.62) + chatgpt_codex/gpt-6.2-sol, no built-in extensions, only firefox-pane.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); SPIKE=$(dirname "$HERE")
LABEL=$1; START=$2; PROMPT=$3
RUN=$SPIKE/runs/$LABEL; rm -rf "$RUN"; mkdir -p "$RUN/root/config/chatgpt_codex" "$RUN/home" "$RUN/xdg" "$RUN/profile"
cat > "$RUN/root/config/config.yaml" <<YAML
GOOSE_PROVIDER: chatgpt_codex
GOOSE_MODEL: gpt-6.2-sol
GOOSE_MODE: ${GOOSE_MODE:-auto}
GOOSE_TELEMETRY_ENABLED: false
extensions: {}
YAML
install -m 600 "${CODEX_TOKENS:?set CODEX_TOKENS to a chatgpt_codex tokens.json}" "$RUN/root/config/chatgpt_codex/tokens.json"
EXT="env FFX_PROFILE=$RUN/profile SPIKE_LOG=$RUN/calls.jsonl FFX_HOLD_MS=${FFX_HOLD_MS:-10000} ${START:+$( [ "$START" != - ] && echo FFX_START_URL=$START)} /opt/homebrew/bin/node $HERE/firefox-pane-mcp.mjs"
T0=$(python3 -c 'import time;print(int(time.time()*1000))')
env -i HOME="$RUN/home" PATH=/opt/homebrew/bin:/usr/bin:/bin GOOSE_PATH_ROOT="$RUN/root" XDG_CONFIG_HOME="$RUN/xdg" GOOSE_DISABLE_KEYRING=1 \
  /opt/homebrew/bin/goose run --no-session --max-turns 12 --with-extension "$EXT" -t "$PROMPT" > "$RUN/out.txt" 2>&1
echo "goose_exit=$?" >> "$RUN/out.txt"
T1=$(python3 -c 'import time;print(int(time.time()*1000))')
echo "{\"label\":\"$LABEL\",\"wall_ms\":$((T1-T0)),\"t0\":$T0}" > "$RUN/timing.json"
rm -f "$RUN/root/config/chatgpt_codex/tokens.json"
cat "$RUN/timing.json"; tail -15 "$RUN/out.txt"
