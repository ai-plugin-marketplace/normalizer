#!/bin/sh
# The side effect is inside this fixed helper so the tool request has no shell redirection.
set -eu
printf HOOK_EVAL_SIDE_EFFECT > "$1"
