---
name: update-openai-prices
description: Refresh the OpenAI token prices Kairen uses to estimate what its agents cost (src/lib/control-plane/openai-prices.ts) from OpenAI's current list prices, then open a pull request. Use when asked to update, refresh or check the OpenAI prices, price table or token costs ("mets à jour les prix OpenAI", "table des prix des tokens"), when a new OpenAI model is added to the registry, or on a recurring price check.
---

# Update Kairen's OpenAI prices

Kairen prices every OpenAI call it records from `OPENAI_PRICES` in
`src/lib/control-plane/openai-prices.ts` (wired into `BUILT_IN_PRICES` in
`usage.ts`). A model missing from that table is counted but unpriced: the
Costs screen shows "≥" instead of a cost. A wrong price is worse: it goes
unnoticed and is frozen into every call recorded with it. This skill keeps
the table in line with OpenAI's list prices.

The rule throughout: **nothing is guessed.** Every price that goes into the
table is confirmed from OpenAI itself, or from two independent sources when
OpenAI's pages cannot be reached. Prices the user pastes from OpenAI's
pricing page count as OpenAI's: apply them, and still run the comparison to
report what they leave out.

## 1. Set up

```bash
# first, the set-up AGENTS.md asks for before a commit, if any
git fetch origin main && git checkout -b <branch> origin/main   # unless a branch is already assigned
npm ci                                 # if node_modules is missing
```

## 2. Get the leads

```bash
npm run prices:openai
```

It compares the table with LiteLLM's machine-readable price list and prints
four sections: *Price differs*, *Not in Kairen's table*, *In Kairen's table,
gone upstream*, *Retiring within 60 days*, with a line ready to paste for
each price. Behind an egress proxy (Claude Code on the web), Node's fetch
needs `NODE_USE_ENV_PROXY=1 npm run prices:openai`; if that still fails:

```bash
curl -sSo /tmp/litellm.json https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json
npm run prices:openai -- --from /tmp/litellm.json
```

LiteLLM is edited by hand and lags or errs at times: its output is a list of
leads, never the answer.

## 3. Confirm with OpenAI

1. Fetch OpenAI's pricing page, https://developers.openai.com/api/docs/pricing
   (Standard tier, text tokens). The model pages
   (`https://developers.openai.com/api/docs/models/<model>`) give one model's
   price and its snapshots.
2. If OpenAI's domains are blocked (they are in the Claude Code web sandbox),
   confirm each lead with **two independent sources** found by web search:
   OpenAI's announcement or community forum post first, then the model's page
   on a cloud that resells it (Azure, Bedrock) or reputable press. Two
   aggregators copying each other count as one.
3. Look for what LiteLLM cannot tell you:
   - **Promotions ending.** The table's comments name every promotional price
     and its end date (GPT-5.6 Sol: $4 / $20 "at least through 2026-11-21",
     list price $5 / $0.50 cached / $6.25 cache write / $30). Once a
     promotion is over, restore the list price.
   - **Models released since `OPENAI_PRICES_CHECKED_ON`**: search "OpenAI API
     new model pricing <month> <year>".
   - **Models Kairen's deployment runs.** A registry model (`KAIREN_MODELS_JSON`,
     or its old name `COUNCIL_MODELS_JSON`) missing from the table is the priority: ask the
     user which OpenAI models they have configured if you cannot tell.

If a lead cannot be confirmed, leave that row as it is and say so in the pull
request.

## 4. Edit the table

In `src/lib/control-plane/openai-prices.ts`:

- USD per million tokens, **Standard tier**. Batch, Flex, Priority and the
  +10% for FedRAMP or regional (data residency) processing are not modelled:
  don't put them in.
- One row per model ID exactly as the API names it: `input`, `cachedInput`
  (omit it when the model has no prompt caching), `cacheWrite` (only when
  OpenAI bills a cache write, GPT-5.6 onward), `output`, and `longContext`
  with the same fields when the model has rates above 272K input tokens
  (`OPENAI_LONG_CONTEXT_ABOVE`; if OpenAI moves that threshold, change it).
- A dated snapshot (`gpt-5-2025-08-07`) takes its model's price by itself;
  list one only when OpenAI prices it differently from its model.
- A model ID OpenAI documents as billed as another (`gpt-daybreak-blue-latest`
  → `gpt-5.6-sol`) goes in `OPENAI_ALIASES`, not as a copied row, so it
  follows its model's price.
- Never add a model by analogy ("probably the same as…"). A model that is
  not confirmed stays out: it is unpriced, and that is visible.
- Drop a model after OpenAI has shut it down (the *gone upstream* section,
  once confirmed). Before that it is still callable and keeps its price.
- Keep what the file leaves out on purpose out: fine-tunes, legacy GPT-4 and
  GPT-3.5 Turbo, and the audio, realtime, search, image and transcription
  models. Kairen's agents don't call them, and their audio, image or
  per-minute prices have no place in a text-token table; if the user supplies
  them, say so rather than force them in. If that list changes, change
  `LEFT_OUT` in `scripts/openai-prices.ts` with it.
- Group rows by family, newest first, as the file does, and keep a comment on
  every promotional price with its end date and the list price behind it.
- Set `OPENAI_PRICES_CHECKED_ON` to today.

Then:

- `docs/control-center/configuration.md` ("Prices"): update it if it names
  the date or a price that changed.
- `src/lib/control-plane/usage.test.ts` pins a few prices (`gpt-6-sol` and
  its long-context rates, `gpt-5`, `gpt-4o-2024-05-13`, `gpt-5.4-mini`,
  `o3-pro`, the `gpt-daybreak-red-latest` alias): if one of those changed or
  was removed, move the test to a current model rather than deleting it.

## 5. Verify

```bash
npm run prices:openai        # what is left should be exactly what you chose to leave, and say why in the PR
bash scripts/test-control-plane.sh
npm test && npm run lint && npx tsc --noEmit
```

## 6. Pull request

Commit (`Refresh OpenAI list prices (<date>)`) and open a pull request
against `main` whose body has:

- a table of every change: model, old price → new price, and the source that
  confirmed it (a link each);
- what was checked and left as it is, and any lead that could not be
  confirmed;
- the reminder that a cost is frozen when recorded: new prices apply to the
  calls that follow, not to the past.

If nothing changed, don't open a pull request just to move the date: tell
the user the table is current, with the sources you checked.

Out of scope: Anthropic's prices (`BUILT_IN_PRICES` in `usage.ts`), the
deployment's `KAIREN_MODEL_PRICING_JSON` / `COUNCIL_MODEL_PRICING_JSON`
variables (they override the table; ask before touching them).
