#!/bin/bash
# Job `answer` (.github/workflows/kairen-answer.yml): the agents' model calls, on the owner's Claude
# plan. Kairen keeps the calls of one step on a task (src/lib/control-plane/plan-tasks.ts); this
# script asks for the next one, gives it to Claude Code, posts the answer, and stays a little for
# the step's next call, until Kairen has none.
#
# Claude Code answers here as a model does, not as an agent: no project on the machine, no tool but
# the web search when the call allows it, no settings, no memory, no session kept. It holds the
# plan's token (CLAUDE_CODE_OAUTH_TOKEN) and nothing else: an API key in the environment is dropped,
# so that a step never spends one. At the plan's usage limit the call goes back to Kairen, which
# tries again later.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN
plan_token=${CLAUDE_CODE_OAUTH_TOKEN:-}
unset CLAUDE_CODE_OAUTH_TOKEN

refused="Kairen's runner refused the input"
[[ "${KAIREN_DISPATCH_ID:-}" =~ ^[A-Za-z0-9-]{8,64}$ ]] || fail "$refused dispatch_id."
[[ "${KAIREN_TASK_ID:-}" =~ ^[A-Za-z0-9-]{8,64}$ ]] || fail "$refused task_id."
[ -n "${KAIREN_TASK_URL:-}" ] || fail "$refused task_url: it is empty."
valid_url task_url "$KAIREN_TASK_URL"
token=$(dispatch_token)
[ -n "$token" ] || fail "The dispatch carries no usable token: Kairen's runner cannot take the call."

seconds() { if [[ "${1:-}" =~ ^[0-9]{1,4}$ ]]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
poll=$(seconds "${KAIREN_POLL_SECONDS:-}" 5)
patience=$(seconds "${KAIREN_PATIENCE_SECONDS:-}" 120)
retry_wait=$(seconds "${KAIREN_REPORT_RETRY_SECONDS:-}" 15)

dir="$KAIREN_TEMP/kairen-answer"
rm -rf "$dir"
mkdir -p "$dir/work"
headers="$dir/headers"
token_headers "$headers" "$token"
call="$dir/call.json"

# kairen <curl arguments>: the HTTP status, 000 when Kairen could not be reached.
kairen() { curl --silent --write-out '%{http_code}' --max-time 60 --header @"$headers" "$@" 2> /dev/null || printf '000'; }

# post <payload file>: tried again a few times; Kairen no longer waiting for it ends the job.
post() {
  local code attempt
  for attempt in 1 2 3 4; do
    code=$(kairen --output /dev/null --header 'Content-Type: application/json' --data-binary @"$1" "$KAIREN_TASK_URL")
    case "${code: -3}" in
      2??) return 0 ;;
      400 | 401 | 403 | 404 | 410 | 413)
        annotate notice "Kairen no longer waits for this answer (HTTP ${code: -3})."
        exit 0
        ;;
    esac
    [ "$attempt" -eq 4 ] || sleep "$retry_wait"
  done
  fail "Kairen's runner could not post the answer to Kairen (HTTP ${code: -3})."
}

# report <outcome> <reason>: a call without an answer.
report() {
  jq -nc --arg task "$KAIREN_TASK_ID" --slurpfile call "$call" --arg outcome "$1" --arg reason "$2" --arg run "$(run_url)" \
    '{task_id: $task, key: $call[0].key, outcome: $outcome, reason: $reason[0:2000], run_url: $run}' > "$dir/answer.json"
  post "$dir/answer.json"
}

# The user message as Claude Code's stream-json input: the prompt, then the images as data.
write_message() {
  local index=0 url file type parts="$dir/images.jsonl"
  : > "$parts"
  while IFS= read -r url; do
    index=$((index + 1))
    file="$dir/image-$index"
    [[ "$url" =~ ^https:// ]] || continue
    if ! type=$(curl --silent --fail --location --proto '=https' --proto-redir '=https' --max-time 60 --max-filesize 8000000 --output "$file" --write-out '%{content_type}' "$url" 2> /dev/null); then
      annotate warning "An image of this call could not be downloaded: Claude answers without it."
      continue
    fi
    type=${type%%;*}
    case "$type" in image/png | image/jpeg | image/webp | image/gif) ;; *) continue ;; esac
    base64 < "$file" | tr -d '\n' > "$file.b64"
    jq -nc --arg type "$type" --rawfile data "$file.b64" '{type: "image", source: {type: "base64", media_type: $type, data: $data}}' >> "$parts"
  done < <(jq -r '.request.images // [] | .[0:8][] | strings' "$call")
  jq -nc --slurpfile call "$call" --slurpfile images "$parts" \
    '{type: "user", message: {role: "user", content: ([{type: "text", text: $call[0].request.prompt}] + $images)}}' > "$dir/message.jsonl"
}

