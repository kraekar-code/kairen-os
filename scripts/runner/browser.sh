#!/bin/bash
# Job `claude` of an analysis whose QA opens the application (KAIREN_LIVE), after checkout.sh and
# before the project's code runs: installs the browser server Claude Code drives (Playwright's MCP
# server, in a folder of its own) and its Chromium. $BROWSER_NOTE says whether it is ready.
#
# A browser that cannot be installed does not stop the run: run-claude.sh tells Claude, whose
# verdict then rests on the code, and says so.
set -euo pipefail
# shellcheck source=scripts/runner/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

validate_inputs
live_mode || fail "browser.sh prepares QA's browser only (KAIREN_LIVE=true)."
# A fixed version: what runs beside the Claude credential changes with Kairen's code, not by itself.
version=0.0.88
rm -rf "$BROWSER_DIR"
rm -f "$BROWSER_NOTE"
mkdir -p "$BROWSER_DIR"
cd "$BROWSER_DIR"
printf '{"private":true}\n' > package.json
if npm install --no-fund --no-audit --ignore-scripts "@playwright/mcp@$version" && node node_modules/playwright/cli.js install --with-deps chromium; then
  printf 'ready\n' > "$BROWSER_NOTE"
  printf 'Browser ready for QA.\n'
else
  printf 'failed\n' > "$BROWSER_NOTE"
  annotate warning "No browser could be installed on this runner: QA reads the code without opening the application."
fi
