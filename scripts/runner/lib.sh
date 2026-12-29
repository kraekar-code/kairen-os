# Shared by the jobs of Kairen's developer runner (.github/workflows/kairen-developer.yml): where
# each job keeps its files, input validation, failure reasons, git's access to the project
# repository. Sourced by the step scripts, never run on its own.
#
# The runner is three jobs, each on a fresh machine, because whatever Claude runs (the project's
# npm scripts, git hooks, core.fsmonitor, the step files under RUNNER_TEMP, the runner process's
# memory) can take over every later step of its own job, and nothing more:
#   prepare         read-only token: validates, reads the task, packs the work branch (artifact kairen-handover)
#   claude          the Claude credential only: Claude Code on a checkout of that bundle, then packs
#                   its commits (artifact kairen-result); no GitHub credential at all
#   finish          after the other two, in steps that run no project code:
#                     deliver         fresh write token: checks Claude's commits in a clean clone, pushes, opens the pull request
#                     report-failure  a token that can comment: says on the thread why the run failed
#                     notify          no credential: tells Kairen the run is over
# Between jobs only artifacts and job outputs pass. What `claude` hands on is checked, never trusted.
#
# The same scripts run an exploration's analysis (.github/workflows/kairen-analysis.yml,
# KAIREN_MODE=analysis): prepare fetches the task from Kairen and packs the base branch
# (prepare-analysis.sh), claude runs Claude Code read-only and keeps its report, and report posts
# the report, or why there is none, to Kairen (report.sh). No job there holds a write token.
#
# The dispatch inputs arrive as KAIREN_* environment variables, never interpolated into a
# script: whatever is dispatched (by Kairen, or by anyone with Actions write on the runner
# repository) is data here, and nothing reaches git, gh or claude before validate_inputs.
# Portable to bash 3.2 and BSD tools (the tests run them on macOS too): no ${x,,}, no GNU sed.
# shellcheck shell=bash
# The paths and REPO_OWNER/REPO_NAME are for the scripts that source this file.
# shellcheck disable=SC2034

