#!/bin/bash
# Job `finish`, its deliver step (GH_TOKEN: a token minted for this step that can write to the project
# repository): delivers Claude's work deterministically, whatever Claude remembered to do.
# Takes the commits from the claude job's bundle into a fresh bare clone, checks them, pushes
# the work branch (never forced, never anywhere else), opens the pull request on a first round,
# and reports on the thread. Its failures are reported by the report-failure step after it.
#
# Nothing the claude job hands on ($RESULT_DIR) is trusted: its machine ran Claude's commands.
# The start commit is the prepare job's output (KAIREN_START_SHA), not the artifact's; the
# bundle must hold the work branch and nothing else, and continue that commit; git runs without
# hooks, in a repository this job made, and checks nothing out. Claude's title, description and
# summary are text: capped, stripped, mentions defused; claude.json may hold anything, so only
# the first value of each field is read. A change under .github/workflows/ is refused (added,
# changed or deleted), and when the project is the runner repository itself (by GitHub's id,
# whatever name it was dispatched under) any change under .github/ or scripts/runner/: a workflow
# pushed would run with the repository's secrets before any review, and the runner's workflows run
# scripts/runner/ with the App's key. Only the owner's opt-in (allow_workflow_changes, lib.sh) lets
# them through; a merge of the base, bringing the base's own versions, is never refused.
#
# No new commits on a first round, but the branch on origin is ahead of the base and has no pull
# request (an earlier run pushed and failed before opening it): the pull request is opened for
# that work. No new commits on a correction round, but a summary: Claude answered the corrections
# instead (a finding it judged mistaken or already met), and the report quotes that answer for
# Kairen to send the pull request back to QA and review with it. Otherwise no new commits is a
# failure.
#
# The pull request is what Kairen waits for; it finds it by the branch, `Closes #<issue>` and
# the `Kairen-Mission: <id>` line, so the last two are added when Claude's description lacks them.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

