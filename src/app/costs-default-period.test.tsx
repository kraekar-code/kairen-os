/* eslint-disable @typescript-eslint/no-require-imports -- the page is loaded after its data loaders are stubbed */
import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { DEFAULT_USAGE_PERIOD, PERIOD_INFO, type AIUsageRecord } from "@/lib/control-plane/ai-usage";

const NOW = Date.parse("2026-10-01T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function record(daysAgo: number, costUsd: number): AIUsageRecord {
  const usage = { calls: 1, inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: 0 };
  return { projectId: "p1", role: "developer", agentId: "claude", modelLabel: "Claude Sonnet 5", at: new Date(NOW - daysAgo * DAY).toISOString(), usage } as AIUsageRecord;
}

// 3 days old: in the week and the month. 20 days old: only in the month.
const usage = [record(3, 2), record(20, 40)];

const loaded = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = loaded._load;
loaded._load = function stubData(request: string, ...rest: unknown[]) {
  if (request === "../data") return { currentUser: async () => ({ id: "owner" }), loadDashboard: async () => ({ projects: [], usage }), requestNow: () => NOW };
  return load.call(this, request, ...rest);
};
const { default: CostsPage } = require("./(app)/costs/page") as { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement> };

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as unknown as AppRouterInstance;

async function renderCosts(search: Record<string, string>): Promise<string> {
  const page = await CostsPage({ searchParams: Promise.resolve(search) });
  return renderToStaticMarkup(<AppRouterContext.Provider value={router}>{page}</AppRouterContext.Provider>);
}

const activeOptions = (html: string) => [...html.matchAll(/<a [^>]*aria-current="true"[^>]*>([^<]*)</g)].map((match) => match[1]);

test("the Costs page without a period parameter shows the week's figures with the week option active", async () => {
  assert.equal(DEFAULT_USAGE_PERIOD, "7d");
  const html = await renderCosts({});
  assert.deepEqual(activeOptions(html), ["7d"]);
  assert.ok(html.includes(`Cost · ${PERIOD_INFO["7d"].short}`), "the cost card is labelled with the week");
  assert.match(html, /\$2\.00/, "only the 3-day-old call is counted");
  assert.doesNotMatch(html, /\$42\.00/);
});

test("an explicit period in the URL overrides the week on the Costs page", async () => {
  const html = await renderCosts({ period: "30d" });
  assert.deepEqual(activeOptions(html), ["30d"]);
  assert.ok(html.includes(`Cost · ${PERIOD_INFO["30d"].short}`));
  assert.match(html, /\$42\.00/, "both calls are counted");
});
