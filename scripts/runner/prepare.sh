#!/bin/bash
# Job `prepare` (a read-only token for the project repository in GH_TOKEN): reads the task Kairen
# posted, decides where the work branch starts, and packs both for the claude job, which has
# no GitHub access at all. Nothing of the project runs here: it is fetched into a bare
# repository, never checked out.
#
# - The task is the instructions comment, fetched by id and checked to be on `thread`: Claude
#   works from exactly what Kairen wrote, not from whatever the thread says around it.
# - A first round continues the work branch when it already exists on origin (an earlier,
#   interrupted hand-over pushed to it), else starts it at origin/<base>.
# - A correction or conflict round works on the pull request's branch, which must exist and be
#   the open pull request's head in this repository: the runner never pushes anywhere else.
#
# The hand-over ($HANDOVER_DIR, uploaded as the artifact kairen-handover): a bundle of the work
# branch at its start commit and of the base branch, with their history, so that the claude
# job's checkout logs, diffs and merges origin/<base> as a clone would; the task; the files attached
# to the mission; handover.json; and these scripts. Step output `start_sha`: the deliver job trusts that, not the artifact.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

validate_inputs
repo=$KAIREN_REPOSITORY
branch=$KAIREN_BRANCH
base=$KAIREN_BASE
git_auth
rm -rf "$HANDOVER_DIR"
mkdir -p "$HANDOVER_DIR/runner"

comment="$KAIREN_TEMP/kairen-comment.json"
errors="$KAIREN_TEMP/kairen-gh-error.txt"
if ! gh api "repos/$repo/issues/comments/$KAIREN_COMMENT_ID" > "$comment" 2> "$errors"; then
  fail "Kairen's runner could not read the instructions comment $KAIREN_COMMENT_ID on $repo: $(head -c 500 "$errors")"
fi
# An issue comment's issue_url ends with the number of its issue or pull request.
[[ "$(jq -r '.issue_url // ""' "$comment")" == */issues/"$KAIREN_THREAD" ]] ||
  fail "Comment $KAIREN_COMMENT_ID is not on $repo#$KAIREN_THREAD: Kairen's runner works only from the instructions posted there."
jq -r '.body // ""' "$comment" > "$TASK_FILE"
grep -q '[^[:space:]]' "$TASK_FILE" || fail "The instructions comment $KAIREN_COMMENT_ID on $repo#$KAIREN_THREAD is empty."

# Files attached to the mission (mockups, a design direction, a PDF): the task links them on Vercel
# Blob, and the claude job may not fetch anything, so they are fetched here, only from that host and
# at most 10 of 25 MB, and handed over for Claude to Read. A file that cannot be fetched is a warning,
# not a failure: the task still names it.
attachments="$HANDOVER_DIR/attachments"
mkdir -p "$attachments"
{ grep -oE 'https://[a-z0-9]+\.public\.blob\.vercel-storage\.com/missions/[A-Za-z0-9_-][A-Za-z0-9._-]*' "$TASK_FILE" || true; } |
  sort -u | awk 'NR <= 10' | while IFS= read -r url; do
    if ! curl -fsS --proto '=https' --max-filesize 26214400 --max-time 120 -o "$attachments/${url##*/}" "$url"; then
      rm -f "$attachments/${url##*/}"
      annotate warning "Kairen's runner could not fetch the attached file $url; Claude Code works without it."
    fi
  done

if [ -n "${KAIREN_PULL_REQUEST:-}" ]; then
  pr="$KAIREN_TEMP/kairen-pull-request.json"
  if ! gh api "repos/$repo/pulls/$KAIREN_PULL_REQUEST" > "$pr" 2> "$errors"; then
    fail "Kairen's runner could not read pull request #$KAIREN_PULL_REQUEST on $repo: $(head -c 500 "$errors")"
  fi
  state=$(jq -r '.state // ""' "$pr")
  head_ref=$(jq -r '.head.ref // ""' "$pr")
  head_repo=$(jq -r '.head.repo.full_name // ""' "$pr")
  [ "$state" = open ] || fail "Pull request #$KAIREN_PULL_REQUEST on $repo is $state: there is nothing left to correct on it."
  [ "$head_ref" = "$branch" ] || fail "Pull request #$KAIREN_PULL_REQUEST works on branch $head_ref, not $branch: Kairen's runner pushes only to the branch it was given."
  # GitHub may spell the owner with other capitals than the dispatch did.
  [ "$(lower "$head_repo")" = "$(lower "$repo")" ] || fail "Pull request #$KAIREN_PULL_REQUEST comes from ${head_repo:-a deleted fork}: Kairen's runner can only push to $repo."
fi

git_dir="$KAIREN_TEMP/kairen-prepare.git"
rm -rf "$git_dir"
git -c init.defaultBranch=kairen init --quiet --bare "$git_dir"
fetch_branches "$git_dir"
g() { git -C "$git_dir" -c core.hooksPath=/dev/null "$@"; }
if g rev-parse --quiet --verify "refs/remotes/origin/$branch^{commit}" > /dev/null; then
  start=$(g rev-parse "refs/remotes/origin/$branch^{commit}")
  how="continuing $branch"
elif [ -n "${KAIREN_PULL_REQUEST:-}" ]; then
  fail "The branch $branch of pull request #$KAIREN_PULL_REQUEST is not on $repo."
else
  start=$(g rev-parse "refs/remotes/origin/$base^{commit}")
  how="creating $branch from $base"
fi
g update-ref "refs/heads/$branch" "$start"
g update-ref "refs/heads/$base" "refs/remotes/origin/$base"
g bundle create --quiet "$HANDOVER_BUNDLE" "refs/heads/$branch" "refs/heads/$base"

jq -n --arg dispatch_id "$KAIREN_DISPATCH_ID" --arg repository "$repo" --arg base "$base" --arg branch "$branch" \
  --arg pull_request "${KAIREN_PULL_REQUEST:-}" --arg start "$start" --arg how "$how" \
  '{dispatch_id: $dispatch_id, repository: $repository, base: $base, branch: $branch, pull_request: $pull_request, start: $start, how: $how}' > "$HANDOVER_JSON"
cp "$RUNNER_SCRIPTS"/*.sh "$HANDOVER_DIR/runner/"

if [ -n "${GITHUB_OUTPUT:-}" ]; then printf 'start_sha=%s\n' "$start" >> "$GITHUB_OUTPUT"; fi
printf 'Work branch ready (%s) at %s; task: %s bytes from comment %s, %s attached file(s).\n' "$how" "$start" "$(wc -c < "$TASK_FILE" | tr -d ' ')" "$KAIREN_COMMENT_ID" "$(find "$attachments" -type f | wc -l | tr -d ' ')"
