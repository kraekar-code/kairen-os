import assert from "node:assert/strict";
import test from "node:test";
import { ModelCallError, ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import { createBudgetGuard, modelBudgetsFromEnv, monthStart, projectBudget } from "./model-budget";

const registry = new ModelRegistry([
  { id: "claude", label: "Claude", provider: "anthropic", model: "claude-haiku-5-5", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } },
]);

function counting(calls: { count: number }): ModelAdapter {
  return {
    provider: "anthropic",
    async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
      calls.count += 1;
      return { output: "ok" as T, rawText: "ok", provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: {} };
    },
  };
}

test("budgets are read from the environment, ignoring what is not a positive amount", () => {
  assert.deepEqual(modelBudgetsFromEnv({}), { projects: {} });
  assert.deepEqual(modelBudgetsFromEnv({ KAIREN_MONTHLY_BUDGET_USD: "40", KAIREN_PROJECT_MONTHLY_BUDGETS: '{"kairen": 25, "*": "5", "storefront": 0, "x": "abc"}' }), { monthlyUsd: 40, projects: { kairen: 25, "*": 5 } });
  const warnings: string[] = [];
  assert.deepEqual(modelBudgetsFromEnv({ KAIREN_PROJECT_MONTHLY_BUDGETS: "[1]" }, { log: (_level, event) => warnings.push(event) }), { projects: {} });
  assert.deepEqual(warnings, ["model_budget_config_invalid"]);
});

test("a project's ceiling is found by id, then slug, then the default", () => {
  const budgets = { projects: { "p-1": 10, kairen: 20, "*": 5 } };
  assert.equal(projectBudget(budgets, "p-1", "kairen"), 10);
  assert.equal(projectBudget(budgets, "p-2", "kairen"), 20);
  assert.equal(projectBudget(budgets, "p-3", "storefront"), 5);
  assert.equal(projectBudget({ projects: {} }, "p-3", "storefront"), undefined);
});

test("the month starts on its first day at midnight UTC", () => {
  assert.equal(monthStart(new Date("2026-11-17T23:59:00Z")), "2026-11-01T00:00:00.000Z");
});

test("without any ceiling there is no guard, so nothing is read on each call", () => {
  assert.equal(createBudgetGuard({ budgets: { projects: {} }, spend: async () => 0 }), undefined);
});

test("a call over the global or the project ceiling is refused before the provider is called", async () => {
  const calls = { count: 0 };
  const spent: Record<string, number> = { all: 12, "p-1": 9, "p-2": 1 };
  const gateway = new ModelGateway(registry, [counting(calls)]);
  const warnings: string[] = [];
  gateway.beforeCall = createBudgetGuard({
    budgets: { monthlyUsd: 50, projects: { kairen: 8 } },
    spend: async (since, projectId) => {
      assert.equal(since, "2026-11-01T00:00:00.000Z");
      return spent[projectId ?? "all"] ?? 0;
    },
    projectSlug: async (projectId) => (projectId === "p-1" ? "kairen" : "other"),
    now: () => new Date("2026-11-20T10:00:00Z"),
    logger: { log: (_level, event) => warnings.push(event) },
  });
  const request = (projectId?: string) => gateway.invoke("claude", { system: "s", user: "u", trace: { projectId } });

  await assert.rejects(request("p-1"), (error: unknown) => error instanceof ModelCallError && error.code === "budget_exceeded" && /project kairen/.test(error.message));
  assert.equal(calls.count, 0);
  // Another project with no ceiling of its own, and a call outside any project, only count against the global one.
  await request("p-2");
  await request();
  assert.equal(calls.count, 2);
  assert.deepEqual(warnings, []);

  spent.all = 50;
  const fresh = new ModelGateway(registry, [counting(calls)]);
  fresh.beforeCall = createBudgetGuard({ budgets: { monthlyUsd: 50, projects: {} }, spend: async () => spent.all, now: () => new Date("2026-11-20T10:00:00Z") });
  await assert.rejects(fresh.invoke("claude", { system: "s", user: "u" }), (error: unknown) => error instanceof ModelCallError && error.code === "budget_exceeded" && /of Kairen/.test(error.message));
  assert.equal(calls.count, 2);
});

test("past 80% of a ceiling, one warning per month", async () => {
  const warnings: string[] = [];
  const guard = createBudgetGuard({ budgets: { monthlyUsd: 10, projects: {} }, spend: async () => 8.5, logger: { log: (_level, event) => warnings.push(event) } })!;
  await guard({ provider: "anthropic", purpose: "coordination" });
  await guard({ provider: "anthropic", purpose: "coordination" });
  assert.deepEqual(warnings, ["model_budget_warning"]);
});
