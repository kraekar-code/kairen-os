#!/bin/bash
# Fast loop for the control plane: compile the test tree, run only its tests.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf .test-dist
npx tsc -p tsconfig.test.json
node --require ./scripts/test-alias.cjs --test ".test-dist/lib/control-plane/**/*.test.js"
