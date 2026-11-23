#!/bin/sh
# Each activation advances the private trial token and preserves it for compaction restoration.
set -eu
umask 077
: "${RUN:?RUN is required}"
count=0
if [ -f "$RUN/activations.log" ]; then count=$(wc -l < "$RUN/activations.log"); fi
token="T$((count + 1))-$(OPENSSL_CONF=/dev/null /usr/bin/openssl rand -hex 16)"
printf '%s\n' "$token" >> "$RUN/activations.log"
printf '%s\n' "$token" > "$RUN/context-token"
printf '%s\n' "$token"
