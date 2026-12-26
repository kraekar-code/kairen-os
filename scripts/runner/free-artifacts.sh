#!/bin/bash
# The last job of a run (finish in kairen-developer.yml, report in kairen-analysis.yml), whatever
# became of it, once no job needs them: deletes this run's artifacts, kairen-handover and
# kairen-result (GH_TOKEN: the run's own token, with Actions: write on this repository only).
#
# Artifacts count against the artifact storage quota of the account that owns this repository,
# whichever runner the jobs ran on, and the hand-over carries the project's branches with their
# history (tens of MB for a real project). Kept their day (retention-days: 1), a busy day's runs
# fill the quota, and GitHub then refuses every upload until it recounts, 6 to 12 hours later:
# no hand-over at all. Deleted here, they take room only while their run lasts.
#
# A deletion that fails is a warning, never a failure: the artifact still expires after its day.
# Re-running a job of this run from GitHub then finds no hand-over: hand over again from Kairen.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

repo=${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is not set: run this from the runner workflow}
run=${GITHUB_RUN_ID:?GITHUB_RUN_ID is not set: run this from the runner workflow}
listed="$KAIREN_TEMP/kairen-artifacts.json"
errors="$KAIREN_TEMP/kairen-gh-error.txt"
if ! gh api "repos/$repo/actions/runs/$run/artifacts?per_page=100" > "$listed" 2> "$errors"; then
  annotate warning "Could not list this run's artifacts to delete them: $(head -c 500 "$errors"). They expire after a day."
  exit 0
fi
deleted=0
for id in $(jq -r '.artifacts[]? | select(.name == "kairen-handover" or .name == "kairen-result") | .id' "$listed"); do
  is_number "$id" || continue
  if gh api --method DELETE "repos/$repo/actions/artifacts/$id" > /dev/null 2> "$errors"; then
    deleted=$((deleted + 1))
  else
    annotate warning "Could not delete the artifact $id: $(head -c 500 "$errors"). It expires after a day."
  fi
done
printf 'Deleted %s artifact(s) of this run.\n' "$deleted"
