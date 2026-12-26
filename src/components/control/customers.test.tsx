import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseCustomersResponse } from "@/lib/control-plane/customers/client";
import { buildCustomersOverview, customerRows, summarizeCustomers, type ProjectCustomers } from "@/lib/control-plane/customers/overview";
import { CustomersOverviewView, daysFrom, formatAiCost, formatCredits, formatMoney, formatTokens, ProjectCustomersView } from "./customers";

const GENERATED = "2026-10-18T21:00:00.000Z";

function result(commercial: boolean, customers: Record<string, unknown>[]): Extract<ProjectCustomers, { state: "ok" }> {
  return {
    project: { slug: "storefront", name: "Storefront" },
    state: "ok",
    baseUrl: "https://storefront.example",
    response: parseCustomersResponse({ contract: 1, app: "storefront", generatedAt: GENERATED, commercial, currency: commercial ? "usd" : null, usageLabel: "Vidéos créées", creditUnit: "vidéos", customers }),
  };
}

const PAYING = { id: "ws-1", email: "ana@studio.com", name: "Ana Lima", status: "complimentary", plan: "Pro", credits: { left: 1_000_005, used: 0, included: 1_000_000 }, totalPaidCents: 2900, usage: { total: 3, lastAt: "2026-10-16T22:00:00.000Z" }, alerts: [{ severity: "warning", message: "Plus qu'un crédit" }] };

test("formatting: unlimited credits, money in the answer's currency, days against the answer's clock", () => {
  assert.equal(formatCredits(1_000_005), "Unlimited");
  assert.equal(formatCredits(16), "16");
  assert.equal(formatCredits(null), "—");
  assert.equal(formatMoney(2900, "usd"), "$29");
  assert.equal(formatMoney(1450, "eur"), "€14.50");
  assert.equal(formatMoney(null, "usd"), "—");
  assert.equal(daysFrom("2026-10-16T22:00:00.000Z", GENERATED), "2 d ago");
  assert.equal(daysFrom("2026-10-18T10:00:00.000Z", GENERATED), "today");
  assert.equal(daysFrom("2026-10-21T21:00:00.000Z", GENERATED), "in 3 d");
});

test("an AI cost formats in dollars, under a cent and with its tokens", () => {
  assert.equal(formatAiCost(3.75), "$3.75");
  assert.equal(formatAiCost(12), "$12");
  assert.equal(formatAiCost(0.004), "< $0.01");
  assert.equal(formatAiCost(0), "$0");
  assert.equal(formatAiCost(null), "—");
  assert.equal(formatTokens(1_250_000), "1.3M tokens");
  assert.equal(formatTokens(480), "480 tokens");
  assert.equal(formatTokens(null), null);
});

test("the AI cost shows as a figure and a column when the application reports it, and not otherwise", () => {
  const withAi = result(true, [{ ...PAYING, aiCost: { usd: 3.75, tokens: 1_250_000, days: 30 } }]);
  const html = renderToStaticMarkup(<ProjectCustomersView result={withAi} rows={customerRows(withAi)} summary={summarizeCustomers(withAi.response)} />);
  assert.ok(html.includes(">AI cost<"));
  assert.ok(html.includes("last 30 days"));
  assert.ok(html.includes(">AI cost (30 d)"));
  assert.ok(html.includes(">$3.75<"));
  assert.ok(html.includes(">1.3M tokens<"));
  const without = result(true, [PAYING]);
  const plain = renderToStaticMarkup(<ProjectCustomersView result={without} rows={customerRows(without)} summary={summarizeCustomers(without.response)} />);
  assert.ok(!plain.includes("AI cost"));
  const overview = buildCustomersOverview([withAi, { ...without, project: { slug: "backoffice", name: "Backoffice" } }]);
  const page = renderToStaticMarkup(<CustomersOverviewView overview={overview} generatedAt={GENERATED} />);
  assert.ok(page.includes("AI cost · last 30 days"), "the reporting application's card shows it");
  assert.equal(page.split("AI cost · ").length - 1, 1, "the other application's card does not");
});

test("a selling application's tab shows plans, credits as Unlimited, payments and the alert", () => {
  const r = result(true, [PAYING]);
  const html = renderToStaticMarkup(<ProjectCustomersView result={r} rows={customerRows(r)} summary={summarizeCustomers(r.response)} />);
  assert.ok(html.includes(">Credits left<"));
  assert.ok(html.includes(">Unlimited<"));
  assert.ok(html.includes(">Paid to date<"));
  assert.ok(html.includes("Plus qu&#x27;un crédit"));
  assert.ok(html.includes(">Vidéos créées<"), "the usage column takes the application's label");
});

test("an application that sells nothing hides plans, credits and payments, and keeps accounts and activity", () => {
  const r = result(false, [{ id: "u1", email: "bo@agency.io", name: "Bo", status: "free", usage: { total: 7, lastAt: GENERATED }, alerts: [] }]);
  const html = renderToStaticMarkup(<ProjectCustomersView result={r} rows={customerRows(r)} summary={summarizeCustomers(r.response)} />);
  assert.ok(!html.includes(">Credits left<"));
  assert.ok(!html.includes(">Paid to date<"));
  assert.ok(!html.includes(">Plan<"));
  assert.ok(html.includes("Not selling yet"));
  assert.ok(html.includes(">Bo<"));
});

test("a project without a connection says what to set up, with a link to its settings", () => {
  const html = renderToStaticMarkup(<ProjectCustomersView result={{ project: { slug: "snapnotes", name: "Snapnotes" }, state: "not_connected" }} rows={[]} />);
  assert.ok(html.includes("Snapnotes is not connected"));
  assert.ok(html.includes('href="/projects/snapnotes/settings#customers"'));
});

test("the overview shows every project's card, a failing one included, and the Application filter", () => {
  const storefront = result(true, [PAYING]);
  const backoffice: ProjectCustomers = { ...result(true, [{ ...PAYING, id: "ag-1" }]), project: { slug: "backoffice", name: "Backoffice" } };
  const overview = buildCustomersOverview([storefront, backoffice, { project: { slug: "snapnotes", name: "Snapnotes" }, state: "not_connected" }, { project: { slug: "kairen", name: "Kairen" }, state: "error", message: "The application answered 500" }]);
  const html = renderToStaticMarkup(<CustomersOverviewView overview={overview} generatedAt={GENERATED} />);
  for (const name of ["Storefront", "Backoffice", "Snapnotes", "Kairen"]) assert.ok(html.includes(`>${name}<`), name);
  assert.ok(html.includes("The application answered 500"));
  assert.ok(html.includes(">All applications<"));
  assert.ok(html.includes("Also on Backoffice"));
  assert.ok(html.includes(">2 of 4<"));
});
