#!/bin/bash
# The last step of every job (in finish, of its deliver steps), when an earlier step failed or the
# run was cancelled: hands the reason `fail` recorded (lib.sh) to the step's output `reason`, which
# the report-failure step posts. Job outputs are the one channel between jobs besides artifacts, and a failed job's
# outputs still reach the jobs that need it. In the claude job the reason is text Claude's
# commands could have written: report-failure posts it defused, and never acts on it.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# The step handing the job's files to the next job (actions/upload-artifact) fails before any
# script could record why: the workflow names its artifact in KAIREN_ARTIFACT_FAILED. GitHub's
# error stays in the run log; what refuses an upload in practice is the storage quota.
case "${KAIREN_ARTIFACT_FAILED:-}" in
  kairen-handover | kairen-result)
    [ -s "$FAILURE_FILE" ] || printf '%s\n' "GitHub refused to store the artifact $KAIREN_ARTIFACT_FAILED that hands this run on to its next job. It does so when the artifact storage quota of the account that owns ${GITHUB_REPOSITORY:-the runner repository} is used up, whichever runner the jobs run on, and recounts it only every 6 to 12 hours: delete old artifacts or raise the Actions spending limit, then hand over again. GitHub's exact error is in the run log." > "$FAILURE_FILE"
    ;;
esac
[ -s "$FAILURE_FILE" ] || exit 0
# Characters, not bytes: a byte count could end it on half a character (lib.sh).
reason=$(clip 3000 "$FAILURE_FILE")
# A delimiter the reason cannot contain, so it cannot end the value early and set other outputs.
delimiter="KAIREN_REASON_$(od -An -tx1 -N12 /dev/urandom | tr -d ' \n')"
printf 'reason<<%s\n%s\n%s\n' "$delimiter" "$reason" "$delimiter" >> "${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set: run this from the runner workflow}"
printf 'Failure recorded for the report: %s\n' "$(head -n 1 <<< "$reason")"
