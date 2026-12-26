#!/bin/bash
# Job `finish`, its report-failure step (GH_TOKEN: a token minted for it that can comment on the project's
# issues and pull requests): runs when a job failed or the run was cancelled, after a valid
# hand-over, and says why on the thread Kairen posted the task on, so the mission shows it
# without anyone opening the run. The one failure path: the other jobs only record a reason
# (reason.sh, their output `reason`). It never pushes, so a failed run leaves the project
# repository as it found it, or, when only the pull request failed after the push, with the
# pushed branch the reason names.
#
# The workflow passes each job's result and reason as KAIREN_<JOB>_RESULT and _REASON (for
# deliver, what its steps in the finish job came to); the first that did not succeed is the one
# to report. The claude job's reason is text Claude's
# commands could have written: it is posted, defused, and nothing else.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

validate_inputs
reason=""
for job in prepare claude deliver; do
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
# In a file, for clip to read whole (lib.sh).
reason_file="$KAIREN_TEMP/kairen-failure-reason.md"
printf '%s' "$reason" > "$reason_file"

report="$KAIREN_TEMP/kairen-failure-report.md"
{
  printf '%s failed — %s\n\nRun: %s\n' "$COMMENT_HEADER" "$(clip 3000 "$reason_file")" "$(run_url)"
  # What Claude Code spent before the run failed, when it got that far (the claude job's output).
  usage_comment "$(usage_checked "${KAIREN_CLAUDE_USAGE:-}")"
} > "$report"
post_comment "$KAIREN_THREAD" "$report"
printf 'Reported the failure on %s#%s.\n' "$KAIREN_REPOSITORY" "$KAIREN_THREAD"
