#!/bin/sh
# Each activation emits a fresh token and appends the same value to trial evidence.
# Generate randomness in the system tool so dynamic context does not depend on Node startup.
set -eu
# Receipts may contain trial evidence and must be private regardless of the caller umask.
umask 077
: "${RUN:?RUN is required}"
nonce=$(OPENSSL_CONF="${0%/*}/openssl.cnf" /usr/bin/openssl rand -hex 16)
token="CANARY_DYNAMIC_$nonce"
printf '%s\n' "$token" >> "$RUN/nonce.log"
printf '%s\n' "$token"
