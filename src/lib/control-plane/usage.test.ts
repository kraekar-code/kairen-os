import assert from "node:assert/strict";
import test from "node:test";
import type { AgentProvider } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import type { Project } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";
import { makeMission } from "./testing";
import { MODEL_ID_PATTERN } from "./agents/catalog";
import { OPENAI_ALIASES, OPENAI_PRICES, OPENAI_PRICES_CHECKED_ON } from "./openai-prices";
import { usageRecords } from "./ai-usage";
import { backlogRoi, DEFAULT_COST_BY_SIZE, developmentRounds, estimateCostBySize, lookupPrice, missionRoundUsage, missionUsage, parseUsageComment, pricesFromEnv, projectUsage, roundAt, runOutcome, runSummary, sumUsage, usageByRound, usageOfCall, usageOfResponse, type PriceTable, type RunUsage } from "./usage";

const PRICES = pricesFromEnv({});

test("a Veqi answer is priced call by call with the model that served each call", () => {
  const table: PriceTable = { "anthropic:claude-x": { inputPerMillionUsd: 3, outputPerMillionUsd: 15 }, "openai:gpt-x": { inputPerMillionUsd: 2, outputPerMillionUsd: 8, cacheReadPerMillionUsd: 0.5 } };
  const usage = usageOfResponse(
    [
      { provider: "anthropic", model: "claude-x", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { provider: "anthropic", model: "claude-x", inputTokens: 500, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, webSearches: 1 },
      { provider: "openai", model: "gpt-x", inputTokens: 1000, outputTokens: 100, cacheReadTokens: 400, cacheWriteTokens: 0 },
    ],
    table,
  );
  // 1,500 × $3 + 300 × $15, a search at $0.01, then OpenAI's 600 uncached × $2 + 400 cached × $0.5 + 100 × $8.
  assert.deepEqual(usage, { calls: 3, inputTokens: 2100, outputTokens: 400, cacheReadTokens: 400, cacheWriteTokens: 0, costUsd: 0.0212, unpricedCalls: 0 });
  assert.deepEqual(usageOfResponse([{ provider: "anthropic", model: "claude-unknown", inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }], table).unpricedCalls, 1);
  assert.deepEqual(usageOfResponse([], table).calls, 0);
});

// ----- pricing -----------------------------------------------------------------------

test("a call is priced from the built-in Claude prices, the cache at Anthropic's ratios", () => {
  const usage = usageOfCall({ provider: "anthropic", model: "claude-sonnet-5", inputTokens: 1_000_000, outputTokens: 100_000, cachedInputTokens: 1_000_000, cacheWriteInputTokens: 1_000_000 }, PRICES);
  // $2 input + $1 output + $0.20 cache read + $2.50 cache write.
  assert.equal(usage.costUsd, 5.7);
  assert.deepEqual(
    { input: usage.inputTokens, output: usage.outputTokens, read: usage.cacheReadTokens, write: usage.cacheWriteTokens, unpriced: usage.unpricedCalls },
    { input: 1_000_000, output: 100_000, read: 1_000_000, write: 1_000_000, unpriced: 0 },
  );
  // A dated snapshot takes its model's price.
  assert.equal(usageOfCall({ provider: "anthropic", model: "claude-opus-5-5-20261001", inputTokens: 1_000_000, outputTokens: 0 }, PRICES).costUsd, 4);
});

test("a call's web searches are billed on top of its tokens", () => {
  const usage = usageOfCall({ provider: "anthropic", model: "claude-sonnet-5", inputTokens: 1_000_000, outputTokens: 0, webSearches: 3 }, PRICES);
  // $2 input + 3 searches at $0.01.
  assert.equal(usage.costUsd, 2.03);
});

test("OpenAI's input includes its cached tokens: they are counted once, at the cached price", () => {
  const prices: PriceTable = { "openai:gpt-test": { inputPerMillionUsd: 2, outputPerMillionUsd: 8, cacheReadPerMillionUsd: 0.5 } };
  const usage = usageOfCall({ provider: "openai", model: "gpt-test", inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 400_000 }, prices);
  assert.equal(usage.inputTokens, 600_000);
  assert.equal(usage.cacheReadTokens, 400_000);
  assert.equal(usage.costUsd, 1.4);
});

test("OpenAI's models are priced at its list prices, a dated snapshot at its model's", () => {
  // $0.12 input + $0.008 cached input + $0.10 output.
  assert.equal(usageOfCall({ provider: "openai", model: "gpt-6-sol", inputTokens: 100_000, outputTokens: 10_000, cachedInputTokens: 40_000 }, PRICES).costUsd, 0.228);
  assert.equal(usageOfCall({ provider: "openai", model: "gpt-5-2025-08-07", inputTokens: 1_000_000, outputTokens: 0 }, PRICES).costUsd, 1.25);
  // A snapshot listed with its own price keeps it.
  assert.equal(usageOfCall({ provider: "openai", model: "gpt-4o-2024-05-13", inputTokens: 1_000_000, outputTokens: 0 }, PRICES).costUsd, 5);
  // An alias takes its model's price.
  assert.deepEqual(lookupPrice(PRICES, "openai", "gpt-daybreak-red-latest"), lookupPrice(PRICES, "openai", "gpt-5.6-cyber"));
});

test("above 272K input tokens, cached ones included, the whole call is billed at the long-context rates", () => {
  const call = (inputTokens: number, cachedInputTokens: number) => usageOfCall({ provider: "openai", model: "gpt-6-sol", inputTokens, outputTokens: 10_000, cachedInputTokens }, PRICES).costUsd;
  // 272K exactly is still short: $0.504 input + $0.004 cached + $0.10 output.
  assert.equal(call(272_000, 20_000), 0.608);
  // One token more reprices everything: $0.8 input + $0.04 cached + $0.15 output.
  assert.equal(call(300_000, 100_000), 0.99);
  // A model without long-context rates keeps its price.
  assert.equal(usageOfCall({ provider: "openai", model: "gpt-5.4-mini", inputTokens: 1_000_000, outputTokens: 0 }, PRICES).costUsd, 0.75);
});

test("a model takes only its own price or its dated snapshot's model's, never another prefix's", () => {
  const prices: PriceTable = { "openai:o3": { inputPerMillionUsd: 2, outputPerMillionUsd: 8 } };
  assert.equal(lookupPrice(prices, "openai", "o3-2025-04-16")?.inputPerMillionUsd, 2);
  assert.equal(lookupPrice(prices, "openai", "o3-pro"), undefined);
  assert.equal(lookupPrice(prices, "openai", "o3-pro-2025-06-10"), undefined);
  assert.equal(lookupPrice(PRICES, "openai", "o3-pro-2025-06-10")?.inputPerMillionUsd, 20);
  // A model not listed yet is unpriced, not priced as the family it starts like.
  assert.equal(usageOfCall({ provider: "openai", model: "gpt-5.7", inputTokens: 10, outputTokens: 5 }, PRICES).unpricedCalls, 1);
});

test("every OpenAI list price is a plausible one", () => {
  assert.match(OPENAI_PRICES_CHECKED_ON, /^\d{4}-\d{2}-\d{2}$/);
  for (const [model, price] of Object.entries(OPENAI_PRICES)) {
    assert.match(model, MODEL_ID_PATTERN, model);
    for (const value of [price.input, price.output, price.cachedInput, price.cacheWrite]) {
      if (value !== undefined) assert.ok(Number.isFinite(value) && value > 0, model);
    }
    assert.ok(price.output >= price.input, `${model}: output below input`);
    if (price.cachedInput !== undefined) assert.ok(price.cachedInput < price.input, `${model}: cached input not below input`);
    if (price.cacheWrite !== undefined) assert.ok(price.cacheWrite >= price.input, `${model}: cache write below input`);
    if (price.longContext) {
      const long = price.longContext;
      for (const field of ["input", "cachedInput", "cacheWrite", "output"] as const) {
        assert.equal(long[field] === undefined, price[field] === undefined, `${model}: long-context ${field} without a short one, or the reverse`);
        if (long[field] !== undefined) assert.ok((long[field] as number) >= (price[field] as number), `${model}: long-context ${field} below the short one`);
      }
    }
  }
  for (const [alias, model] of Object.entries(OPENAI_ALIASES)) {
    assert.match(alias, MODEL_ID_PATTERN, alias);
    assert.ok(OPENAI_PRICES[model], `${alias} is an alias of ${model}, which has no price`);
  }
});

test("a model with no price counts its tokens and leaves the cost incomplete, never guessed", () => {
  const unpriced = usageOfCall({ provider: "openai", model: "gpt-unknown", inputTokens: 10, outputTokens: 5 }, PRICES);
  assert.equal(unpriced.costUsd, undefined);
  assert.equal(unpriced.unpricedCalls, 1);
  const priced = usageOfCall({ provider: "anthropic", model: "claude-haiku-4-5", inputTokens: 1_000_000, outputTokens: 0 }, PRICES);
  const total = sumUsage([unpriced, priced]);
  assert.equal(total.costUsd, 1);
  assert.equal(total.unpricedCalls, 1);
  assert.equal(total.calls, 2);
});

test("configured prices override the built-in ones, Kairen's over the council's", () => {
  const prices = pricesFromEnv({
    COUNCIL_MODEL_PRICING_JSON: JSON.stringify({ "openai:*": { inputPerMillionUsd: 1, outputPerMillionUsd: 2 }, "anthropic:claude-sonnet-5": { inputPerMillionUsd: 9, outputPerMillionUsd: 9 } }),
    KAIREN_MODEL_PRICING_JSON: JSON.stringify({ "anthropic:claude-sonnet-5": { inputPerMillionUsd: 3, outputPerMillionUsd: 15 }, broken: "x" }),
  });
  assert.equal(lookupPrice(prices, "anthropic", "claude-sonnet-5")?.inputPerMillionUsd, 3);
  assert.equal(lookupPrice(prices, "openai", "gpt-anything")?.outputPerMillionUsd, 2);
  assert.equal(lookupPrice(prices, "anthropic", "claude-opus-5-5")?.inputPerMillionUsd, 4);
  assert.deepEqual(pricesFromEnv({ KAIREN_MODEL_PRICING_JSON: "not json" }), PRICES);
});

// ----- developer usage comments -----------------------------------------------------------

test("a usage comment gives Claude Code's own cost, else its tokens priced by model", () => {
  const comment = (body: string) => ({ id: 7, body, url: "https://github.com/acme/snapnotes/issues/1#c7", createdAt: "2026-09-01T10:00:00.000Z" });
  const reported = parseUsageComment(comment(`Claude Code run: $1.23\n<!-- Kairen-Usage: {"costUsd":1.234567,"model":"claude-opus-5-5","inputTokens":1200,"outputTokens":800,"cacheReadTokens":50000,"cacheWriteTokens":9000} -->`), PRICES);
  assert.deepEqual(reported, {
    commentId: 7,
    url: "https://github.com/acme/snapnotes/issues/1#c7",
    at: "2026-09-01T10:00:00.000Z",
    model: "claude-opus-5-5",
    inputTokens: 1200,
    outputTokens: 800,
    cacheReadTokens: 50000,
    cacheWriteTokens: 9000,
    costUsd: 1.234567,
  });
  assert.equal(parseUsageComment(comment(`Kairen-Usage: {"model":"claude-sonnet-5","inputTokens":1000000,"outputTokens":0}`), PRICES)?.costUsd, 2);
  assert.equal(parseUsageComment(comment(`Kairen-Usage: {"inputTokens":10}`), PRICES)?.costUsd, undefined);
  assert.equal(parseUsageComment(comment(`Kairen-Usage: {"model":"$(rm -rf)","inputTokens":-5}`), PRICES)?.model, undefined);
  assert.equal(parseUsageComment(comment("No usage here"), PRICES), undefined);
  assert.equal(parseUsageComment(comment("Kairen-Usage: {oops}"), PRICES), undefined);
});

test("a usage comment gives turns, duration and denials when the line carries them, and ignores absent or invalid ones", () => {
  const comment = (usage: string) => ({ id: 9, body: `Kairen-Usage: ${usage}`, url: "u", createdAt: "2026-09-01T10:00:00.000Z" });
  const base = '"costUsd":0.5,"model":"claude-opus-5-5","inputTokens":1,"outputTokens":2,"cacheReadTokens":3,"cacheWriteTokens":4';
  const legacy = parseUsageComment(comment(`{${base}}`), PRICES);
  assert.deepEqual(legacy, { commentId: 9, url: "u", at: "2026-09-01T10:00:00.000Z", model: "claude-opus-5-5", inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, costUsd: 0.5 });
  const full = parseUsageComment(comment(`{${base},"turns":12,"durationMs":93000,"permissionDenials":0}`), PRICES);
  assert.deepEqual(full, { ...legacy, turns: 12, durationMs: 93000, permissionDenials: 0 });
  const partial = parseUsageComment(comment(`{${base},"durationMs":500}`), PRICES);
  assert.deepEqual(partial, { ...legacy, durationMs: 500 });
  const invalid = parseUsageComment(comment(`{${base},"turns":"12","durationMs":-5,"permissionDenials":null}`), PRICES);
  assert.deepEqual(invalid, legacy);
});

test("a developer run's report says which credential paid, when it is one the runner names", () => {
  const comment = (usage: string) => ({ id: 8, body: `Kairen-Usage: ${usage}`, url: "u", createdAt: "2026-09-01T10:00:00.000Z" });
  assert.equal(parseUsageComment(comment(`{"costUsd":0.5,"billing":"plan"}`), PRICES)?.billing, "plan");
  assert.equal(parseUsageComment(comment(`{"costUsd":0.5,"billing":"api"}`), PRICES)?.billing, "api");
  assert.equal(parseUsageComment(comment(`{"costUsd":0.5,"billing":"free"}`), PRICES)?.billing, undefined);
  assert.equal(parseUsageComment(comment(`{"costUsd":0.5}`), PRICES)?.billing, undefined);
});

test("a delivery report's quoted summary is kept with its usage; other comments have none", () => {
  const comment = (body: string) => ({ id: 7, body, url: "u", createdAt: "2026-09-01T10:00:00.000Z" });
  const usage = `<!-- Kairen-Usage: {"costUsd":0.5} -->`;
  assert.equal(
    parseUsageComment(comment(`**Kairen developer run** — Pushed b.\n\n> Fixed the export.\n>\n> Ran npm test.\n\nPull request: u\n${usage}`), PRICES)?.summary,
    "Fixed the export.\n\nRan npm test.",
  );
  assert.equal(parseUsageComment(comment(`**Kairen developer run** — Pushed b.\n\nPull request: u\n${usage}`), PRICES)?.summary, undefined);
  assert.equal(parseUsageComment(comment(`Someone's run\n\n> Not a report\n${usage}`), PRICES)?.summary, undefined);
  assert.equal(runSummary(`**Kairen developer run** — x\n\n> ${"a".repeat(4000)}`)?.length, 3000);
});

test("a developer run's report says whether it succeeded or failed; other comments say neither", () => {
  const comment = (body: string) => ({ id: 7, body, url: "u", createdAt: "2026-09-01T10:00:00.000Z" });
  const usage = `<!-- Kairen-Usage: {"costUsd":0.5} -->`;
  assert.equal(parseUsageComment(comment(`**Kairen developer run** — Pushed b.\n\nPull request: u\n${usage}`), PRICES)?.status, "succeeded");
  assert.equal(parseUsageComment(comment(`**Kairen developer run** failed — Claude broke.\n\nRun: u\n${usage}`), PRICES)?.status, "failed");
  assert.equal(parseUsageComment(comment(`Someone's run\n${usage}`), PRICES)?.status, undefined);
  assert.equal(runOutcome("succeeded"), "succeeded");
  assert.equal(runOutcome("failed"), "failed");
  assert.equal(runOutcome("running"), undefined);
  assert.equal(runOutcome("dispatched"), undefined);
  assert.equal(runOutcome(null), undefined);
});

test("usage records carry a run's end and outcome when known, a developer report only its outcome, and old records add up unchanged", () => {
  const tokens = (costUsd: number) => ({ calls: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: 0 });
  const report = (status?: "succeeded" | "failed") => ({ commentId: 1, url: "u", at: "2026-09-01T12:00:00.000Z", inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 2, ...(status ? { status } : {}) });
  const mission = makeMission(1, { developerUsage: { reports: [report("failed"), report()] } });
  const runs: RunUsage[] = [
    { missionId: mission.id, role: "qa", agentId: "claude", startedAt: "2026-09-01T10:00:00.000Z", finishedAt: "2026-09-01T10:01:30.000Z", status: "succeeded", usage: tokens(0.5) },
    { missionId: mission.id, role: "product_owner", agentId: "claude", startedAt: "2026-09-01T10:05:00.000Z", finishedAt: "2026-09-01T10:05:10.000Z", status: "failed", usage: tokens(0.25) },
    // Stored before the end and the outcome were read.
    { missionId: mission.id, role: "product_owner", agentId: "claude", startedAt: "2026-09-01T09:00:00.000Z", usage: tokens(1) },
  ];
  const records = usageRecords({ projectId: "p", missions: [mission], runs, developerAgentId: "github-coding-agent" });
  assert.deepEqual(
    records.map((record) => [record.role, record.finishedAt, record.status]),
    [
      ["qa", "2026-09-01T10:01:30.000Z", "succeeded"],
      ["product_owner", "2026-09-01T10:05:10.000Z", "failed"],
      ["product_owner", undefined, undefined],
      ["developer", undefined, "failed"],
      ["developer", undefined, undefined],
    ],
  );
  // A record without them has no such keys at all: it is the record it was before.
  assert.ok(!("finishedAt" in records[2]) && !("status" in records[2]));
  assert.ok(records.filter((record) => record.role === "developer").every((record) => !("finishedAt" in record)));
  assert.equal(sumUsage(records.map((record) => record.usage)).costUsd, 5.75);
  const legacy = usageRecords({ projectId: "p", missions: [mission], runs: runs.map(({ finishedAt: _finishedAt, status: _status, ...run }) => run), developerAgentId: "github-coding-agent" });
  assert.deepEqual(
    legacy.map((record) => record.usage),
    records.map((record) => record.usage),
  );
});

test("estimateCostBySize averages the real cost of the missions of each size and defaults the rest", () => {
  const sized = (id: string, size?: "small" | "medium" | "large") => makeMission(1, { id, ...(size ? { spec: { summary: "", acceptanceCriteria: [], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [], size } } : {}) });
  const run = (missionId: string, costUsd: number) => ({ missionId, role: "qa" as const, usage: { calls: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: 0 } });
  const missions = [sized("a", "small"), sized("b", "small"), sized("c", "small"), sized("d"), sized("e", "medium")];
  const runs = [run("a", 1), run("a", 1), run("b", 4), run("d", 100), run("x", 50)];
  const estimates = estimateCostBySize(missions, runs);
  // "c" has no cost and "d" no size: only a ($2) and b ($4) count.
  assert.deepEqual(estimates.small, { costUsd: 3, defaultEstimate: false });
  assert.deepEqual(estimates.medium, { costUsd: DEFAULT_COST_BY_SIZE.medium, defaultEstimate: true });
  assert.deepEqual(estimates.large, { costUsd: DEFAULT_COST_BY_SIZE.large, defaultEstimate: true });
  assert.deepEqual(estimateCostBySize([], []).small, { costUsd: DEFAULT_COST_BY_SIZE.small, defaultEstimate: true });
});

test("backlogRoi is value over cost, and absent without a value or a positive cost", () => {
  assert.equal(backlogRoi(300, 4), 75);
  assert.equal(backlogRoi(0, 4), 0);
  assert.equal(backlogRoi(undefined, 4), undefined);
  assert.equal(backlogRoi(300, 0), undefined);
});

test("a mission's cost adds its runs and its developer's reports; the project's adds every mission and the runs of none", () => {
  const run = (role: "qa" | "coordinator" | "product_owner", costUsd: number, missionId?: string) => ({ missionId, role, usage: { calls: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: 0 } });
  const report = { commentId: 1, url: "u", at: "2026-09-01T10:00:00.000Z", inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 2 };
  const one = makeMission(1, { developerUsage: { reports: [report] } });
  const two = makeMission(2);
  const runs = [run("qa", 0.5, one.id), run("product_owner", 0.25, one.id), run("qa", 1, two.id), run("coordinator", 0.1)];

  const usage = missionUsage(one, runs.filter((entry) => entry.missionId === one.id));
  assert.equal(usage.total.costUsd, 2.75);
  assert.deepEqual(
    usage.byRole.map((entry) => [entry.role, entry.usage.costUsd]),
    [["developer", 2], ["qa", 0.5], ["product_owner", 0.25]],
  );

  const project = projectUsage([one, two], runs);
  assert.equal(project.total.costUsd, 3.85);
  assert.equal(project.byMission[one.id].costUsd, 2.75);
  assert.equal(project.byMission[two.id].costUsd, 1);
  assert.equal(project.project.costUsd, 0.1);
  assert.deepEqual(project.byRole.map((entry) => entry.role), ["developer", "qa", "product_owner", "coordinator"]);
});

test("a mission's rounds are its returns to development from validation, not its resumes or its first start", () => {
  const history = [
    { from: null, to: "inbox" as const, at: "2026-09-01T09:00:00.000Z", reason: "Requested" },
    { from: "ready" as const, to: "in_progress" as const, at: "2026-09-01T09:10:00.000Z", reason: "Development started" },
    { from: "in_progress" as const, to: "testing" as const, at: "2026-09-01T10:00:00.000Z", reason: "PR #4 opened" },
    { from: "testing" as const, to: "in_progress" as const, at: "2026-09-01T10:05:00.000Z", reason: "QA failed on PR #4" },
    { from: "in_progress" as const, to: "blocked" as const, at: "2026-09-01T10:30:00.000Z", reason: "Waiting" },
    { from: "blocked" as const, to: "in_progress" as const, at: "2026-09-01T10:40:00.000Z", reason: "Resumed" },
    { from: "in_progress" as const, to: "testing" as const, at: "2026-09-01T11:00:00.000Z", reason: "PR #4 updated" },
    { from: "testing" as const, to: "review" as const, at: "2026-09-01T11:05:00.000Z", reason: "QA passed" },
    { from: "review" as const, to: "in_progress" as const, at: "2026-09-01T11:10:00.000Z", reason: "Changes requested on PR #4" },
  ];
  const rounds = developmentRounds(history);
  assert.deepEqual(
    rounds.map((entry) => [entry.round, entry.reason]),
    [[1, "QA failed on PR #4"], [2, "Changes requested on PR #4"]],
  );
  assert.equal(roundAt(rounds, "2026-09-01T10:04:59.000Z"), 0);
  assert.equal(roundAt(rounds, "2026-09-01T10:05:00.000Z"), 1);
  assert.equal(roundAt(rounds, "2026-09-01T10:50:00.000Z"), 1);
  assert.equal(roundAt(rounds, "2026-09-01T12:00:00.000Z"), 2);
});

test("a round's kind comes from the event that opened it; conflicts keep their boundaries and amounts", () => {
  const entry = (from: "testing" | "review" | "ready_to_merge", minute: number, event?: string) => ({ from, to: "in_progress" as const, at: `2026-09-01T10:${String(minute).padStart(2, "0")}:00.000Z`, reason: `Back ${minute}`, ...(event ? { event } : {}) });
  const history = [
    entry("testing", 1, "qa_failed"),
    entry("review", 2, "changes_requested"),
    entry("ready_to_merge", 3, "merge_conflict"),
    entry("testing", 4, "restart_development"),
    entry("testing", 5, "ci_failed"),
    entry("testing", 6),
  ];
  assert.deepEqual(developmentRounds(history).map((round) => [round.round, round.kind]), [[1, "qa"], [2, "review"], [3, "conflict"], [4, "restart"], [5, "unknown"], [6, "unknown"]]);

  const usage = (costUsd: number) => ({ calls: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: 0 });
  const runs = [0, 1, 2, 3].map((minute) => ({ role: "developer" as const, startedAt: `2026-09-01T10:${String(minute).padStart(2, "0")}:30.000Z`, usage: usage(1 + minute) }));
  const withEvents = missionRoundUsage(makeMission(1, { history: history.slice(0, 3) }), runs);
  const withoutEvents = missionRoundUsage(makeMission(1, { history: history.slice(0, 3).map(({ event: _event, ...rest }) => rest) }), runs);
  assert.deepEqual(withEvents.rounds.map((round) => [round.round, round.at]), withoutEvents.rounds.map((round) => [round.round, round.at]));
  assert.deepEqual(withEvents.columns, withoutEvents.columns);
  assert.deepEqual(withEvents.columns.map((column) => column.usage.costUsd), [1, 2, 3, 4]);
});

test("costs by round put each role's spending in its round, in the team's order, and fold the late rounds when asked", () => {
  const usage = (costUsd: number) => ({ calls: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: 0 });
  const entries = [
    { role: "qa" as const, round: 0, usage: usage(0.5) },
    { role: "developer" as const, round: 0, usage: usage(2) },
    { role: "product_owner" as const, round: 0, usage: usage(0.25) },
    { role: "developer" as const, round: 1, usage: usage(1) },
    { role: "developer" as const, round: 3, usage: usage(1) },
    { role: "qa" as const, round: 4, usage: usage(0.5) },
  ];

  const all = usageByRound(entries);
  assert.deepEqual(
    all.columns.map((column) => [column.round, column.andLater, column.usage.costUsd]),
    [[0, false, 2.75], [1, false, 1], [2, false, undefined], [3, false, 1], [4, false, 0.5]],
  );
  assert.deepEqual(all.byRole.map((row) => row.role), ["product_owner", "developer", "qa"]);
  assert.deepEqual(all.byRole.find((row) => row.role === "developer")!.cells.map((cell) => cell.costUsd), [2, 1, undefined, 1, undefined]);
  assert.equal(all.total.costUsd, 5.25);
  assert.equal(all.rework.costUsd, 2.5);

  const folded = usageByRound(entries, { foldFrom: 2 });
  assert.deepEqual(
    folded.columns.map((column) => [column.round, column.andLater, column.usage.costUsd]),
    [[0, false, 2.75], [1, false, 1], [2, true, 1.5]],
  );
  assert.equal(folded.total.costUsd, 5.25);
  // Nothing past the fold: no "+" column.
  assert.equal(usageByRound(entries.slice(0, 4), { foldFrom: 2 }).columns.at(-1)?.andLater, false);
  assert.deepEqual(usageByRound([]).columns.map((column) => column.round), [0]);
});

test("a mission's cost by round places its runs by when they started and its developer's reports by when they came", () => {
  const usage = (costUsd: number) => ({ calls: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: 0 });
  const report = (at: string, costUsd: number) => ({ commentId: Date.parse(at), url: "u", at, inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd });
  const mission = makeMission(1, {
    history: [
      { from: null, to: "inbox", at: "2026-09-01T09:00:00.000Z", reason: "Requested" },
      { from: "testing", to: "in_progress", at: "2026-09-01T11:00:00.000Z", reason: "QA failed on PR #4", event: "qa_failed" },
    ],
    developerUsage: { reports: [report("2026-09-01T10:00:00.000Z", 4), report("2026-09-01T12:00:00.000Z", 3)] },
  });
  const runs = [
    { role: "product_owner" as const, startedAt: "2026-09-01T09:01:00.000Z", usage: usage(0.2) },
    { role: "qa" as const, startedAt: "2026-09-01T10:50:00.000Z", usage: usage(0.4) },
    { role: "qa" as const, startedAt: "2026-09-01T12:10:00.000Z", usage: usage(0.4) },
    { role: "coordinator" as const, startedAt: "2026-09-01T12:20:00.000Z", usage: undefined },
  ];
  const byRound = missionRoundUsage(mission, runs);
  assert.deepEqual(byRound.rounds.map((entry) => entry.reason), ["QA failed on PR #4"]);
  assert.deepEqual(byRound.columns.map((column) => column.usage.costUsd), [4.6, 3.4]);
  assert.deepEqual(
    byRound.byRole.map((row) => [row.role, row.cells.map((cell) => cell.costUsd)]),
    [["product_owner", [0.2, undefined]], ["developer", [4, 3]], ["qa", [0.4, 0.4]]],
  );
  assert.equal(byRound.total.costUsd, missionUsage(mission, runs).total.costUsd);
});

// ----- end to end ----------------------------------------------------------------------

/** The simulation, reporting a Sonnet call of 10k tokens in and 2k out on every step. */
function meteredSimulation(): AgentProvider {
  const simulation = createSimulationProvider({ delayMs: 0 });
  const metered: AgentProvider = {};
  for (const [name, method] of Object.entries(simulation) as Array<[keyof AgentProvider, (...args: unknown[]) => Promise<unknown>]>) {
    (metered as Record<string, unknown>)[name] = (context: Parameters<NonNullable<AgentProvider["refine"]>>[0], input: unknown) => {
      context.onUsage?.({ provider: "anthropic", model: "claude-sonnet-5", inputTokens: 10_000, outputTokens: 2_000 });
      return method(context, input);
    };
  }
  return metered;
}

async function missionNumber(harness: Harness, project: Project, text: string): Promise<number> {
  return harness.request(project, text);
}

test("every agent run records what its model calls spent, and the mission and the project add it up", async () => {
  const harness = createHarness({ providers: { simulation: meteredSimulation() } });
  const project = await harness.createProject();
  const first = await missionNumber(harness, project, "Add keyboard shortcuts to the notes list");
  await missionNumber(harness, project, "Show a word count on each note");

  const runs = await harness.store.listRuns(project.id);
  const metered = runs.filter((run) => run.usage);
  assert.ok(metered.length >= 6, "refinement, development, QA and review runs of both missions");
  for (const run of metered) assert.deepEqual({ calls: run.usage!.calls, cost: run.usage!.costUsd }, { calls: 1, cost: 0.04 });

  const view = await harness.service.missionView(OWNER, project.slug, first);
  const perMission = metered.filter((run) => run.missionId === view.mission.id).length;
  assert.equal(view.usage.total.calls, perMission);
  assert.equal(view.usage.total.costUsd, Math.round(perMission * 0.04 * 1e6) / 1e6);

  const workspace = await harness.service.workspace(OWNER, project.slug);
  assert.equal(workspace.usage.total.calls, metered.length);
  assert.equal(workspace.usage.byMission[view.mission.id].calls, perMission);
  const dashboard = await harness.service.dashboard(OWNER);
  assert.equal(dashboard.projects[0].usage.total.calls, metered.length);
});

test("a QA failure opens a round: the mission's view splits its cost into the first build and the correction", async () => {
  let nowMs = Date.parse("2026-09-01T12:00:00.000Z");
  const clock = () => new Date((nowMs += 1000));
  const simulation = meteredSimulation();
  let failures = 1;
  const provider: AgentProvider = {
    ...simulation,
    async validate(context, input) {
      const output = await simulation.validate!(context, input);
      if (failures === 0) return output;
      failures -= 1;
      return { ...output, verdict: "fail", findings: ["The shortcut list is missing"] };
    },
  };
  const harness = createHarness({ providers: { simulation: provider }, now: clock });
  const project = await harness.createProject();
  const number = await missionNumber(harness, project, "Add keyboard shortcuts to the notes list");
  await harness.settle(project);

  const view = await harness.service.missionView(OWNER, project.slug, number);
  assert.equal(view.mission.corrections, 1);
  const byRound = view.usageByRound;
  assert.equal(byRound.rounds.length, 1);
  assert.match(byRound.rounds[0].reason, /QA failed/);
  assert.equal(byRound.columns.length, 2);
  assert.equal(byRound.total.calls, view.usage.total.calls);
  const cells = (role: string) => byRound.byRole.find((row) => row.role === role)?.cells.map((cell) => cell.calls);
  assert.deepEqual(cells("developer"), [1, 1]);
  assert.deepEqual(cells("qa"), [1, 1]);
  assert.equal(cells("product_owner")?.[1], 0);
});

test("the developer's runs on GitHub count from the usage comments its workflow posts, once each, bots only", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Add keyboard shortcuts to the notes list");
  let mission = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(mission.status, "in_progress");
  const issue = mission.issue!.number;

  github.addComment(issue, `<!-- Kairen-Usage: {"costUsd":0.8,"model":"claude-opus-5-5","inputTokens":100,"outputTokens":50} -->`, { author: "github-actions[bot]", bot: true });
  github.addComment(issue, `Kairen-Usage: {"costUsd":1000}`, { author: "someone", bot: false });
  const pr = github.openPullRequest({ title: "Shortcuts", body: `Kairen-Mission: ${mission.id}`, branch: "claude/issue-1", files: ["src/a.ts"] });
  github.addComment(pr, `Kairen-Usage: {"costUsd":0.2,"model":"claude-opus-5-5","inputTokens":10,"outputTokens":5}`, { author: "github-actions[bot]", bot: true });
  await harness.settle(project);
  await harness.settle(project);

  mission = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.deepEqual(mission.developerUsage?.reports.map((report) => report.costUsd), [0.8, 0.2]);
  const view = await harness.service.missionView(OWNER, project.slug, number);
  assert.equal(view.usage.byRole.find((entry) => entry.role === "developer")?.usage.costUsd, 1);
  assert.equal((await harness.service.workspace(OWNER, project.slug)).usage.byRole.find((entry) => entry.role === "developer")?.usage.calls, 2);
});

test("a pull request attached after the issue was last read still counts the usage comments it already had", async () => {
  let nowMs = Date.parse("2026-09-01T12:00:00.000Z");
  const clock = () => new Date(nowMs);
  const github = new FakeGitHub();
  github.now = clock;
  const harness = createHarness({ github, now: clock });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Add keyboard shortcuts to the notes list");
  let mission = (await harness.store.getMissionByNumber(project.id, number))!;

  nowMs += 60_000;
  github.addComment(mission.issue!.number, `Kairen-Usage: {"costUsd":0.8}`, { author: "github-actions[bot]", bot: true });
  const pr = github.openPullRequest({ title: "Shortcuts", body: `Kairen-Mission: ${mission.id}`, branch: "claude/issue-1", files: ["src/a.ts"] });
  github.addComment(pr, `Kairen-Usage: {"costUsd":0.2}`, { author: "github-actions[bot]", bot: true });
  // The issue is read a minute after both comments, and the pull request is attached only after that.
  nowMs += 60_000;
  await harness.settle(project);

  mission = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(mission.pullRequest?.number, pr);
  assert.deepEqual(mission.developerUsage?.reports.map((report) => report.costUsd), [0.8, 0.2]);
});
