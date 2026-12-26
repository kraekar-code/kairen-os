#!/bin/bash
# Job `prepare`, step 1: refuses a dispatch whose inputs are not what Kairen sends, before any
# token is minted or anything is fetched, and splits `repository` into the owner and name the
# GitHub App tokens are minted for. Step outputs `owner`, `name`, and `valid` (the report-failure
# job never comments for a refused hand-over: its thread number is not trusted).
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

validate_inputs
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  printf 'owner=%s\nname=%s\nvalid=true\n' "$REPO_OWNER" "$REPO_NAME" >> "$GITHUB_OUTPUT"
fi
if analysis_mode; then
  printf 'Analysis %s: %s/%s at %s, for exploration %s.\n' "$KAIREN_DISPATCH_ID" "$REPO_OWNER" "$REPO_NAME" "$KAIREN_BASE" "$KAIREN_EXPLORATION_ID"
  exit 0
fi
round="first round, on ${KAIREN_BRANCH}"
[ -z "${KAIREN_PULL_REQUEST:-}" ] || round="corrections on pull request #${KAIREN_PULL_REQUEST}, branch ${KAIREN_BRANCH}"
printf 'Hand-over %s: %s/%s, %s, instructions in comment %s on #%s.\n' \
  "$KAIREN_DISPATCH_ID" "$REPO_OWNER" "$REPO_NAME" "$round" "$KAIREN_COMMENT_ID" "$KAIREN_THREAD"