validate_inputs
repo=$KAIREN_REPOSITORY
branch=$KAIREN_BRANCH
base=$KAIREN_BASE
start=${KAIREN_START_SHA:-}
is_sha "$start" || fail "Kairen's runner lost the commit the work started from: the prepare job's output start_sha is missing."
git_auth
server=${GITHUB_SERVER_URL:-https://github.com}
errors="$KAIREN_TEMP/kairen-gh-error.txt"

# Claude's summary: the fallback description, and the report's quote.
summary=""
if [ -s "$RESULT_JSON" ]; then
  # The first object only: the file is untrusted, and may hold several JSON values.
  summary=$(jq -rn 'first(inputs | objects | .result // "" | tostring) // ""' "$RESULT_JSON" 2> /dev/null || true)
fi
# In a file too, for clip to read whole (lib.sh).
summary_file="$KAIREN_TEMP/kairen-summary.md"
printf '%s' "$summary" > "$summary_file"

git_dir="$KAIREN_TEMP/kairen-deliver.git"
rm -rf "$git_dir"
git -c init.defaultBranch=kairen init --quiet --bare "$git_dir"
g() { git -C "$git_dir" -c core.hooksPath=/dev/null "$@"; }
fetch_branches "$git_dir"
url=$(remote_url)

# workflow_changes <commit> < NUL-separated protected paths it changes (added, changed or deleted):
# those it did not take as they are on the base (a merge of the base brings the base's own,
# trusted, workflows and scripts).
workflow_changes() {
  local file ours theirs
  while IFS= read -r -d '' file; do
    ours=$(g rev-parse --quiet --verify "$1:$file" || true)
    theirs=$(g rev-parse --quiet --verify "refs/remotes/origin/$base:$file" || true)
    [ "$ours" = "$theirs" ] || printf '%s\n' "$file"
  done
}

pushed=""
if [ -e "$RESULT_BUNDLE" ]; then
  if ! heads=$(g bundle list-heads "$RESULT_BUNDLE" 2> "$errors"); then
    fail "Claude Code's work is not a git bundle Kairen's runner can read ($(head -c 300 "$errors")); nothing was pushed."
  fi
  if [ "$(cut -d ' ' -f 2- <<< "$heads")" != "refs/heads/$branch" ]; then
    fail "Claude Code's work carries other refs than $branch ($(tr '\n' ' ' <<< "$heads" | head -c 300)); nothing was pushed."
  fi
  if ! g fetch --quiet --no-tags "$RESULT_BUNDLE" "refs/heads/$branch:refs/kairen/delivered" 2> "$errors"; then
    fail "Claude Code's commits do not continue $branch as the run started it at ${start:0:7} ($(head -c 300 "$errors")); nothing was pushed."
  fi
  delivered=$(g rev-parse --verify "refs/kairen/delivered^{commit}")
  if [ "$delivered" = "$start" ] || ! g merge-base --is-ancestor "$start" "$delivered"; then
    fail "Claude Code's work does not continue $branch from ${start:0:7}; nothing was pushed."
  fi
  # Is the project the runner repository itself? Asked of GitHub, not read off the spelling: GitHub
  # redirects the old owner/name of a renamed or transferred repository. Fails closed.
  target="$KAIREN_TEMP/kairen-target-repository.json"
  if ! gh api "repos/$repo" > "$target" 2> "$errors"; then
    fail "Kairen's runner could not read $repo to tell whether it is the runner repository itself ($(head -c 300 "$errors")); nothing was pushed."
  fi
  target_id=$(jq -r '.id // "" | tostring' "$target")
  target_name=$(jq -r '.full_name // ""' "$target")
  [ -n "$target_id" ] && [ -n "$target_name" ] || fail "Kairen's runner could not tell which repository $repo is; nothing was pushed."
  if [ "$target_id" = "${GITHUB_REPOSITORY_ID:-}" ] || [ "$(lower "$target_name")" = "$(lower "${GITHUB_REPOSITORY:-}")" ] ||
    [ "$(lower "$repo")" = "$(lower "${GITHUB_REPOSITORY:-}")" ]; then
    protected=(.github scripts/runner)
    why="under .github/ or scripts/runner/ to $repo: it is the runner repository itself, where a pushed workflow or runner script would run with the runner's secrets"
  else
    protected=(.github/workflows)
    why="under .github/workflows/ to $repo without its owner's opt-in: a pushed workflow would run there with the repository's secrets before anyone reviewed it"
  fi
  if ! workflow_changes_allowed; then
    # Listed here, not inside $(…), where a failing git would not stop the script.
    changes="$KAIREN_TEMP/kairen-protected-changes"
    g diff -z --name-only --no-renames "$start" "$delivered" -- "${protected[@]}" > "$changes"
    touched=$(workflow_changes "$delivered" < "$changes")
    if [ -n "$touched" ]; then
      fail "Kairen's runner does not push changes $why. Claude Code changed $(tr '\n' ' ' <<< "$touched" | head -c 500)— $WORKFLOW_OPT_IN Nothing was pushed."
    fi
  fi
  # The branch's own commits: a merge of the base (a conflict round) brings the base's along.
  commits=$(g rev-list --count --first-parent "$start..$delivered")
  if ! g push --quiet --no-verify "$url" "refs/kairen/delivered:refs/heads/$branch" 2> "$KAIREN_TEMP/kairen-push-error.txt"; then
    cat "$KAIREN_TEMP/kairen-push-error.txt" >&2
    fail "Kairen's runner could not push $commits commit(s) to $branch on $repo: $(head -c 800 "$KAIREN_TEMP/kairen-push-error.txt")"
  fi
  printf 'Pushed %s commit(s) to %s (%s..%s).\n' "$commits" "$branch" "${start:0:7}" "${delivered:0:7}"
  pushed="Claude Code pushed $commits commit(s) to \`$branch\`"
fi

nothing="Claude Code finished without changing anything on $branch, so there is nothing to push."
[ -z "$summary" ] || nothing="$nothing Its summary: $(clip 1500 "$summary_file")"
ahead=0
answered=""
if [ -z "$pushed" ]; then
  # Only a first round's branch can hold work waiting for its pull request.
  if [ -z "${KAIREN_PULL_REQUEST:-}" ] && g rev-parse --quiet --verify "refs/remotes/origin/$branch^{commit}" > /dev/null; then
    ahead=$(g rev-list --count "refs/remotes/origin/$base..refs/remotes/origin/$branch")
  fi
  if [ "$ahead" -eq 0 ]; then
    { [ -n "${KAIREN_PULL_REQUEST:-}" ] && grep -q '[^[:space:]]' <<< "$summary"; } || fail "$nothing"
    answered=yes
  fi
fi

if [ -n "${KAIREN_PULL_REQUEST:-}" ]; then
  number=$KAIREN_PULL_REQUEST
  pr_url="$server/$repo/pull/$number"
  done_what="updated pull request #$number"
else
  # One pull request per branch: an earlier round, or a person, may have opened it already.
  open="$KAIREN_TEMP/kairen-open-pulls.json"
  if ! gh api "repos/$repo/pulls?state=open&head=$REPO_OWNER:$branch&per_page=1" > "$open" 2> "$errors"; then
    fail "${pushed:+Pushed $branch to $repo, but }Kairen's runner could not look for the pull request of $branch: $(head -c 500 "$errors")"
  fi
  number=$(jq -r '.[0].number // ""' "$open")
  if [ -n "$number" ]; then
    # Nothing new, and its pull request is open: this hand-over did nothing.
    [ -n "$pushed" ] || fail "$nothing"
    pr_url=$(jq -r '.[0].html_url' "$open")
    done_what="updated pull request #$number (already open)"
  else
    title=""
    if [ -s "$RESULT_TITLE" ]; then
      title=$(grep -a -m 1 '[^[:space:]]' "$RESULT_TITLE" | tr -d '\r' | sed -E 's/^[[:space:]]+|[[:space:]]+$//g' | tr -d '[:cntrl:]' || true)
    fi
    [ -n "$title" ] || title=$KAIREN_TITLE
    body=""
    body_file="$KAIREN_TEMP/kairen-pr-body.md"
    # 60,000 characters of it. The byte cap before (the file is untrusted) cuts none of those: four bytes a character at most.
    if [ -s "$RESULT_BODY" ]; then head -c 240000 "$RESULT_BODY" > "$body_file" && body=$(clip 60000 "$body_file"); fi
    grep -q '[^[:space:]]' <<< "$body" || body=$(clip 60000 "$summary_file")
    grep -q '[^[:space:]]' <<< "$body" || body="Kairen mission work by Claude Code."
    # Kairen's own matching (pullRequestMatchesMission): a closing keyword before #<issue>, the marker anywhere.
    trailer=()
    if [ -n "${KAIREN_ISSUE:-}" ] && ! grep -qiE "(close[sd]?|fix(e[sd])?|resolve[sd]?)[[:space:]]+#$KAIREN_ISSUE([^[:alnum:]_]|$)" <<< "$body"; then
      trailer+=("Closes #$KAIREN_ISSUE")
    fi
    grep -qF "Kairen-Mission: $KAIREN_MISSION_ID" <<< "$body" || trailer+=("Kairen-Mission: $KAIREN_MISSION_ID")
    if [ "${#trailer[@]}" -gt 0 ]; then body=$(printf '%s\n\n' "$body"; printf '%s\n' "${trailer[@]}"); fi
    payload="$KAIREN_TEMP/kairen-pr-payload.json"
    printf '%s\n' "$body" > "$body_file"
    jq -n --rawfile body "$body_file" --arg title "$title" --arg head "$branch" --arg base "$base" \
      "$TEXT_JQ {title: (\$title | defused)[0:256], head: \$head, base: \$base, body: (\$body | defused)}" > "$payload"
    created="$KAIREN_TEMP/kairen-created-pull.json"
    if ! gh api --method POST "repos/$repo/pulls" --input "$payload" > "$created" 2> "$errors"; then
      fail "${pushed:+Pushed $branch to $repo, but }Kairen's runner could not open the pull request of $branch against $base: $(head -c 800 "$errors")"
    fi
    number=$(jq -r '.number' "$created")
    pr_url=$(jq -r '.html_url' "$created")
    done_what="opened pull request #$number"
  fi
fi

if [ -n "$pushed" ]; then
  headline="$pushed and $done_what."
elif [ -n "$answered" ]; then
  headline="Claude Code changed nothing on \`$branch\` and answered the corrections instead; pull request #$number is as it was."
else
  headline="Claude Code made no new commits, so Kairen's runner $done_what for the work already on \`$branch\` ($ahead commit(s) ahead of \`$base\`)."
fi
report="$KAIREN_TEMP/kairen-report.md"
{
  printf '%s — %s\n\n' "$COMMENT_HEADER" "$headline"
  if [ -n "$summary" ]; then
    printf '%s\n' "$(clip 3000 "$summary_file")" | sed 's/^/> /'
    printf '\n'
  fi
  printf 'Pull request: %s\n' "$pr_url"
  details="Run: $(run_url)"
  # Numbers and names from Claude's result, taken only when they have the type they should.
  # The first value of each, whatever else the file holds, and a format that cannot abort the report.
  model=${KAIREN_MODEL:-$(jq -rn 'first(inputs | objects | .modelUsage | objects | keys | join(", ") | gsub("[[:cntrl:]]"; " ") | .[0:200])' "$RESULT_JSON" 2> /dev/null || true)}
  [ -z "$model" ] || details="$details · model $model"
  turns=$(jq -rn 'first(inputs | objects | .num_turns | numbers)' "$RESULT_JSON" 2> /dev/null || true)
  [ -z "$turns" ] || details="$details · $turns turns"
  cost=$(jq -rn 'first(inputs | objects | .total_cost_usd | numbers)' "$RESULT_JSON" 2> /dev/null || true)
  if [ -n "$cost" ] && cost=$(LC_NUMERIC=C printf '$%.2f' "$cost" 2> /dev/null); then details="$details · $cost"; fi
  billing=$(jq -rn 'first(inputs | objects | .kairen_billing | select(. == "plan" or . == "api"))' "$RESULT_JSON" 2> /dev/null || true)
  case "$billing" in
    plan) details="$details (Claude plan)" ;;
    api) details="$details (API key)" ;;
  esac
  printf '%s\n' "$details"
  # What the run cost, for Kairen to count on the mission.
  usage_comment "$(usage_of_result "$RESULT_JSON")"
} > "$report"
if ! post_comment "$KAIREN_THREAD" "$report" 2> "$errors"; then
  # The work is delivered; a missing report is not worth failing the run over.
  annotate warning "Could not comment on $repo#$KAIREN_THREAD: $(head -c 500 "$errors")"
fi
printf 'Done: %s (%s).\n' "$headline" "$pr_url"
