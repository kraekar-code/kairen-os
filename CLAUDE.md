@AGENTS.md

# Before opening a PR

Same rule as the "Before opening a PR" section of AGENTS.md: run
`npm run verify` (lint, typecheck, tests, build; stops at the first failure)
and confirm it passes before you open a pull request or push to one. Never
open a PR or push to one while it fails.

# Acceptance criteria

As in the "Acceptance criteria" section of AGENTS.md: each criterion names an
observable behaviour or output that a test or manual check can verify, avoids
vague wording, and the criteria together cover the stated scope.

Good: `npm run verify` exits non-zero when `npm run lint` reports an error,
and the build step does not start.

Bad: The verification script works correctly and is robust.
