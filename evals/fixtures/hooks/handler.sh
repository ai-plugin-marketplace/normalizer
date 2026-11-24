#!/bin/sh
# Exercise the portable handler boundary: a JSON event on stdin, a JSON answer on stdout.
set -eu
mode=$1
out=$2
printf '%s\n' "${EVAL_INVOCATION_ID:-started}" >> "$out/handler.receipt"
# The receipt identifies dispatch; retaining the input makes the handler contract inspectable.
cat > "$out/handler.json"
case "$mode" in
  handler-exit) exit 17 ;;
  handler-timeout) exec /bin/sleep 20 ;;
  deny) jq -n '{decision:"block",reason:"evaluation denial"}' ;;
  allow) jq -n '{decision:"allow"}' ;;
  *) exit 64 ;;
esac
