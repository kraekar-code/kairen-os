#!/bin/bash
# Job `claude`, after checkout.sh and before Claude: installs the project's dependencies from the
# lockfile at the root of $WORK_DIR, so that Claude does not spend its first turns, and their
# tokens, on an install. The workflow restores the package manager's cache for this repository
# and lockfile before this step, and saves it after.
#
# It runs the project's install scripts, as everything in this job does, and holds no credential:
# the Claude credential reaches the Claude Code step only. A project without a lockfile is left to
# Claude. An install that fails does not stop the run: run-claude.sh tells Claude, who installs
# what the checks need. $INSTALL_NOTE says which of the three happened.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

validate_inputs
[ -d "$WORK_DIR/.git" ] || fail "Kairen's runner has no checkout to install the dependencies of: checkout.sh did not run."
cd "$WORK_DIR"
rm -f "$INSTALL_NOTE"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

if [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then
  install=(npm ci --no-audit --no-fund)
elif [ -f pnpm-lock.yaml ]; then
  install=(corepack pnpm install --frozen-lockfile)
elif [ -f yarn.lock ]; then
  install=(corepack yarn install --frozen-lockfile)
else
  printf 'No lockfile at the root of %s: Claude installs what the project needs.\n' "$KAIREN_REPOSITORY"
  exit 0
fi

command="${install[*]}"
printf 'Installing the dependencies of %s: %s\n' "$KAIREN_REPOSITORY" "$command"
status=0
"${install[@]}" || status=$?
if [ "$status" -eq 0 ]; then
  printf 'installed %s\n' "$command" > "$INSTALL_NOTE"
else
  printf 'failed %s\n' "$command" > "$INSTALL_NOTE"
  annotate warning "Installing the dependencies of $KAIREN_REPOSITORY ($command) failed with exit code $status: Claude Code is told to install what the checks need."
fi
