---
name: token-spend-analysis
description: Analyse what Kairen spends on model tokens (Anthropic and OpenAI API calls recorded in kairen_model_calls), find what drives the bill and recommend fixes ranked by savings. Use when asked why the Anthropic or OpenAI bill is rising, how much Kairen costs per day, which agent or role consumes the most tokens, or to audit or reduce token spend ("analyse mes consommations de tokens", "ma facture Anthropic monte", "combien coûte Kairen").
---

# Analyse Kairen's token spend

Kairen records every model call it makes in the `kairen_model_calls` table
(`data` JSONB): `provider`, `model`, `purpose`, `usage.costUsd`,
`usage.inputTokens`, `usage.outputTokens`, `usage.cacheReadTokens`,
`createdAt`. The cost is Kairen's estimate at list prices
(`CLAUDE_MODELS` in `src/lib/control-plane/agents/catalog.ts`, `OPENAI_PRICES`
in `src/lib/control-plane/openai-prices.ts`): the provider's invoice stays
the reference, but the shape matches it.

The rule throughout: **numbers come from the database, never from memory.**
Every claim in the report cites a query result.

## 1. Know what is (and is not) in the table

- **In it:** every server-side agent call: the Product Owner's
  `mission_refinement`, `coordination`, `qa_verdict`, `code_review`,
  `release_notes`, `deliverable_proposal`, Veqi and the assistant
  (`assistant_turn`, `veqi_focus_turn`), explorations, the Idea Lab, audits.
  These always run on the deployment's **API keys**, billed per token.
- **Not in it:** the Developer's Claude Code runs in GitHub Actions
  (`kairen-developer.yml`, `kairen-analysis.yml`). Their billing is the
  project's "Claude Code billing" setting: `plan` never touches the API key;
  `auto` falls back to `ANTHROPIC_API_KEY` once the Claude plan's limit is
  reached (`scripts/runner/run-claude.sh`). If the user's bill is higher
  than the table explains, ask for that setting on each project.

## 2. Reach the database

Kairen's database is the Neon project created by Vercel's Neon integration
for Kairen's Vercel project: find it with the Neon MCP tool
`list_projects` (AGENTS.md may name it). Query it with `run_sql` and its
`project_id`, read-only `SELECT`s only.

If the connector cannot see it, the Neon connector was authorised on another
organisation: ask the user to reconnect it (claude.ai → Settings →
Connectors → Neon) choosing "All projects you can access", or to run the
queries below in Neon's SQL Editor and paste the results.

## 3. Run the queries

Spend per day and provider (default: last 14 days):

```sql
SELECT created_at::date AS day, data->>'provider' AS provider,
       round(sum((data->'usage'->>'costUsd')::numeric), 2) AS usd, count(*) AS calls
FROM kairen_model_calls
WHERE created_at > now() - interval '14 days'
GROUP BY 1, 2 ORDER BY 1, 2;
```

What drives it (purpose × model), with token shape and cache use:

```sql
SELECT data->>'purpose' AS purpose, data->>'model' AS model,
       round(sum((data->'usage'->>'costUsd')::numeric), 2) AS usd, count(*) AS calls,
       round(avg((data->'usage'->>'inputTokens')::numeric)) AS avg_in,
       round(avg((data->'usage'->>'outputTokens')::numeric)) AS avg_out,
       sum((data->'usage'->>'cacheReadTokens')::bigint) AS cache_read
FROM kairen_model_calls
WHERE created_at > now() - interval '5 days'
GROUP BY 1, 2 ORDER BY usd DESC NULLS LAST LIMIT 25;
```

The most expensive day, by purpose and by project, with its time span:

```sql
SELECT data->>'purpose' AS purpose, count(*) AS calls,
       round(sum((data->'usage'->>'costUsd')::numeric), 2) AS usd,
       count(DISTINCT project_id) AS projects, min(created_at)::time, max(created_at)::time
FROM kairen_model_calls
WHERE created_at::date = '<YYYY-MM-DD>'
GROUP BY 1 ORDER BY usd DESC LIMIT 10;
```

Calls per mission, to spot a purpose called far more often than work
happens (compare with the missions moved that day: `GET /api/missions?project=<slug>`
on Kairen's API, or `kairen_missions`):

```sql
SELECT date_trunc('hour', created_at) AS hour, data->>'purpose' AS purpose, count(*)
FROM kairen_model_calls
WHERE created_at::date = '<YYYY-MM-DD>' AND data->>'purpose' = '<purpose>'
GROUP BY 1, 2 ORDER BY 1;
```

`unpricedCalls > 0` in `usage` means a model missing from the price tables:
its cost is undercounted; say so and suggest the `update-openai-prices`
skill or a `CLAUDE_MODELS` entry.

## 4. Read the results

Look for these patterns, in this order:

1. **A loop**: a purpose whose call count grows with project passes (the
   `advance` cron every 10 minutes, webhooks) rather than with missions,
   e.g. many calls per mission on a step that should run once. Find its
   call site (`grep -rn "<purpose>" src`) and check whether the input
   changed between calls. Fixing it is free savings.
2. **Big inputs without cache**: high `avg_in` and `cache_read` near 0. Check
   the call builds a stable prefix with `cache_control`.
3. **An expensive model on simple work**: Opus or Sonnet on chat turns,
   coordination, release notes. The cheapest Claude model is the last entry
   of `CLAUDE_MODELS`; role defaults are `ROLE_DEFAULT_MODELS` and
   `teamSeats` in `catalog.ts`; the owner changes a seat in the team
   settings.
4. **Volume**: many missions in parallel ("Parallel development" in the
   project's Agent rules) multiplies every per-mission cost.

## 5. Report

Write the report in the user's language, short:

- spend per day (table), and the days that stand out;
- the top 5 to 8 lines (purpose, model, calls, $), for the worst day;
- each finding with its evidence (the numbers) and one concrete fix, ranked
  by estimated daily saving; say which ones are a setting the owner changes
  and which need code;
- what the table cannot show (Claude Code runs, the provider's own invoice).

Offer to implement the code fixes. A fix to Kairen follows AGENTS.md
(its set-up first, `npm run verify` green before any push), then a pull
request. After a fix ships, re-run the queries a few days
later to measure the saving.
