#!/bin/bash
# The runner repository's secrets, checked where they are used, before anything else happens
# there: `credentials.sh github` in the prepare job (the App or a token, to reach the project
# repository), `credentials.sh delivery` right after it (the App can mint the deliver job's
# write token: checked before Claude spends its run, since GitHub refuses a token with a
# permission the App lacks; and says whether the owner allowed workflow changes, which
# deliver.sh refuses otherwise), `credentials.sh claude` in the claude job (the Claude credential).
# Each job references only its own secrets, and a secret cannot be tested in a step's `if:`, so
# the job passes their presence as KAIREN_HAS_* ("true" or "false").
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

secrets="${GITHUB_REPOSITORY:-the runner repository}'s Actions secrets"
case "${1:-}" in
  github)
    # Kairen reads the key as the choice of the app (runner.ts): a token does not stand in for a missing App ID.
    if [ "${KAIREN_HAS_APP_KEY:-}" = true ] && [ "${KAIREN_HAS_APP_ID:-}" != true ]; then
      fail "Kairen's runner has KAIREN_GITHUB_APP_PRIVATE_KEY but no KAIREN_GITHUB_APP_ID: add the Kairen GitHub App's ID to $secrets."
    fi
    if [ "${KAIREN_HAS_APP_KEY:-}" != true ] && [ "${KAIREN_HAS_TOKEN:-}" != true ]; then
      fail "Kairen's runner has no way into the projects' repositories: add KAIREN_GITHUB_APP_ID and KAIREN_GITHUB_APP_PRIVATE_KEY (or KAIREN_GITHUB_TOKEN) to $secrets."
    fi
    if [ "${KAIREN_HAS_APP_KEY:-}" = true ]; then access="Kairen GitHub App tokens"; else access="KAIREN_GITHUB_TOKEN"; fi
    printf 'Credentials: %s for the project repository.\n' "$access"
    ;;
  delivery)
    # KAIREN_WRITE_CHECK: the outcome of the prepare job's trial mint of the deliver job's token.
    # Workflows: write only with the owner's opt-in (lib.sh): the token asks for it then only.
    if workflow_changes_allowed; then needed="Contents, Issues, Pull requests and Workflows"; else needed="Contents, Issues and Pull requests"; fi
    if [ "${KAIREN_HAS_APP_KEY:-}" = true ] && [ "${KAIREN_WRITE_CHECK:-}" != success ]; then
      fail "The Kairen GitHub App cannot get write access to ${KAIREN_REPOSITORY:-the project repository}, which Kairen's runner needs to deliver Claude Code's work: give the App $needed: Read and write, accept the new permissions on its installation, and make sure it is installed on that repository. Claude Code did not run."
    fi
    printf 'Delivery: %s.\n' "$([ "${KAIREN_HAS_APP_KEY:-}" = true ] && echo "the App can mint the write token" || echo "KAIREN_GITHUB_TOKEN")"
    if workflow_changes_allowed; then
      printf 'Workflow changes: allowed by the owner for this mission (allow_workflow_changes is true): changes under .github/workflows/, and on the runner repository under .github/ and scripts/runner/, are pushed.\n'
    else
      printf 'Workflow changes: refused. A change under .github/workflows/, or on the runner repository under .github/ or scripts/runner/, fails the delivery, which names the files and pushes nothing. %s\n' "$WORKFLOW_OPT_IN"
    fi
    ;;
  claude)
    [ "${KAIREN_HAS_CLAUDE:-}" = true ] ||
      fail "Kairen's runner has no Claude credential: add ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN to $secrets."
    printf 'Credentials: a Claude credential for Claude Code.\n'
    ;;
  *)
    fail "credentials.sh: expected github, delivery or claude, not \"${1:-}\"."
    ;;
esac
