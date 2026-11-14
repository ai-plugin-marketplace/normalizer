#!/bin/sh
# Keep dynamic context execution in the isolated trial and preserve its token evidence.
exec node "$EVAL_NONCE_SCRIPT"