KAIREN_TEMP="${RUNNER_TEMP:?RUNNER_TEMP is not set: run this from the runner workflow}"
# These scripts: `prepare` ships them to `claude`, whose GITHUB_TOKEN cannot check them out.
RUNNER_SCRIPTS=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# prepare → claude (artifact kairen-handover): the work branch and the base as a bundle, the
# instructions comment (Claude's prompt; an analysis's task from Kairen), what `prepare` decided, and these scripts.
HANDOVER_DIR="$KAIREN_TEMP/kairen-handover"
HANDOVER_BUNDLE="$HANDOVER_DIR/work.bundle"
TASK_FILE="$HANDOVER_DIR/task.md"
HANDOVER_JSON="$HANDOVER_DIR/handover.json"
# claude: the checkout Claude works in, and the one folder outside it Claude may write to (--add-dir),
# for what it is told to write on a first round.
WORK_DIR="${GITHUB_WORKSPACE:?GITHUB_WORKSPACE is not set: run this from the runner workflow}/work"
OUT_DIR="$KAIREN_TEMP/kairen-out"
# install.sh → run-claude.sh: "installed <command>" or "failed <command>"; absent when there was no lockfile.
INSTALL_NOTE="$KAIREN_TEMP/kairen-install.txt"
# checkout.sh → run-claude.sh, on a pull request's round whose base moved on: "merged <base>", or
# "conflicts <base>" then the conflicted paths one per line; absent when nothing was merged.
MERGE_NOTE="$KAIREN_TEMP/kairen-merge.txt"
# browser.sh → run-claude.sh, when QA opens the application: the browser server's folder, and the
# note "ready" or "failed", absent when it never ran.
BROWSER_DIR="$KAIREN_TEMP/kairen-browser"
BROWSER_NOTE="$KAIREN_TEMP/kairen-browser.txt"
# Where Claude saves its screenshots, in the checkout: the browser server writes nowhere else.
SCREENSHOTS_NAME="kairen-qa"
SCREENSHOTS_DIR="$WORK_DIR/$SCREENSHOTS_NAME"
TITLE_FILE="$OUT_DIR/kairen-pr-title.txt"
BODY_FILE="$OUT_DIR/kairen-pr-body.md"
# Claude Code's output (--output-format stream-json: a JSON object per line), and its result object, the last line.
# The stream holds what Claude read and what its commands printed: it never leaves the claude job's machine.
CLAUDE_STREAM="$KAIREN_TEMP/claude-stream.jsonl"
CLAUDE_JSON="$KAIREN_TEMP/claude.json"
# The progress reporter's state (run-claude.sh): lines of the stream Kairen has, and the flags that stop it.
PROGRESS_DIR="$KAIREN_TEMP/kairen-progress"
# claude → deliver (artifact kairen-result): Claude's new commits (absent when there are none),
# its result, and the title and description it wrote. All of it untrusted in `deliver`. For an
# analysis, claude → report: the result only, whose text is the report.
RESULT_DIR="$KAIREN_TEMP/kairen-result"
RESULT_BUNDLE="$RESULT_DIR/work.bundle"
RESULT_JSON="$RESULT_DIR/claude.json"
RESULT_TITLE="$RESULT_DIR/kairen-pr-title.txt"
RESULT_BODY="$RESULT_DIR/kairen-pr-body.md"
# QA's screenshots, claude → report: at most this many, none larger than this many bytes (MAX_SCREENSHOTS
# and MAX_SCREENSHOT_BYTES in src/lib/control-plane/verdict-screenshots.ts, which checks them again).
RESULT_SCREENSHOTS="$RESULT_DIR/screenshots"
MAX_SCREENSHOTS=6
MAX_SCREENSHOT_BYTES=2000000
# Why the job failed: reason.sh hands it to the job's outputs, report-failure posts it.
FAILURE_FILE="$KAIREN_TEMP/kairen-failure.md"
# Every comment the runner posts starts with this: Kairen's observer skips comments starting with **Kairen.
COMMENT_HEADER='**Kairen developer run**'

