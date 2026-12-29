#!/bin/bash
# Job `claude`, after Claude: packs Claude's work for the deliver job ($RESULT_DIR, uploaded as
# the artifact kairen-result). Commits what Claude left uncommitted, then bundles the work
# branch's new commits (start..HEAD, the start commit and its history as the bundle's
# prerequisite), with Claude's result and the pull request title and description it wrote.
# No new commits: no bundle, and the deliver job decides (it may still open the pull request
# for work an earlier run pushed). Nothing here can push: there is no credential to push with.
#
# This runs after Claude's commands on the same machine, so the deliver job trusts none of it
# and checks the bundle against the prepare job's start commit. Hooks and fsmonitor are off
# here only so that a stray one cannot break the packing: they are no boundary.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

validate_inputs
# An analysis delivers its report only, Claude's result: whatever it changed in the checkout stays here.
if analysis_mode; then
  rm -rf "$RESULT_DIR"
  mkdir -p "$RESULT_DIR"
  [ -f "$CLAUDE_JSON" ] || fail "Claude Code left no result to report."
  head -c 1000000 "$CLAUDE_JSON" > "$RESULT_JSON"
  printf 'Kept the report (%s bytes of result) for the report job.\n' "$(wc -c < "$RESULT_JSON" | tr -d ' ')"
  # QA's screenshots: regular files only (never a link out of the checkout), named plainly, few and small.
  if live_mode && [ -d "$SCREENSHOTS_DIR" ] && [ ! -L "$SCREENSHOTS_DIR" ]; then
    mkdir -p "$RESULT_SCREENSHOTS"
    kept=0
    for shot in "$SCREENSHOTS_DIR"/*; do
      name=$(basename "$shot")
      [ "$kept" -lt "$MAX_SCREENSHOTS" ] || break
      [ -f "$shot" ] && [ ! -L "$shot" ] && [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.(png|jpg|jpeg)$ ]] || continue
      size=$(wc -c < "$shot" | tr -d ' ')
      if [ "$size" -eq 0 ] || [ "$size" -gt "$MAX_SCREENSHOT_BYTES" ]; then
        annotate notice "The screenshot $name is left out: $size bytes, at most $MAX_SCREENSHOT_BYTES."
        continue
      fi
      cp "$shot" "$RESULT_SCREENSHOTS/$name"
      kept=$((kept + 1))
    done
    printf 'Kept %s screenshot(s).\n' "$kept"
  fi
  exit 0
fi
branch=$KAIREN_BRANCH
start=${KAIREN_START_SHA:-}
is_sha "$start" || fail "Kairen's runner lost the commit the work started from: the prepare job's output start_sha is missing."
cd "$WORK_DIR"
g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }

rm -rf "$RESULT_DIR"
mkdir -p "$RESULT_DIR"
if [ -f "$CLAUDE_JSON" ]; then head -c 1000000 "$CLAUDE_JSON" > "$RESULT_JSON"; fi
if [ -f "$TITLE_FILE" ]; then head -c 1000 "$TITLE_FILE" > "$RESULT_TITLE"; fi
# deliver.sh keeps 60,000 characters of it: at four bytes a character at most, this cuts none of them.
if [ -f "$BODY_FILE" ]; then head -c 240000 "$BODY_FILE" > "$RESULT_BODY"; fi

# A merge Claude left half done would be committed with its conflict markers.
if g rev-parse --quiet --verify MERGE_HEAD > /dev/null || [ -n "$(g ls-files --unmerged)" ]; then
  fail "Claude Code left an unfinished merge on $branch (unresolved conflicts); nothing was pushed."
fi

# What Claude left uncommitted, minus dependency folders a project forgot to ignore and the
# probe and scratch files (tmp-*, tmp_*, scratch-*) a run stopped at its turn limit leaves behind.
# Without the project's hooks: this commit is mechanical, and the pull request's checks still run.
g add --all -- . ':(exclude,glob)**/node_modules/**' ':(exclude,glob)**/tmp-*' ':(exclude,glob)**/tmp_*' ':(exclude,glob)**/scratch-*'
if ! g diff --cached --quiet; then
  # A run stopped mid-work leaves its files unformatted, and a project whose CI checks the
  # formatting fails on them first. The project's own Prettier, when it has one, formats the
  # files this commit adds or changes; a formatter that fails leaves them as they are.
  if [ -x node_modules/.bin/prettier ]; then
    g diff --cached --name-only --diff-filter=AM -z |
      xargs -0 -r timeout 120 node_modules/.bin/prettier --write --ignore-unknown --log-level silent -- > /dev/null 2>&1 || true
    g add --update -- . ':(exclude,glob)**/node_modules/**'
  fi
  g commit --quiet --no-verify -m "Kairen mission: remaining changes"
fi

head=$(g rev-parse HEAD)
if [ "$head" = "$start" ]; then
  printf 'Claude Code made no new commits on %s: nothing to bundle.\n' "$branch"
  exit 0
fi
g merge-base --is-ancestor "$start" "$head" ||
  fail "Claude Code's work does not continue $branch (it left HEAD on another line of history); nothing was pushed."
# HEAD is normally $branch already; if Claude switched away, what HEAD holds is what it did.
g update-ref "refs/heads/$branch" "$head"
g bundle create --quiet "$RESULT_BUNDLE" "refs/heads/$branch" "^$start"
printf 'Bundled %s commit(s) on %s (%s..%s).\n' "$(g rev-list --count --first-parent "$start..$head")" "$branch" "${start:0:7}" "${head:0:7}"
