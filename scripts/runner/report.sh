#!/bin/bash
# Job `report` of an analysis (.github/workflows/kairen-analysis.yml), whatever became of the run:
# posts Claude Code's report to Kairen (analysis_url, the dispatch's token in the Authorization
# header), or, when the prepare or claude job failed or the run was cancelled, why there is
# none. Either way with what Claude Code spent, for Kairen to count. It holds no credential but
# the dispatch's token, and writes nothing to GitHub.
#
# The report is Claude's result, handed on by the claude job (artifact kairen-result), and the
# reason and usage its outputs: text Claude read the repository to write. Kairen shows it as
# Markdown and nothing else; here it is only clipped and posted.
#
# A request that fails is tried again a few times; Kairen refusing the report (the analysis
# ended, or the dispatch is not the one Kairen waits for) is final. Kairen gives up on an
# analysis that never reports.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

validate_inputs
analysis_mode || fail "report.sh reports an analysis only (KAIREN_MODE=analysis)."

# Claude's report: its result's text, read as JSON by jq (never through the shell or jq's raw
# input, which can cut a multi-byte character where a long line crosses its read buffer).
report_text='first(inputs | objects | .result // "" | strings) // ""'
outcome=failed
reason=""
source=/dev/null
if [ "${KAIREN_CLAUDE_RESULT:-}" = success ] && [ -s "$RESULT_JSON" ] && jq -en "$report_text | test(\"\\\\S\")" "$RESULT_JSON" > /dev/null 2>&1; then
  outcome=succeeded
  source=$RESULT_JSON
elif [ "${KAIREN_CLAUDE_RESULT:-}" = success ]; then
  reason="Claude Code finished the analysis without writing its report."
else
  for job in prepare claude; do
    upper=$(printf '%s' "$job" | tr '[:lower:]' '[:upper:]')
    result_var="KAIREN_${upper}_RESULT"
    reason_var="KAIREN_${upper}_REASON"
    case "${!result_var:-}" in
      failure)
        reason=${!reason_var:-"The $job job failed before Kairen's runner could say why; see the run log."}
        break
        ;;
      cancelled)
        reason=${!reason_var:-"The run was cancelled or ran out of time before it finished."}
        break
        ;;
    esac
  done
  [ -n "$reason" ] || reason="The run was cancelled or ran out of time before it finished."
fi

token=$(dispatch_token)
[ -n "$token" ] || fail "The dispatch carries no usable token: Kairen's runner cannot report the analysis."
headers="$KAIREN_TEMP/kairen-report-headers"
token_headers "$headers" "$token"
payload="$KAIREN_TEMP/kairen-report.json"
usage=$(usage_checked "${KAIREN_CLAUDE_USAGE:-}")
# The commit the analysis read (the prepare job's start_sha), which its report may cite.
commit=${KAIREN_START_SHA:-}
is_sha "$commit" || commit=""
# Clipped in jq, by characters, at the most any analysis may write (ANALYSIS_PAYLOAD_REPORT_CHARS
# in analyses.ts: an extension's may carry JSON); Kairen clips the others further.
jq -n -c --arg exploration "$KAIREN_EXPLORATION_ID" --arg dispatch "$KAIREN_DISPATCH_ID" --arg outcome "$outcome" \
  --arg reason "$reason" --arg usage "$usage" --arg run "$(run_url)" --arg commit "$commit" "
  def clip(\$n): if length > \$n then .[0:\$n] + \" …\" else . end;
  ($report_text | clip(400000)) as \$report
  | {exploration_id: \$exploration, dispatch_id: \$dispatch, outcome: \$outcome, run_url: \$run}
    + (if \$outcome == \"succeeded\" then {report: \$report} else {reason: (\$reason | clip(3000))} end)
    + (if \$usage == \"\" then {} else {usage: (\$usage | fromjson)} end)
    + (if \$commit == \"\" then {} else {commit_sha: \$commit} end)" "$source" > "$payload"

# QA's screenshots first, one request each, so that they are there when the verdict is applied.
# They illustrate it: one Kairen does not take is left out, and never costs the verdict.
if live_mode && [ "$outcome" = succeeded ] && [ -d "$RESULT_SCREENSHOTS" ]; then
  sent=0
  for shot in "$RESULT_SCREENSHOTS"/*; do
    name=$(basename "$shot")
    [ "$sent" -lt "$MAX_SCREENSHOTS" ] || break
    # Checked again: the claude job, where the project's code ran, made these names and files.
    [ -f "$shot" ] && [ ! -L "$shot" ] && [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.(png|jpg|jpeg)$ ]] || continue
    [ "$(wc -c < "$shot" | tr -d ' ')" -le "$MAX_SCREENSHOT_BYTES" ] || continue
    type=image/jpeg
    [[ "$name" != *.png ]] || type=image/png
    code=$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 30 --header @"$headers" --header "Content-Type: $type" \
      --data-binary @"$shot" "$KAIREN_ANALYSIS_URL/screenshots?exploration=$KAIREN_EXPLORATION_ID&dispatch=$KAIREN_DISPATCH_ID&name=$name" 2> /dev/null) || code=000
    case "$code" in
      2??) sent=$((sent + 1)) ;;
      *) annotate notice "Kairen did not take the screenshot $name (HTTP $code)." ;;
    esac
  done
  printf 'Sent %s screenshot(s) to Kairen.\n' "$sent"
fi

attempts=${KAIREN_REPORT_ATTEMPTS:-4}
[[ "$attempts" =~ ^[1-9]$ ]] || attempts=4
wait_between=${KAIREN_REPORT_RETRY_SECONDS:-15}
[[ "$wait_between" =~ ^[0-9]{1,3}$ ]] || wait_between=15
code=000
for attempt in $(seq 1 "$attempts"); do
  code=$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 30 --header @"$headers" \
    --header 'Content-Type: application/json' --data-binary @"$payload" "$KAIREN_ANALYSIS_URL" 2> /dev/null) || code=000
  case "$code" in
    2??)
      printf 'Reported the analysis to Kairen: %s.\n' "$outcome"
      exit 0
      ;;
    400 | 401 | 403 | 404 | 410 | 413)
      annotate warning "Kairen refused the analysis's report (HTTP $code): it no longer waits for this dispatch."
      exit 0
      ;;
  esac
  [ "$attempt" -eq "$attempts" ] || sleep "$wait_between"
done
fail "Kairen's runner could not report the analysis to Kairen (HTTP $code after $attempts attempts at $KAIREN_ANALYSIS_URL)."