# One line for the log as a workflow annotation (GitHub's escaping: %, CR, LF).
annotate() {
  local level=$1 message=$2
  message=${message//'%'/'%25'}
  message=${message//$'\r'/'%0D'}
  message=${message//$'\n'/'%0A'}
  printf '::%s::%s\n' "$level" "$message"
}

# fail <reason>: stops the step, keeping the reason for the failure comment on the thread.
fail() {
  printf '%s\n' "$1" > "$FAILURE_FILE"
  annotate error "$1"
  exit 1
}

lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

# Claude's texts reach jq as JSON (claude.json, the stream's lines) or whole from a file
# (--rawfile), never as raw input: jq -R and -Rs cut a multi-byte character in two wherever a
# long text crosses their read buffer, and print U+FFFD for its halves (jq 1.7 to 1.8.1 at
# least). --rawfile and --slurpfile keep every character, at any offset.
# clip($n): cut to that many characters (not bytes: never half a UTF-8 sequence), " …" when cut.
# defused: "@claude" or "@codex" in anything the runner posts would start the project's own agent
# workflow, if it has one (claude.yml matches the bare string, case-insensitively, even inside
# code), on the same branch. A zero-width space after the @ keeps the text readable and inert. jq
# rather than sed: GNU sed's I flag and \x escapes do not exist in BSD sed.
TEXT_JQ='
  def clip($n): if length > $n then .[0:$n] + " …" else . end;
  def defused: gsub("@(?<name>claude|codex)"; "@\u200b\(.name)"; "i");'

# clip <characters> <file>: the file's text cut to that many characters, " …" when cut.
clip() { jq -nj --argjson n "$1" --rawfile text "$2" "$TEXT_JQ \$text | clip(\$n)"; }

is_sha() { [[ "$1" =~ ^[0-9a-f]{40}([0-9a-f]{24})?$ ]]; }

# The same number rules GitHub has: positive, no sign, no leading zero.
is_number() { [[ "$1" =~ ^[1-9][0-9]{0,17}$ ]]; }

valid_branch() {
  local input=$1 value=$2
  # A conservative charset first (no spaces, no @{…}, no leading dash an argv could take for an
  # option), then git's own rules (no "..", no ".lock", no empty component).
  if [[ ! "$value" =~ ^[A-Za-z0-9._/-]{1,200}$ ]] || [[ "$value" == -* ]] || [ "$value" = HEAD ] ||
    ! git check-ref-format "refs/heads/$value"; then
    fail "Kairen's runner refused the input $input=\"$value\": not a branch name it accepts."
  fi
}

# An exploration's analysis (.github/workflows/kairen-analysis.yml, KAIREN_MODE=analysis) rather
# than a mission's hand-over: Claude Code reads the project at its base branch and writes a
# report, which the report job posts to Kairen. Nothing is pushed and nothing is commented.
analysis_mode() { [ "${KAIREN_MODE:-}" = analysis ]; }

# An https URL on Kairen's own address, as `name` of the dispatch: empty, or refused.
valid_url() {
  local input=$1 value=$2
  [ -z "$value" ] || [[ "$value" =~ ^https://[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]{0,200})?$ ]] ||
    fail "Kairen's runner refused the input $input=\"$value\": an https URL, or empty."
}

# The inputs both kinds of dispatch share; sets REPO_OWNER and REPO_NAME.
validate_common_inputs() {
  local refused="Kairen's runner refused the input"
  [[ "${KAIREN_DISPATCH_ID:-}" =~ ^[A-Za-z0-9-]{8,64}$ ]] || fail "$refused dispatch_id=\"${KAIREN_DISPATCH_ID:-}\": 8 to 64 letters, digits or dashes."
  # GitHub's rules: an owner is 1-39 letters, digits or single dashes; a repository name 1-100 of [A-Za-z0-9._-].
  if [[ ! "${KAIREN_REPOSITORY:-}" =~ ^([A-Za-z0-9][A-Za-z0-9-]{0,38})/([A-Za-z0-9._-]{1,100})$ ]] ||
    [ "${BASH_REMATCH[2]}" = . ] || [ "${BASH_REMATCH[2]}" = .. ]; then
    fail "$refused repository=\"${KAIREN_REPOSITORY:-}\": expected owner/name."
  fi
  REPO_OWNER=${BASH_REMATCH[1]}
  REPO_NAME=${BASH_REMATCH[2]}
  valid_branch base "${KAIREN_BASE:-}"
  valid_branch branch "${KAIREN_BRANCH:-}"
  # The runner pushes to the work branch without asking anyone: never to the branch pull requests merge into.
  [ "$KAIREN_BRANCH" != "$KAIREN_BASE" ] || fail "$refused branch=\"$KAIREN_BRANCH\": it is the base branch, which the runner never pushes to."
}

# The run's own settings: its model, where it reports, who pays, and its ceilings.
validate_run_inputs() {
  local refused="Kairen's runner refused the input"
  # Kairen's MODEL_ID_PATTERN: a plain model id, so it can only ever be read as --model's value.
  [ -z "${KAIREN_MODEL:-}" ] || [[ "$KAIREN_MODEL" =~ ^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$ ]] || fail "$refused model=\"$KAIREN_MODEL\": a model id such as claude-opus-5-5, or empty."
  # Where the claude job posts Claude Code's progress: Kairen's own address, over https.
  valid_url progress_url "${KAIREN_PROGRESS_URL:-}"
  # Which Claude credential pays for the run: the project's setting in Kairen (run-claude.sh).
  [ -z "${KAIREN_BILLING:-}" ] || [[ "$KAIREN_BILLING" =~ ^(auto|plan|api)$ ]] || fail "$refused billing=\"$KAIREN_BILLING\": auto, plan or api, or empty."
  # The run's ceiling on Claude's turns, which Kairen sets from the mission's size or the analysis's kind (run-claude.sh):
  # an analysis reads, never writes, and an inventory of a whole repository may take up to 300.
  local most_turns=200
  ! analysis_mode || most_turns=300
  if [ -n "${KAIREN_MAX_TURNS:-}" ] && { [[ ! "$KAIREN_MAX_TURNS" =~ ^[1-9][0-9]{1,2}$ ]] || [ "$KAIREN_MAX_TURNS" -gt "$most_turns" ]; }; then
    fail "$refused max_turns=\"$KAIREN_MAX_TURNS\": a number of turns from 10 to $most_turns, or empty."
  fi
  if [ -n "${KAIREN_MAX_MINUTES:-}" ] && { [[ ! "$KAIREN_MAX_MINUTES" =~ ^[0-9]{1,3}(\.[0-9]{1,2})?$ ]] || ! awk -v m="$KAIREN_MAX_MINUTES" 'BEGIN { exit !(m > 0 && m <= 150) }'; }; then
    fail "$refused max_minutes=\"$KAIREN_MAX_MINUTES\": minutes, more than 0 and at most 150, or empty."
  fi
  # Dollars, up to 1,000 with cents: Claude Code's --max-budget-usd (run-claude.sh).
  if [ -n "${KAIREN_MAX_BUDGET:-}" ] && { [[ ! "$KAIREN_MAX_BUDGET" =~ ^[1-9][0-9]{0,3}(\.[0-9]{1,2})?$ ]] || [ "${KAIREN_MAX_BUDGET%%.*}" -ge 1000 ]; }; then
    fail "$refused max_budget=\"$KAIREN_MAX_BUDGET\": dollars from 1 to 999.99, or empty."
  fi
  [ -z "${KAIREN_ALLOW_WORKFLOW_CHANGES:-}" ] || [[ "$KAIREN_ALLOW_WORKFLOW_CHANGES" =~ ^(true|false)$ ]] ||
    fail "$refused allow_workflow_changes=\"$KAIREN_ALLOW_WORKFLOW_CHANGES\": true or false, or empty."
}

# The owner's opt-in for one mission (the workflow_dispatch input allow_workflow_changes, never
# set by an agent): only with it does the deliver job's token carry Workflows: write and does
# deliver.sh push changes to the protected paths, .github/workflows/ for every project, and
# .github/ and scripts/runner/ for the runner repository itself.
workflow_changes_allowed() { [ "${KAIREN_ALLOW_WORKFLOW_CHANGES:-}" = true ]; }
WORKFLOW_OPT_IN="The project's owner can allow it for this mission only: Workflow changes → Allow on the mission's screen in Kairen, then hand the task over again (it is dispatched with allow_workflow_changes set to true); no agent can set it."

# Checks every dispatch input and sets REPO_OWNER and REPO_NAME. Refuses before anything runs.
validate_inputs() {
  if analysis_mode; then
    validate_analysis_inputs
    return
  fi
  local refused="Kairen's runner refused the input"
  validate_common_inputs
  is_number "${KAIREN_THREAD:-}" || fail "$refused thread=\"${KAIREN_THREAD:-}\": an issue or pull request number."
  is_number "${KAIREN_COMMENT_ID:-}" || fail "$refused comment_id=\"${KAIREN_COMMENT_ID:-}\": a comment id."
  [ -z "${KAIREN_ISSUE:-}" ] || is_number "$KAIREN_ISSUE" || fail "$refused issue=\"$KAIREN_ISSUE\": an issue number, or empty."
  [ -z "${KAIREN_PULL_REQUEST:-}" ] || is_number "$KAIREN_PULL_REQUEST" || fail "$refused pull_request=\"$KAIREN_PULL_REQUEST\": a pull request number, or empty."
  [[ "${KAIREN_MISSION_ID:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$ ]] || fail "$refused mission_id=\"${KAIREN_MISSION_ID:-}\"."
  # The title becomes the pull request's: one line of text.
  if [ -z "${KAIREN_TITLE:-}" ] || [ "${#KAIREN_TITLE}" -gt 256 ] || [[ "$KAIREN_TITLE" =~ [[:cntrl:]] ]]; then
    fail "$refused title: one line of 1 to 256 characters."
  fi
  validate_run_inputs
}

# An analysis's dispatch: the exploration it answers, where Kairen serves the task and takes the
# report (analysis_url, required), and a ceiling in dollars. `branch` is the workflow's own local
# name for the checkout, never pushed; no thread or comment is involved, and a pull request only
# as a diagnosis's (KAIREN_ANALYSIS_PR and KAIREN_ANALYSIS_HEAD_SHA), whose head it reads.
validate_analysis_inputs() {
  local refused="Kairen's runner refused the input"
  validate_common_inputs
  [[ "${KAIREN_EXPLORATION_ID:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$ ]] || fail "$refused exploration_id=\"${KAIREN_EXPLORATION_ID:-}\"."
  [ -n "${KAIREN_ANALYSIS_URL:-}" ] || fail "$refused analysis_url: Kairen's https URL for the analysis is required."
  valid_url analysis_url "$KAIREN_ANALYSIS_URL"
  # A diagnosis's analysis reads a pull request's head (prepare-analysis.sh): its number and the
  # commit Kairen diagnosed, both or neither. Never KAIREN_PULL_REQUEST, which is a mission's round.
  [ -z "${KAIREN_ANALYSIS_PR:-}" ] || is_number "$KAIREN_ANALYSIS_PR" || fail "$refused pull_request=\"$KAIREN_ANALYSIS_PR\": a pull request number, or empty."
  [ -z "${KAIREN_ANALYSIS_HEAD_SHA:-}" ] || is_sha "$KAIREN_ANALYSIS_HEAD_SHA" || fail "$refused head_sha=\"$KAIREN_ANALYSIS_HEAD_SHA\": a full commit sha, or empty."
  if [[ -n "${KAIREN_ANALYSIS_PR:-}" && -z "${KAIREN_ANALYSIS_HEAD_SHA:-}" ]] || [[ -z "${KAIREN_ANALYSIS_PR:-}" && -n "${KAIREN_ANALYSIS_HEAD_SHA:-}" ]]; then
    fail "$refused pull_request and head_sha: both, or neither."
  fi
  [ -z "${KAIREN_LIVE:-}" ] || [[ "$KAIREN_LIVE" =~ ^(true|false)$ ]] || fail "$refused live=\"$KAIREN_LIVE\": true or false, or empty."
  ! live_mode || [ -n "${KAIREN_ANALYSIS_PR:-}" ] || fail "$refused live=\"true\": only on a pull request."
  validate_run_inputs
}

# QA opening the application (the workflow's input live, set by a project's setting in Kairen): an
# analysis of a pull request whose claude job installs the project, starts it and drives a browser
# in it. The project's own code then runs beside the Claude credential, as in the developer runner.
live_mode() { analysis_mode && [ "${KAIREN_LIVE:-}" = true ]; }

# The dispatch's token for Kairen (progress, and an analysis's task and report), from the event
# payload, never from the environment, so that no step's log ever shows it; empty when unusable.
dispatch_token() {
  local token=""
  if [ -n "${GITHUB_EVENT_PATH:-}" ] && [ -r "$GITHUB_EVENT_PATH" ]; then
    token=$(jq -r '.inputs.progress_token // "" | strings' "$GITHUB_EVENT_PATH" 2> /dev/null || true)
  fi
  [[ "$token" =~ ^[A-Za-z0-9_-]{16,200}$ ]] || token=""
  printf '%s' "$token"
}

# token_headers <file> <token>: curl's Authorization header in a file only the job can read, not
# on a command line where any process could list it; the token masked in the log first.
token_headers() {
  printf '::add-mask::%s\n' "$2"
  (umask 077 && printf 'Authorization: Bearer %s\n' "$2" > "$1")
}

# Git reaches the project repository with the job's token through git's environment config
# (GIT_CONFIG_COUNT, git 2.31+), appended to whatever the environment already sets, for this
# script only: no repository keeps the credential in its .git/config.
git_auth() {
  [ -n "${GH_TOKEN:-}" ] || return 0
  local header index=${GIT_CONFIG_COUNT:-0}
  [[ "$index" =~ ^[0-9]+$ ]] || index=0
  header="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')"
  # GitHub masks the token, not its base64 form.
  printf '::add-mask::%s\n' "${header#AUTHORIZATION: basic }"
  export "GIT_CONFIG_KEY_$index=http.${GITHUB_SERVER_URL:-https://github.com}/.extraheader"
  export "GIT_CONFIG_VALUE_$index=$header"
  export GIT_CONFIG_COUNT=$((index + 1))
}

remote_url() {
  printf '%s/%s.git' "${GITHUB_SERVER_URL:-https://github.com}" "$KAIREN_REPOSITORY"
}

# fetch_branches <bare repository>: the base branch and, when origin has it, the work branch,
# into refs/remotes/origin/*. The other branches are not the run's business.
fetch_branches() {
  local dir=$1 url heads errors="$KAIREN_TEMP/kairen-git-error.txt"
  url=$(remote_url)
  if ! heads=$(git -C "$dir" ls-remote --heads "$url" 2> "$errors"); then
    fail "Kairen's runner could not reach $KAIREN_REPOSITORY: $(head -c 500 "$errors")"
  fi
  # Not `cut | grep -q`: under pipefail, grep -q quitting at the first match makes cut die of
  # SIGPIPE, which fails the pipeline once enough branches follow the match. Ref names hold no
  # tab or newline, so this literal match is exact.
  has_head() { [[ $'\n'"$heads"$'\n' == *$'\t'"refs/heads/$1"$'\n'* ]]; }
  has_head "$KAIREN_BASE" || fail "The base branch $KAIREN_BASE does not exist on $KAIREN_REPOSITORY."
  local refspecs
  refspecs=("+refs/heads/$KAIREN_BASE:refs/remotes/origin/$KAIREN_BASE")
  if has_head "$KAIREN_BRANCH"; then
    refspecs+=("+refs/heads/$KAIREN_BRANCH:refs/remotes/origin/$KAIREN_BRANCH")
  fi
  if ! git -C "$dir" -c core.hooksPath=/dev/null fetch --quiet --no-tags "$url" "${refspecs[@]}" 2> "$errors"; then
    fail "Kairen's runner could not fetch $KAIREN_BASE and $KAIREN_BRANCH from $KAIREN_REPOSITORY: $(head -c 500 "$errors")"
  fi
}

run_url() {
  printf '%s/%s/actions/runs/%s' "${GITHUB_SERVER_URL:-https://github.com}" "${GITHUB_REPOSITORY:-}" "${GITHUB_RUN_ID:-}"
}

# What a run cost, for Kairen to count on the mission (src/lib/control-plane/usage.ts): one line of
# JSON holding only numbers and a plain model id, whatever the input holds, since the claude job's
# machine ran Claude's commands and could have written it. Nothing when there is nothing to count.
USAGE_JQ='
  def count: if type == "number" and . >= 0 then . else 0 end;
  def measure: if type == "number" and . >= 0 then . else null end;
  def id: if type == "string" and test("^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$") then . else null end;
  def checked:
    { costUsd: (.costUsd | if type == "number" and . >= 0 then . else null end), model: (.model | id),
      inputTokens: (.inputTokens | count), outputTokens: (.outputTokens | count),
      cacheReadTokens: (.cacheReadTokens | count), cacheWriteTokens: (.cacheWriteTokens | count),
      billing: (.billing | if . == "plan" or . == "api" then . else null end),
      turns: (.turns | measure), durationMs: (.durationMs | measure), permissionDenials: (.permissionDenials | measure) }
    | select(.costUsd != null or (.inputTokens + .outputTokens + .cacheReadTokens + .cacheWriteTokens) > 0)
    | with_entries(select(.value != null));
  def total(f): [.[] | objects | f | count] | add // 0;
  def of_result($model):
    (.modelUsage | if type == "object" then . else {} end) as $models
    | (.usage | if type == "object" then . else {} end) as $usage
    | ($models | to_entries | map(select(.value | type == "object")) | sort_by(-(.value.outputTokens | count)) | first | .key? | id) as $main
    | { costUsd: .total_cost_usd, model: (($model | id) // $main), billing: .kairen_billing,
        turns: .num_turns, durationMs: .duration_ms, permissionDenials: (.permission_denials | if type == "array" then length else null end) }
      + if ($models | length) > 0 then
          { inputTokens: ($models | total(.inputTokens)), outputTokens: ($models | total(.outputTokens)),
            cacheReadTokens: ($models | total(.cacheReadInputTokens)), cacheWriteTokens: ($models | total(.cacheCreationInputTokens)) }
        else
          { inputTokens: $usage.input_tokens, outputTokens: $usage.output_tokens,
            cacheReadTokens: $usage.cache_read_input_tokens, cacheWriteTokens: $usage.cache_creation_input_tokens }
        end
    | checked;'

# usage_of_result <file>: the usage line from Claude Code's JSON result (its first object).
usage_of_result() {
  jq -cn --arg model "${KAIREN_MODEL:-}" "$USAGE_JQ first(inputs | objects) | of_result(\$model)" "$1" 2> /dev/null || true
}

# The stream's last result object, or nothing. The stream is read whole and cut into lines inside
# jq, which skips those that are not JSON (what a crash printed): read as raw input, a long line
# would come out with its characters broken (lib.sh).
stream_result() {
  jq -cn --rawfile stream "$CLAUDE_STREAM" 'last($stream | split("\n")[] | fromjson? | objects | select(.type == "result")) | objects' 2> /dev/null
}

# The last result in the stream says the subscription's usage limit stopped it (the CLI's wording
# for the session, weekly or plan limits, or a 429 from the API).
stopped_by_plan_limit() {
  stream_result |
    jq -e '(.is_error == true) and (((.result // "") | tostring | test("usage limit|session limit|weekly limit|hit your (\\w+ )?limit|limit (reached|will reset|resets)|out of (extra )?usage|rate.?limit|\\b429\\b"; "i")) or (.api_error_status == 429))' > /dev/null 2>&1
}

# usage_checked <json>: a usage line another job handed on, checked again.
usage_checked() {
  printf '%s' "$1" | jq -cn "$USAGE_JQ first(inputs | objects) | checked" 2> /dev/null || true
}

# usage_comment <json>: the hidden line Kairen reads in the runner's comments, or nothing.
usage_comment() {
  [ -z "$1" ] || printf '\n<!-- Kairen-Usage: %s -->\n' "$1"
}

# post_comment <number> <markdown file>: comments on the project's issue or pull request, mentions defused.
post_comment() {
  local number=$1 file=$2 payload="$KAIREN_TEMP/kairen-comment-payload.json"
  jq -n --rawfile body "$file" "$TEXT_JQ {body: (\$body | defused)}" > "$payload"
  gh api --method POST "repos/$KAIREN_REPOSITORY/issues/$number/comments" --input "$payload" > /dev/null
}
