import assert from "node:assert/strict";
import test from "node:test";
import { anthropicSpend, elevenLabsPlan, openAISpend, readSources } from "./providers";
import { forecast, spendReport, spendWindowStart } from "./report";
import { appBudgetsFromEnv, appKey, canViewSpend, DEFAULT_SPEND_SOURCES, spendSourcesFromEnv } from "./sources";

const NOW = new Date("2026-11-15T12:00:00Z");
const SINCE = spendWindowStart(NOW);

function routes(table: Record<string, unknown>, seen: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    seen.push(url);
    const match = Object.keys(table).find((prefix) => url.startsWith(prefix));
    if (!match) return new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 });
    const body = table[match];
    return body instanceof Response ? body : new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
}

test("an application is its workspace's or project's name, without an environment suffix", () => {
  assert.equal(appKey("Kairen"), "kairen");
  assert.equal(appKey("kairen-prod"), "kairen");
  assert.equal(appKey("Veqi (production)"), "veqi");
  assert.equal(appKey("  "), "unnamed");
});

test("sources, budgets and viewers come from the environment, with safe defaults", () => {
  assert.deepEqual(spendSourcesFromEnv({}), [...DEFAULT_SPEND_SOURCES]);
  assert.deepEqual(spendSourcesFromEnv({ KAIREN_SPEND_SOURCES: '[{"label":"Anthropic · client A","provider":"anthropic","keyEnv":"ANTHROPIC_ADMIN_KEY_A"},{"label":"x","provider":"gemini","keyEnv":"X"},{"label":"y","provider":"openai","keyEnv":"bad name"}]' }), [
    { label: "Anthropic · client A", provider: "anthropic", keyEnv: "ANTHROPIC_ADMIN_KEY_A" },
  ]);
  assert.deepEqual(spendSourcesFromEnv({ KAIREN_SPEND_SOURCES: "{" }), [...DEFAULT_SPEND_SOURCES]);
  assert.deepEqual(appBudgetsFromEnv({ KAIREN_APP_MONTHLY_BUDGETS: '{"Kairen": 40, "veqi": "30", "total": 100, "bad": -1}' }), { kairen: 40, veqi: 30, total: 100 });
  assert.equal(canViewSpend("a@b.c", {}), true);
  assert.equal(canViewSpend("A@b.c", { KAIREN_SPEND_VIEWERS: "a@b.c, d@e.f" }), true);
  assert.equal(canViewSpend("x@b.c", { KAIREN_SPEND_VIEWERS: "a@b.c" }), false);
  assert.equal(canViewSpend(undefined, { KAIREN_SPEND_VIEWERS: "a@b.c" }), false);
});

test("Anthropic's cost report is read by workspace, in cents, across pages", async () => {
  const seen: string[] = [];
  let page = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push(url);
    assert.equal((init?.headers as Record<string, string>)["x-api-key"], "admin-key");
    if (url.includes("/workspaces")) return Response.json({ data: [{ id: "wrkspc_1", name: "Kairen" }, { id: "wrkspc_2", name: "veqi-prod" }] });
    page += 1;
    return page === 1
      ? Response.json({ data: [{ starting_at: "2026-11-01T00:00:00Z", results: [{ amount: "250.5", workspace_id: "wrkspc_1" }, { amount: "100", workspace_id: null }] }], has_more: true, next_page: "p2" })
      : Response.json({ data: [{ starting_at: "2026-11-02T00:00:00Z", results: [{ amount: "40", workspace_id: "wrkspc_2" }, { amount: "0", workspace_id: "wrkspc_1" }] }], has_more: false, next_page: null });
  }) as typeof fetch;
  const lines = await anthropicSpend("admin-key", SINCE, NOW, fetchImpl);
  assert.deepEqual(lines, [
    { day: "2026-11-01", app: "kairen", usd: 2.505 },
    { day: "2026-11-01", app: "default", usd: 1 },
    { day: "2026-11-02", app: "veqi", usd: 0.4 },
  ]);
  assert.match(seen[1], /group_by%5B%5D=workspace_id/);
  assert.match(seen[2], /page=p2/);
});

test("OpenAI's costs are read by project, in dollars", async () => {
  const fetchImpl = routes({
    "https://api.openai.com/v1/organization/projects": { data: [{ id: "proj_1", name: "Veqi" }] },
    "https://api.openai.com/v1/organization/costs": { data: [{ start_time: Date.parse("2026-11-03T00:00:00Z") / 1000, results: [{ amount: { value: 1.25, currency: "usd" }, project_id: "proj_1" }, { amount: { value: 0.5 }, project_id: null }] }], has_more: false },
  });
  assert.deepEqual(await openAISpend("k", SINCE, NOW, fetchImpl), [
    { day: "2026-11-03", app: "veqi", usd: 1.25 },
    { day: "2026-11-03", app: "default", usd: 0.5 },
  ]);
});