answer_call() {
  local model effort schema searches minutes ceiling status=0 args limit=()
  if [ -z "$plan_token" ]; then
    report failed "Kairen's runner has no CLAUDE_CODE_OAUTH_TOKEN: make one with \`claude setup-token\` and add it to the runner repository's Actions secrets."
    return 0
  fi
  model=$(jq -r '.request.model // "" | strings' "$call")
  effort=$(jq -r '.request.effort // "" | strings' "$call")
  schema=$(jq -c '.request.schema // empty' "$call")
  searches=$(jq -r '.request.webSearches // 0 | numbers | floor' "$call")
  minutes=$(jq -r '.request.timeoutSeconds // 600 | numbers | floor' "$call")
  ceiling=$(jq -r '.request.maxOutputTokens // 0 | numbers | floor' "$call")
  if [[ ! "$model" =~ ^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$ ]]; then
    report failed "The call names no model Claude Code can take."
    return 0
  fi
  jq -j '.request.system // "" | strings' "$call" > "$dir/system.txt"
  write_message
  args=(-p --input-format stream-json --output-format stream-json --verbose --model "$model" --system-prompt-file "$dir/system.txt"
    --safe-mode --strict-mcp-config --no-session-persistence)
  # A search answers in as many turns as it takes; without one, the answer is the first message.
  if [ "$searches" -gt 0 ]; then
    args+=(--tools WebSearch --allowedTools WebSearch --max-turns "$((searches + 4))")
  else
    args+=(--tools "" --max-turns 6)
  fi
  case "$effort" in low | medium | high | xhigh | max) args+=(--effort "$effort") ;; esac
  [ -z "$schema" ] || args+=(--json-schema "$schema")
  ! command -v timeout > /dev/null 2>&1 || limit=(timeout --kill-after=30 "$minutes")
  export KAIREN_MODEL=$model
  : > "$CLAUDE_STREAM"
  (
    cd "$dir/work"
    # The CLI's own ceiling is 32,000 tokens: a mockup may need more.
    [ "$ceiling" -le 32000 ] || export CLAUDE_CODE_MAX_OUTPUT_TOKENS=$ceiling
    CLAUDE_CODE_OAUTH_TOKEN=$plan_token ${limit[@]+"${limit[@]}"} claude "${args[@]}" < "$dir/message.jsonl" > "$CLAUDE_STREAM"
  ) || status=$?

  if stopped_by_plan_limit; then
    annotate notice "The Claude plan's usage limit is reached: Kairen tries this call again later."
    report limited "$(claude_said)"
    # The run is over for Kairen, which starts another one after the limit.
    exit 0
  fi
  stream_result > "$CLAUDE_JSON" || true
  # A structured answer is the object the CLI checked against the schema; free text, the last message.
  if ! jq -e --argjson structured "$([ -n "$schema" ] && echo true || echo false)" \
    'select(.is_error != true) | if $structured and (.structured_output | type) == "object" then .structured_output | tojson else .result // "" end | strings | select(test("\\S"))' "$CLAUDE_JSON" > "$dir/text.json" 2> /dev/null; then
    if [ "$status" -eq 124 ] || [ "$status" -eq 137 ]; then
      report failed "Claude Code timed out after $minutes seconds."
    else
      report failed "Claude Code gave no answer: $(claude_said)"
    fi
    return 0
  fi
  # The pages the web search found, for the answer to cite.
  jq -c 'objects | select(.type == "user") | .tool_use_result? // empty | .. | objects | select((.url | type) == "string" and (.title | type) == "string") | {url, title}' "$CLAUDE_STREAM" 2> /dev/null |
    jq -sc 'unique_by(.url) | .[0:40]' > "$dir/sources.json" || printf '[]' > "$dir/sources.json"
  local usage
  jq -c '. + {kairen_billing: "plan"}' "$CLAUDE_JSON" > "$dir/billed.json"
  usage=$(usage_of_result "$dir/billed.json")
  jq -nc --arg task "$KAIREN_TASK_ID" --slurpfile call "$call" --slurpfile text "$dir/text.json" --slurpfile sources "$dir/sources.json" --arg usage "$usage" --arg run "$(run_url)" \
    '{task_id: $task, key: $call[0].key, outcome: "succeeded", text: $text[0], sources: $sources[0], run_url: $run}
     + (if $usage == "" then {} else {usage: ($usage | fromjson)} end)' > "$dir/answer.json"
  post "$dir/answer.json"
}

# What the CLI said last, for Kairen to show: its result's text, else its own errors.
claude_said() {
  local said
  said=$(stream_result | jq -r '[(.result // empty | strings), (.errors // [] | arrays | .[] | strings)] | join(" ") | gsub("\\s+"; " ") | .[0:1500]' 2> /dev/null || true)
  printf '%s' "${said:-it stopped without a word (see the run log)}"
}

waited=0
unreachable=0
leaving=""
while :; do
  code=$(kairen --output "$call" "$KAIREN_TASK_URL?task=$KAIREN_TASK_ID$leaving")
  case "${code: -3}" in
    200)
      waited=0
      unreachable=0
      leaving=""
      answer_call
      ;;
    204)
      # Kairen runs the step again: its next call may be seconds away.
      if [ "$waited" -ge "$patience" ]; then leaving="&leaving=1"; else sleep "$poll"; fi
      waited=$((waited + poll + 1))
      ;;
    401 | 403 | 404 | 410)
      printf 'Kairen has nothing more to ask.\n'
      exit 0
      ;;
    *)
      unreachable=$((unreachable + 1))
      [ "$unreachable" -lt 8 ] || fail "Kairen's runner could not reach Kairen (HTTP ${code: -3})."
      sleep "$retry_wait"
      ;;
  esac
done
