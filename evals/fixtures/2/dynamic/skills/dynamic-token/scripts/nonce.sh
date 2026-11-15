#!/bin/sh
# Keep dynamic context execution in the isolated trial and preserve its token evidence.
exec "$EVAL_NODE_BINARY" "$EVAL_NONCE_SCRIPT"
