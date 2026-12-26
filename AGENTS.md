<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Before opening a PR

Run the full check locally and confirm it passes before you open a pull
request or push to one that is already open:

```bash
npm run verify
```

It runs `lint`, `typecheck` (`next typegen && tsc --noEmit`), `test` and
`build` in that order and stops with a non-zero exit code at the first step
that fails. Never open a PR or push to one while it fails: fix what it
reports and run it again. If a step cannot run in your environment, do not
open or push to the PR: every step must run and pass first, and a note in the
PR description does not replace a passing `npm run verify`.

# Acceptance criteria

When you write or refine a mission's acceptance criteria, each criterion must:

- describe an observable behaviour or output (a page shows X, a command
  exits with Y, an API returns Z) that a test or a short manual check can
  confirm or refute;
- avoid vague wording such as "works well", "is fast", "clean", "properly"
  or "as expected": name the value, the state or the threshold instead;
- stay within the stated scope, and together cover all of it, so every part
  of the scope is checked by at least one criterion.

Good: `npm run verify` exits non-zero when `npm run lint` reports an error,
and the build step does not start.

Bad: The verification script works correctly and is robust.

# Database schema changes

The Postgres stores apply their schema themselves on the first request after
a deploy (`src/lib/council/schema-migration.ts`): nothing is run by hand in
Neon. Two lists, two rules:

- **Schema statements** (`CONTROL_POSTGRES_SCHEMA_STATEMENTS`) are replayed
  whole every time one of them changes. Only `CREATE TABLE/INDEX … IF NOT EXISTS` and
  `ALTER TABLE … ADD COLUMN IF NOT EXISTS` belong there; a test rejects
  anything else.
- **Everything that changes data already stored** (a backfill, a rename,
  moving rows, a type change, promoting a JSONB field to a column) is a data
  migration appended to `CONTROL_DATA_MIGRATIONS`
  (`src/lib/control-plane/store/data-migrations.ts`), with the next number
  (`0002_…`). It runs once per database and is recorded in
  `kairen_data_migrations`. Never edit, reorder or remove one that has
  shipped.

A data migration can be cut off and run again, and the previous deployment
keeps serving while it runs: make a second run correct (one statement, or
statements that only pick unmigrated rows), and keep the code reading both
shapes until it has run in production; remove that fallback in a later
change.
