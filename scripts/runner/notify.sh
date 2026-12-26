#!/bin/bash
# The last step of every valid hand-over (the finish job's), whatever became of it: tells Kairen the run is over
# (POST <progress_url's /done>, src/app/api/runner/done/route.ts) so that it syncs the mission at
# once, delivered pull request or failure alike, instead of waiting for someone to open the
# project or for the next scheduled advance. The same token as the progress reports proves the
# hand-over. Best effort: Kairen still finds the outcome on its own, so this never fails the run.
set -uo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

progress_url=${KAIREN_PROGRESS_URL:-}
case "$progress_url" in
  https://*/api/runner/progress) ;;
  *) printf 'Kairen gave no progress address: nothing to notify.\n'; exit 0 ;;
esac
validate_inputs
token=""
if [ -n "${GITHUB_EVENT_PATH:-}" ] && [ -r "$GITHUB_EVENT_PATH" ]; then
  token=$(jq -r '.inputs.progress_token // "" | strings' "$GITHUB_EVENT_PATH" 2> /dev/null || true)
fi
if [[ ! "$token" =~ ^[A-Za-z0-9_-]{16,200}$ ]]; then
  printf 'No valid progress token: nothing to notify.\n'
  exit 0
fi
printf '::add-mask::%s\n' "$token"
done_url="${progress_url%/progress}/done"
case "${KAIREN_OUTCOME:-}" in
  delivered | failed) outcome=$KAIREN_OUTCOME ;;
  *) outcome=unknown ;;
esac
# The token in a file only: never on a command line, where the process list would show it.
notice_dir=$(mktemp -d)
trap 'rm -rf "$notice_dir"' EXIT
(umask 077 && printf 'Authorization: Bearer %s\n' "$token" > "$notice_dir/headers")
jq -cn --arg mission "$KAIREN_MISSION_ID" --arg dispatch "$KAIREN_DISPATCH_ID" --arg outcome "$outcome" \
  '{ mission_id: $mission, dispatch_id: $dispatch, outcome: $outcome }' > "$notice_dir/payload.json"
delay=${KAIREN_NOTIFY_RETRY_DELAY:-5}
code=000
for attempt in 1 2 3; do
  code=$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 20 --header @"$notice_dir/headers" \
    --header 'Content-Type: application/json' --data-binary @"$notice_dir/payload.json" "$done_url" 2> /dev/null) || code=000
  case "$code" in
    2*) printf 'Kairen was told the run is over (%s).\n' "$outcome"; exit 0 ;;
    4*) printf 'Kairen declined the notice (HTTP %s): it has moved on from this hand-over.\n' "$code"; exit 0 ;;
  esac
  [ "$attempt" -eq 3 ] || sleep $((attempt * delay))
done
annotate warning "Could not tell Kairen the run is over (HTTP $code): it will find out on its next sync."
exit 0
