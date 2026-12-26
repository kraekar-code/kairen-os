#!/bin/bash
# Job `prepare` of an analysis (.github/workflows/kairen-analysis.yml; a read-only token for the
# project repository in GH_TOKEN): fetches the task from Kairen and packs the base branch for the
# claude job, which has no GitHub access at all. Nothing of the project runs here: it is fetched
# into a bare repository, never checked out.
#
# - The task is what Kairen serves for this dispatch at analysis_url (GET, the dispatch's token in
#   the Authorization header): the question, what to cover, the conversation it comes from, and
#   the report to write. Kairen refusing it (the analysis ended, or was never this one) stops here.
# - The checkout is the base branch as it is now, under the workflow's local name `branch` (never
#   pushed: an analysis delivers nothing to the repository). A diagnosis's analysis
#   (KAIREN_ANALYSIS_PR, KAIREN_ANALYSIS_HEAD_SHA) checks out the pull request's head instead,
#   +refs/pull/N/head, which must still be the commit Kairen diagnosed; the base goes alongside, so
#   `git diff origin/<base>...HEAD` shows what the pull request changes. KAIREN_PULL_REQUEST,
#   a mission's round, is never set: checkout.sh merges nothing into the head.
#
# The hand-over is a mission's ($HANDOVER_DIR, artifact kairen-handover): the bundle, the task,
# handover.json and these scripts; step output `start_sha`.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

validate_inputs
analysis_mode || fail "prepare-analysis.sh runs an analysis only (KAIREN_MODE=analysis)."
repo=$KAIREN_REPOSITORY
branch=$KAIREN_BRANCH
base=$KAIREN_BASE
git_auth
rm -rf "$HANDOVER_DIR"
mkdir -p "$HANDOVER_DIR/runner"

token=$(dispatch_token)
[ -n "$token" ] || fail "The dispatch carries no usable token: Kairen's runner cannot fetch the analysis it was asked for."
headers="$KAIREN_TEMP/kairen-analysis-headers"
token_headers "$headers" "$token"
answer="$KAIREN_TEMP/kairen-analysis.json"
# The ids are checked (validate_inputs): nothing in them needs escaping in a query string.
url="$KAIREN_ANALYSIS_URL?exploration=$KAIREN_EXPLORATION_ID&dispatch=$KAIREN_DISPATCH_ID"
code=$(curl --silent --output "$answer" --write-out '%{http_code}' --max-time 30 --header @"$headers" "$url" 2> /dev/null) || code=000
case "$code" in
  200) ;;
  401 | 403 | 404 | 410) fail "Kairen no longer waits for this analysis (HTTP $code): it ended, or the dispatch is not the one Kairen started." ;;
  *) fail "Kairen's runner could not fetch the analysis from Kairen (HTTP $code at $KAIREN_ANALYSIS_URL)." ;;
esac
jq -r '.brief // "" | strings' "$answer" > "$TASK_FILE" 2> /dev/null || : > "$TASK_FILE"
grep -q '[^[:space:]]' "$TASK_FILE" || fail "Kairen sent no task for this analysis."

git_dir="$KAIREN_TEMP/kairen-prepare.git"
rm -rf "$git_dir"
git -c init.defaultBranch=kairen init --quiet --bare "$git_dir"
fetch_branches "$git_dir"
g() { git -C "$git_dir" -c core.hooksPath=/dev/null "$@"; }
pr=${KAIREN_ANALYSIS_PR:-}
if [ -n "$pr" ]; then
  # A diagnosis's analysis: the pull request's head as GitHub has it, and only if it is still the
  # commit Kairen diagnosed (KAIREN_ANALYSIS_HEAD_SHA). Never merged with its base.
  head_sha=$KAIREN_ANALYSIS_HEAD_SHA
  errors="$KAIREN_TEMP/kairen-git-error.txt"
  if ! g fetch --quiet --no-tags "$(remote_url)" "+refs/pull/$pr/head:refs/remotes/origin/pull/$pr/head" 2> "$errors"; then
    fail "Kairen's runner could not fetch pull request #$pr's head (refs/pull/$pr/head) from $repo: $(head -c 500 "$errors")"
  fi
  start=$(g rev-parse "refs/remotes/origin/pull/$pr/head^{commit}")
  [ "$start" = "$head_sha" ] ||
    fail "Pull request #$pr's head is $start on $repo, not $head_sha, the commit Kairen diagnosed: the pull request moved since the diagnosis. Diagnose it again to analyse its current head."
  how="analysing pull request #$pr at $head_sha, beside $base"
else
  start=$(g rev-parse "refs/remotes/origin/$base^{commit}")
  how="analysing $base"
fi
# An analysis whose report links to the code names the analysed commit in its permalinks: Kairen's task holds a
# placeholder (ANALYSIS_COMMIT_PLACEHOLDER in src/lib/control-plane/analyses.ts) for the commit
# packed here, a sha, which needs no escaping. Any other task is left as Kairen sent it.
if grep -q '@@KAIREN_COMMIT@@' "$TASK_FILE"; then
  sed "s/@@KAIREN_COMMIT@@/$start/g" "$TASK_FILE" > "$TASK_FILE.tmp" && mv "$TASK_FILE.tmp" "$TASK_FILE"
fi
g update-ref "refs/heads/$branch" "$start"
g update-ref "refs/heads/$base" "refs/remotes/origin/$base"
g bundle create --quiet "$HANDOVER_BUNDLE" "refs/heads/$branch" "refs/heads/$base"

jq -n --arg dispatch_id "$KAIREN_DISPATCH_ID" --arg repository "$repo" --arg base "$base" --arg branch "$branch" --arg pull_request "$pr" --arg start "$start" --arg how "$how" \
  '{dispatch_id: $dispatch_id, repository: $repository, base: $base, branch: $branch, pull_request: $pull_request, start: $start, how: $how}' > "$HANDOVER_JSON"
cp "$RUNNER_SCRIPTS"/*.sh "$HANDOVER_DIR/runner/"

if [ -n "${GITHUB_OUTPUT:-}" ]; then printf 'start_sha=%s\n' "$start" >> "$GITHUB_OUTPUT"; fi
what=$base
[ -z "$pr" ] || what="pull request #$pr"
printf 'Analysis ready: %s at %s; task: %s bytes from Kairen.\n' "$what" "$start" "$(wc -c < "$TASK_FILE" | tr -d ' ')"