test("ElevenLabs reports its plan's characters", async () => {
  const fetchImpl = routes({ "https://api.elevenlabs.io/v1/user/subscription": { character_count: 1200, character_limit: 30000, next_character_count_reset_unix: 1767225600, tier: "creator" } });
  assert.deepEqual(await elevenLabsPlan("k", fetchImpl), { used: 1200, limit: 30000, unit: "characters", resetsAt: "2026-01-01T00:00:00.000Z", tier: "creator" });
});

test("a source without its key is not called, and one that fails reports why", async () => {
  const seen: string[] = [];
  const reports = await readSources(DEFAULT_SPEND_SOURCES, { ANTHROPIC_ADMIN_KEY: "k" }, SINCE, NOW, routes({}, seen));
  assert.deepEqual(reports.map((report) => report.status), ["error", "not_connected", "not_connected", "not_connected"]);
  assert.match((reports[0] as { error: string }).error, /^404: not found/);
  assert.equal(seen.length, 1);
});

test("the report adds up the month by application, against budgets, with a forecast and the journal's detail", () => {
  const sources = [
    { source: DEFAULT_SPEND_SOURCES[0], status: "ok" as const, lines: [{ day: "2026-10-30", app: "kairen", usd: 5 }, { day: "2026-11-02", app: "kairen", usd: 3 }, { day: "2026-11-05", app: "storefront", usd: 10 }] },
    { source: DEFAULT_SPEND_SOURCES[2], status: "ok" as const, lines: [{ day: "2026-11-05", app: "veqi", usd: 2 }, { day: "2026-11-06", app: "kairen", usd: 1 }] },
    { source: DEFAULT_SPEND_SOURCES[1], status: "not_connected" as const },
  ];
  const usage = (costUsd: number) => ({ calls: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: 0 });
  const report = spendReport({
    now: NOW,
    sources,
    budgets: { kairen: 8, backoffice: 5, total: 50 },
    journal: [
      { createdAt: "2026-11-02T00:00:00Z", purpose: "coordination", model: "claude-haiku-5-5", outcome: "succeeded", usage: usage(0.2) },
      { createdAt: "2026-11-02T00:00:00Z", purpose: "qa_verdict", model: "claude-haiku-5-5", outcome: "failed", usage: usage(0.1) },
      { createdAt: "2026-11-02T00:00:00Z", purpose: "qa_verdict", model: "claude-sonnet-5-5", outcome: "succeeded", escalatedFrom: "claude.haiku-5-5", usage: usage(0.4) },
      { createdAt: "2026-10-20T00:00:00Z", purpose: "coordination", model: "claude-sonnet-5", outcome: "succeeded", usage: usage(9) },
    ],
    developerRuns: [{ at: "2026-11-03T00:00:00Z", billing: "plan", costUsd: 2.5 }, { at: "2026-11-04T00:00:00Z", billing: "plan", costUsd: 1.5 }, { at: "2026-11-04T00:00:00Z", billing: "api", costUsd: 0.7 }, { at: "2026-10-04T00:00:00Z", billing: "api", costUsd: 9 }],
  });
  assert.equal(report.monthStart, "2026-11-01T00:00:00.000Z");
  assert.equal(report.monthUsd, 16, "October's line is left out of the month");
  assert.equal(report.totalBudgetUsd, 50);
  assert.deepEqual(report.apps.map((app) => [app.app, app.usd, app.budgetUsd ?? null]), [["storefront", 10, null], ["kairen", 4, 8], ["veqi", 2, null], ["backoffice", 0, 5]]);
  assert.deepEqual(report.apps.find((app) => app.app === "kairen")?.byProvider, { anthropic: 3, openai: 1 });
  assert.equal(report.forecastUsd, forecast(16, NOW));
  assert.deepEqual(report.accounts.map((account) => [account.label, account.status, account.usd]), [["Anthropic · business", "ok", 13], ["OpenAI", "ok", 3], ["Anthropic · personal", "not_connected", 0]]);
  assert.equal(report.daily.length, 30);
  assert.deepEqual(report.daily.find((entry) => entry.day === "2026-10-30"), { day: "2026-10-30", usd: 5, byProvider: { anthropic: 5 } });
  assert.deepEqual(report.daily.find((entry) => entry.day === "2026-11-05"), { day: "2026-11-05", usd: 12, byProvider: { anthropic: 10, openai: 2 } });
  assert.deepEqual(
    { usd: report.journal.usd, calls: report.journal.calls, failedUsd: report.journal.failedUsd, escalations: report.journal.escalations, escalatedUsd: report.journal.escalatedUsd },
    { usd: 0.7, calls: 3, failedUsd: 0.1, escalations: 1, escalatedUsd: 0.4 },
  );
  assert.deepEqual(report.journal.byPurpose, [{ purpose: "qa_verdict", usd: 0.5, calls: 2 }, { purpose: "coordination", usd: 0.2, calls: 1 }]);
  assert.deepEqual(report.developer, [{ billing: "plan", runs: 2, usd: 4 }, { billing: "api", runs: 1, usd: 0.7 }]);
});

test("the forecast carries the month's pace to its last day", () => {
  // 14.5 days into a 30-day month.
  assert.equal(forecast(29, NOW), 60);
});
