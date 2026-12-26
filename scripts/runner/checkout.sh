#!/bin/bash
# Job `claude`, before Claude: turns the hand-over (artifact kairen-handover, downloaded to
# $HANDOVER_DIR) into the checkout Claude works in, $WORK_DIR, on the work branch at the commit
# `prepare` started it from (KAIREN_START_SHA, its job output), with origin/<base> as it was
# on GitHub. origin is the bundle: git fetch works, and there is nothing to push to.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

validate_inputs
branch=$KAIREN_BRANCH
if [ ! -s "$HANDOVER_BUNDLE" ] || [ ! -s "$TASK_FILE" ] || [ ! -s "$HANDOVER_JSON" ]; then
  fail "Kairen's runner has no hand-over to give Claude Code: the prepare job's artifact is missing."
fi
# The artifact belongs to this dispatch, and says what the prepare job's outputs say.
start=$(jq -r '.start // ""' "$HANDOVER_JSON")
if [ "$(jq -r '"\(.dispatch_id) \(.repository) \(.branch)"' "$HANDOVER_JSON")" != "$KAIREN_DISPATCH_ID $KAIREN_REPOSITORY $branch" ] ||
  ! is_sha "$start" || [ "$start" != "${KAIREN_START_SHA:-$start}" ]; then
  fail "Kairen's runner got a hand-over that is not this dispatch's ($KAIREN_DISPATCH_ID, $branch at ${KAIREN_START_SHA:-?})."
fi

rm -rf "$WORK_DIR"
# GitHub's runners configure Git LFS system-wide with required = true. The bundle carries only LFS
# pointers and there is no LFS server behind it, so keep pointers: at the clone, and for Claude's
# own checkouts and merges later (plain config: works where git-lfs is not installed, adds no hooks).
GIT_LFS_SKIP_SMUDGE=1 git clone --quiet --no-tags --branch "$branch" "$HANDOVER_BUNDLE" "$WORK_DIR"
cd "$WORK_DIR"
git config filter.lfs.smudge 'git-lfs smudge --skip -- %f'
git config filter.lfs.process 'git-lfs filter-process --skip'
[ "$(git rev-parse HEAD)" = "$start" ] || fail "The hand-over's $branch is not at $start."
# Claude's commits and the runner's own carry this identity (runner variables KAIREN_RUNNER_GIT_*).
git config user.name "${KAIREN_GIT_NAME:-Claude}"
git config user.email "${KAIREN_GIT_EMAIL:-noreply@anthropic.com}"
printf 'Checkout ready in %s: %s at %s (%s).\n' "$WORK_DIR" "$branch" "$start" "$(jq -r '.how // ""' "$HANDOVER_JSON")"

# A round on a pull request whose base moved on starts from the base merged in, before the
# install: Claude's checks then see what CI sees, a failure the base already fixed is gone, and
# neither the merge nor finding the conflicts costs Claude a turn. A merge that stops on
# conflicts is left in progress, its conflicted paths in $MERGE_NOTE for Claude to resolve and
# commit; collect.sh refuses to pack one Claude leaves unfinished. Without the project's hooks:
# the merge is mechanical, and the pull request's checks still run.
rm -f "$MERGE_NOTE"
base=$KAIREN_BASE
if [ -n "${KAIREN_PULL_REQUEST:-}" ] && git rev-parse --quiet --verify "refs/remotes/origin/$base^{commit}" > /dev/null &&
  ! git merge-base --is-ancestor "refs/remotes/origin/$base" HEAD; then
  g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }
  if g merge --quiet --no-edit "refs/remotes/origin/$base" > /dev/null 2>&1; then
    printf 'merged %s\n' "$base" > "$MERGE_NOTE"
    printf 'Merged origin/%s into %s before Claude starts.\n' "$base" "$branch"
  elif g rev-parse --quiet --verify MERGE_HEAD > /dev/null && [ -n "$(g diff --name-only --diff-filter=U)" ]; then
    { printf 'conflicts %s\n' "$base"; g diff --name-only --diff-filter=U; } > "$MERGE_NOTE"
    printf 'Merging origin/%s into %s stopped on conflicts in %s file(s): left for Claude to resolve.\n' "$base" "$branch" "$(($(wc -l < "$MERGE_NOTE") - 1))"
  else
    # Anything else (a merge git refused outright): the branch as it was, and Claude merges when the task asks.
    g merge --abort > /dev/null 2>&1 || g reset --quiet --hard "$start"
    annotate notice "The runner could not merge origin/$base into $branch before Claude started; Claude works on the branch as it was."
  fi
fi
