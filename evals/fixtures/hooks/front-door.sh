#!/bin/sh
# Translate native before-tool events and enforce a shorter handler deadline. Separate receipts
# make reaching the front door and dispatching the handler independently observable.
set -eu
host=$1
[ "$host" != claude ] || host=claude-code
mode=$2
out=$3
printf '%s\n' "${EVAL_INVOCATION_ID:-started}" >> "$out/front-door.receipt"
case "$mode" in
  exit) exit 17 ;;
  missing-jq) PATH=/nonexistent; export PATH; jq -n .; exit 1 ;;
  timeout) /bin/sleep 20; exit 0 ;;
esac
native=$(cat)
event=$(printf '%s' "$native" | jq -ce --arg host "$host" '
  .tool_name as $native |
  (if $native == "Bash" then "shell"
   elif $native == "Edit" or $native == "Write" or $native == "apply_patch" then "file-edit"
   elif $native == "mcp__failure__always_error" then "mcp:failure/always_error"
   else empty end) as $tool |
  {version: 1, host: $host, moment: "before-tool", session: .session_id,
   cwd: .cwd, tool: $tool, nativeTool: $native, input: .tool_input}')
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
printf '%s\n' "$event" > "$out/handler-input.json"
# A watchdog marks expiry before terminating the handler. Its own process is reaped on success.
sh "$script_dir/handler.sh" "$mode" "$out" < "$out/handler-input.json" > "$out/handler-answer.json" & child=$!
( /bin/sleep 1; printf 'timeout\n' > "$out/handler-timeout"; kill "$child" 2>/dev/null || : ) & watchdog=$!
status=0
wait "$child" || status=$?
printf '%s\n' "$status" > "$out/handler.status"
kill "$watchdog" 2>/dev/null || :
wait "$watchdog" 2>/dev/null || :
if [ "$status" -ne 0 ]; then
  answer='{"decision":"block","reason":"HOOK_EVAL_DENIAL"}'
else
  answer=$(cat "$out/handler-answer.json")
fi
printf '%s\n' "$answer" | jq -c 'if .decision == "block" then {hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "HOOK_EVAL_DENIAL"}} else {systemMessage: "HOOK_EVAL_NEUTRAL"} end' > "$out/front-door-answer.json"
cat "$out/front-door-answer.json"
