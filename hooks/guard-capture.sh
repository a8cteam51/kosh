#!/bin/sh
# Plugin hooks run on every shell and edit call in every project, so Node starts only when a rule in guard-capture.js could match.
input=$(cat)
# The guard reads only command/file_path (Claude Code) and CommandLine/Path/TargetFile (Antigravity), so the transcript path (always .jsonl), the cwd and an edit's text never count. A key quoted inside a JSON string is escaped, so only real keys match.
# When Antigravity passes toolCall.args as a JSON string, its inner keys are escaped, so skip the pre-filter and let Node (or the no-node deny) handle it.
if ! { printf '%s' "$input" | grep -qE '"toolCall"[[:space:]]*:' && printf '%s' "$input" | grep -qE '"args"[[:space:]]*:[[:space:]]*"'; }; then
  printf '%s' "$input" \
    | grep -oE '"(file_path|command|Path|TargetFile|CommandLine)"[[:space:]]*:[[:space:]]*"([^"\\]|\\.)*"' \
    | grep -qiE 'capture|links|jsonl|kosh-reports' || exit 0
fi
if ! command -v node >/dev/null 2>&1; then
  if printf '%s' "$input" | grep -qE '"toolCall"[[:space:]]*:'; then
    printf '%s\n' '{"decision":"deny","reason":"Blocked: kosh'\''s capture guard needs node on PATH to check this call."}'
    exit 0
  fi
  echo "Blocked: kosh's capture guard needs node on PATH to check this call." >&2
  exit 2
fi
printf '%s' "$input" | node "$(dirname "$0")/guard-capture.js"
