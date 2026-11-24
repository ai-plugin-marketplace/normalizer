/** Renders the portable shell dispatcher for the version 1 hook contract. */
import { escapeForShSingleQuotes } from '../shell-quoting.js';
import type { PortableHook } from './declaration.js';

/** Host-specific hooks and documented context limits consumed by the dispatcher. */
export type FrontDoorConfig = Readonly<
  Record<
    string,
    {
      readonly hooks: readonly PortableHook[];
      readonly limits?: Readonly<Record<string, number>>;
      readonly units?: Readonly<Record<string, string>>;
    }
  >
>;

/** Render a self-contained dispatcher; handler paths and arguments are data, never shell code. */
export function renderFrontDoor(config: FrontDoorConfig): string {
  const serialized = escapeForShSingleQuotes(JSON.stringify(config));
  return `#!/bin/sh
# Dispatch portable hook handlers and translate their answers to the host protocol.
# The version 1 contract is documented in unified-model sections 6.2 and 6.7.
command -v jq >/dev/null 2>&1 || { printf '%s\\n' 'hook front door: jq is required' >&2; exit 1; }
host=\x24{1:-}
moment=\x24{2:-}
root=\x24(CDPATH= cd "\x24(dirname "\x240")/.." && pwd -P) || exit 1
tmp=\x24(mktemp -d "\x24{TMPDIR:-/tmp}/portable-hooks.XXXXXX") || exit 1
trap 'rm -rf "\x24tmp"' EXIT HUP INT TERM
printf '%s' '${serialized}' > "\x24tmp/config"
cat > "\x24tmp/native"
# Translate the documented common fields and retain the host's input object verbatim.
if ! jq -ce --arg host "\x24host" --arg moment "\x24moment" '
  if (.session_id | type) != "string" or (.cwd | type) != "string" or (.cwd | startswith("/") | not) then error("invalid common input") else . end |
  {version: 1, host: \x24host, moment: \x24moment, session: .session_id, cwd: .cwd} +
  (if \x24moment == "before-tool" then
    if (.tool_name | type) != "string" or (.tool_input | type) != "object" then error("invalid tool input") else . end |
    .tool_name as \x24native |
    {nativeTool: \x24native, input: .tool_input, tool:
      (if \x24native == "Bash" then "shell"
       elif (["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"] | index(\x24native)) != null then "file-edit"
       elif (\x24native | startswith("mcp__")) then (\x24native | sub("^mcp__"; "") | sub("__"; "/"))
       else \x24native end)}
   else {} end)
' "\x24tmp/native" > "\x24tmp/event"; then
  printf '%s\\n' 'hook front door: invalid host event' >&2; exit 1
fi
jq -c --arg host "\x24host" --arg moment "\x24moment" --slurpfile event "\x24tmp/event" '
  [. [\x24host].hooks[]? | select(.moment == \x24moment) |
    select(\x24moment != "before-tool" or (.tools | index(\x24event[0].tool)) != null)]
' "\x24tmp/config" > "\x24tmp/hooks" || exit 1
count=\x24(jq 'length' "\x24tmp/hooks")
# Each independent handler receives the same event and is supervised separately. Results are
# collected by declaration index, so completion order cannot change composition.
run_one() {
  index=\x241
  item=\x24(jq -c ".[\x24index]" "\x24tmp/hooks")
  handler=\x24(printf '%s' "\x24item" | jq -r '.handler')
  timeout=\x24(printf '%s' "\x24item" | jq -r '.timeout')
  "\x24root/\x24handler" < "\x24tmp/event" > "\x24tmp/out.\x24index" 2> "\x24tmp/err.\x24index" &
  child=\x24!
  ( sleep "\x24timeout"; kill -KILL "\x24child" 2>/dev/null ) >/dev/null 2>&1 &
  timer=\x24!
  wait "\x24child"
  status=\x24?
  kill "\x24timer" 2>/dev/null || :
  wait "\x24timer" 2>/dev/null || :
  printf '%s' "\x24status" > "\x24tmp/status.\x24index"
}
i=0
while [ "\x24i" -lt "\x24count" ]; do run_one "\x24i" & i=\x24((i + 1)); done
wait
printf '%s' '[]' > "\x24tmp/answers"
i=0
while [ "\x24i" -lt "\x24count" ]; do
  item=\x24(jq -c ".[\x24i]" "\x24tmp/hooks")
  id=\x24(printf '%s' "\x24item" | jq -r '.id')
  if [ "\x24(cat "\x24tmp/status.\x24i")" = 0 ] && jq -se --argjson hook "\x24item" '
    length == 1 and (.[0] | type == "object" and
    (if has("decision") then (.decision == "allow" or .decision == "block") else true end) and
    (if has("reason") then (.reason | type == "string") else true end) and
    (if has("context") then (.context | type == "string") else true end) and
    (if .decision == "block" then (\x24hook.powers | index("block")) != null else true end) and
    (if (.context // "") != "" then (\x24hook.powers | index("add-context")) != null else true end))
  ' "\x24tmp/out.\x24i" >/dev/null 2>&1; then
    answer=\x24(jq -sc '.[0] | {decision: (.decision // "allow"), reason: (.reason // ""), context: (.context // "")}' "\x24tmp/out.\x24i")
  else
    printf 'hook %s failed or returned an invalid answer\\n' "\x24id" >&2
    if printf '%s' "\x24item" | jq -e '.powers | index("block") != null' >/dev/null; then
      answer=\x24(jq -nc --arg id "\x24id" '{decision:"block",reason:("Hook " + \x24id + " failed"),context:""}')
    else answer='{"decision":"allow","reason":"","context":""}'; fi
  fi
  jq --argjson answer "\x24answer" '. + [\x24answer]' "\x24tmp/answers" > "\x24tmp/next" && mv "\x24tmp/next" "\x24tmp/answers"
  i=\x24((i + 1))
done
limit=\x24(jq -r --arg host "\x24host" --arg moment "\x24moment" '.[\x24host].limits[\x24moment] // 0' "\x24tmp/config")
unit=\x24(jq -r --arg host "\x24host" --arg moment "\x24moment" '.[\x24host].units[\x24moment] // "code-points"' "\x24tmp/config")
jq -n --slurpfile answers "\x24tmp/answers" --arg moment "\x24moment" --argjson limit "\x24limit" --arg unit "\x24unit" '
  (\x24answers[0] | map(select(.context != "") | .context) | join("\\n\\n")) as \x24joined |
  "\\n[context truncated]" as \x24marker |
  # Codex measures its approximate token threshold as four UTF-8 bytes per token.
  def prefixbytes(\x24max):
    . as \x24s | def search(\x24lo; \x24hi):
      if \x24lo >= \x24hi then \x24lo else ((\x24lo + \x24hi + 1) / 2 | floor) as \x24mid |
        if (\x24s[0: \x24mid] | utf8bytelength) <= \x24max then search(\x24mid; \x24hi) else search(\x24lo; \x24mid - 1) end end;
    \x24s[0:search(0; (\x24s | length))];
  (if \x24limit == 0 then \x24joined
   elif \x24unit == "codex-estimated-tokens" then
     (\x24limit * 4) as \x24bytes |
     if (\x24joined | utf8bytelength) <= \x24bytes then \x24joined
     elif (\x24marker | utf8bytelength) <= \x24bytes then (\x24joined | prefixbytes(\x24bytes - (\x24marker | utf8bytelength))) + \x24marker
     else (\x24marker | prefixbytes(\x24bytes)) end
   elif (\x24joined | length) <= \x24limit then \x24joined
   elif \x24limit >= (\x24marker | length) then \x24joined[0:(\x24limit - (\x24marker | length))] + \x24marker
   else \x24marker[0:\x24limit] end) as \x24context |
  (\x24answers[0] | map(select(.decision == "block")) | first // null) as \x24block |
  {hookSpecificOutput: ({hookEventName: (if \x24moment == "before-tool" then "PreToolUse" else "SessionStart" end)} +
    (if \x24context != "" then {additionalContext: \x24context} else {} end) +
    (if \x24block != null and \x24moment == "before-tool" then {permissionDecision:"deny",permissionDecisionReason:\x24block.reason} else {} end))}
'
`;
}
