import assert from "node:assert/strict";
import test from "node:test";
import { fakeFetch } from "@/lib/testing/fake-fetch";
import { createCustomersClient, CustomersApiError, customersConnectionsFromEnv, normalizeBaseUrl, parseCustomersResponse, type CustomersResponse } from "./client";
import { CustomersDesk } from "./desk";
import { buildCustomersOverview, summarizeCustomers, type ProjectCustomers } from "./overview";

const TOKEN = "kc_0123456789abcdef0123456789";
const BASE = "https://storefront.example";

function answer(overrides: Record<string, unknown> = {}, customers: unknown[] = [customer()]): Record<string, unknown> {
  return { contract: 1, app: "storefront", generatedAt: "2026-10-18T21:00:00.000Z", commercial: true, currency: "usd", usageLabel: "Vidéos créées", creditUnit: "vidéos", customers, ...overrides };
}

function customer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "ws-1",
    email: "Ana@Studio.com",
    name: "Ana Lima",
    account: "Studio Lima",
    signedUpAt: "2026-10-01T10:00:00.000Z",
    lastSignInAt: "2026-10-18T08:00:00.000Z",
    lastActiveAt: "2026-10-17T09:00:00.000Z",
    members: 3,
    plan: "Pro",
    status: "active",
    periodEnd: "2026-11-01T00:00:00.000Z",
    cancelAtPeriodEnd: false,
    paymentFailed: false,
    totalPaidCents: 14900,
    credits: { left: 16, used: 4, included: 15 },
    usage: { total: 12, lastAt: "2026-10-17T09:00:00.000Z" },
    alerts: [
      { severity: "info", message: "Inactif depuis 20 j" },
      { severity: "critical", message: "Paiement échoué" },
    ],
    ...overrides,
  };
}

// ----- client -------------------------------------------------------------------------

test("the client calls the customers route with the bearer token and reads contract 1", async () => {
  const fake = fakeFetch(() => ({ status: 200, body: answer() }));
  const response = await createCustomersClient({ baseUrl: `${BASE}/`, token: TOKEN, fetchImpl: fake.fetch }).customers();
  assert.equal(fake.calls[0].url, `${BASE}/api/kairen/customers`);
  assert.equal(fake.calls[0].method, "GET");
  assert.equal(fake.calls[0].headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(response.app, "storefront");
  assert.equal(response.customers[0].email, "ana@studio.com", "emails are lowercased");
  assert.deepEqual(
    response.customers[0].alerts.map((a) => a.severity),
    ["critical", "info"],
    "alerts come most severe first",
  );
});

test("unknown fields are dropped, malformed optional ones are null, and a customer without an id is skipped", () => {
  const response = parseCustomersResponse(
    answer({ extra: { nested: true } }, [
      customer({ secret: "x", members: -3, credits: { left: "lots", used: 1 }, lastSignInAt: "yesterday", status: "vip" }),
      customer({ id: "" }),
      "not an object",
    ]),
  );
  assert.equal(response.customers.length, 1);
  const [c] = response.customers;
  assert.ok(!("secret" in c));
  assert.ok(!("extra" in response));
  assert.equal(c.members, null);
  assert.deepEqual(c.credits, { left: null, used: 1, included: null });
  assert.equal(c.lastSignInAt, null);
  assert.equal(c.status, "free", "an unknown status reads as free");
});

test("an AI cost is read when given, null when missing or malformed, and its period only when it is a whole number of days", () => {
  const response = parseCustomersResponse(
    answer({}, [
      customer({ aiCost: { usd: 1.25, tokens: 480000, days: 30 } }),
      customer({ id: "ws-2" }),
      customer({ id: "ws-3", aiCost: { usd: "1.25", tokens: 5 } }),
      customer({ id: "ws-4", aiCost: { usd: -1 } }),
      customer({ id: "ws-5", aiCost: { usd: 0.5, tokens: -2, days: 1.5 } }),
    ]),
  );
  assert.deepEqual(
    response.customers.map((c) => c.aiCost),
    [{ usd: 1.25, tokens: 480000, days: 30 }, null, null, null, { usd: 0.5, tokens: null, days: null }],
  );
});

test("the AI cost adds up per application and across applications, with the period they share", () => {
  const storefront = parseCustomersResponse(answer({}, [customer({ aiCost: { usd: 1.255, tokens: 10, days: 30 } }), customer({ id: "ws-2", aiCost: { usd: 2, tokens: 5, days: 30 } }), customer({ id: "ws-3" })]));
  assert.equal(summarizeCustomers(storefront).aiCostUsd, 3.26);
  assert.equal(summarizeCustomers(storefront).aiCostDays, 30);
  const backoffice = parseCustomersResponse(answer({ app: "backoffice" }, [customer({ aiCost: { usd: 1, days: 7 } })]));
  const silent = parseCustomersResponse(answer({ app: "snapnotes" }));
  assert.equal(summarizeCustomers(silent).aiCostUsd, null, "an application that reports no AI cost has none, not zero");
  const overview = buildCustomersOverview([
    { project: { slug: "storefront", name: "Storefront" }, state: "ok", baseUrl: BASE, response: storefront },
    { project: { slug: "backoffice", name: "Backoffice" }, state: "ok", baseUrl: BASE, response: backoffice },
    { project: { slug: "snapnotes", name: "Snapnotes" }, state: "ok", baseUrl: BASE, response: silent },
  ]);
  assert.equal(overview.totals.aiCostUsd, 4.26);
  assert.equal(overview.totals.aiCostDays, null, "periods that differ have no common one");
  assert.equal(buildCustomersOverview([{ project: { slug: "snapnotes", name: "Snapnotes" }, state: "ok", baseUrl: BASE, response: silent }]).totals.aiCostUsd, null);
});

test("a non-commercial application carries no currency", () => {
  const response = parseCustomersResponse(answer({ commercial: false, currency: "usd" }));
  assert.equal(response.commercial, false);
  assert.equal(response.currency, null);
});

test("an answer that is not contract 1 is refused with what is wrong", () => {
  assert.throws(() => parseCustomersResponse(answer({ contract: 2 })), /contract 2; Kairen reads contract 1/);
  assert.throws(() => parseCustomersResponse(answer({ app: "" })), /lacks its app name/);
  assert.throws(() => parseCustomersResponse({ contract: 1, app: "storefront" }), /lacks its customers list/);
  assert.throws(() => parseCustomersResponse([]), /not a JSON object/);
});

test("a 401 says the token does not match, a 404 that the route is missing, and neither quotes the token", async () => {
  for (const [status, pattern] of [
    [401, /answered 401: the token is missing or does not match/],
    [404, /answered 404: the application has no customers route/],
    [500, /answered 500: the application failed/],
  ] as const) {
    const fake = fakeFetch(() => ({ status, body: { error: `bad ${TOKEN}` } }));
    const error = await createCustomersClient({ baseUrl: BASE, token: TOKEN, fetchImpl: fake.fetch })
      .customers()
      .catch((e: unknown) => e);
    assert.ok(error instanceof CustomersApiError);
    assert.equal(error.status, status);
    assert.match(error.message, pattern);
    assert.ok(!error.message.includes(TOKEN));
  }
});

test("a body that is not JSON and a network failure are errors that never quote the token", async () => {
  const notJson = fakeFetch(() => ({ status: 200, body: "<html>" }));
  await assert.rejects(createCustomersClient({ baseUrl: BASE, token: TOKEN, fetchImpl: notJson.fetch }).customers(), /without a JSON body/);
  const down = fakeFetch(() => new Error(`connect ECONNREFUSED with ${TOKEN}`));
  const error = (await createCustomersClient({ baseUrl: BASE, token: TOKEN, fetchImpl: down.fetch })
    .customers()
    .catch((e: unknown) => e)) as Error;
  assert.match(error.message, /did not answer: connect ECONNREFUSED/);
  assert.ok(!error.message.includes(TOKEN));
});

test("the call carries a timeout signal, and a timeout says the application did not answer in time", async () => {
  let signal: AbortSignal | undefined;
  const timingOut = (async (_input: string | URL | Request, init?: RequestInit) => {
    signal = init?.signal ?? undefined;
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  }) as typeof fetch;
  await assert.rejects(createCustomersClient({ baseUrl: BASE, token: TOKEN, fetchImpl: timingOut, timeoutMs: 8_000 }).customers(), /did not answer within 8 s/);
  assert.ok(signal instanceof AbortSignal);
});

test("normalizeBaseUrl keeps https origins and paths, and refuses http, queries and credentials", () => {
  assert.equal(normalizeBaseUrl(" https://storefront.example/ "), "https://storefront.example");
  assert.equal(normalizeBaseUrl("https://apps.example/storefront//"), "https://apps.example/storefront");
  assert.equal(normalizeBaseUrl("http://localhost:3000"), "http://localhost:3000");
  assert.equal(normalizeBaseUrl("http://storefront.example"), undefined);
  assert.equal(normalizeBaseUrl("https://storefront.example?x=1"), undefined);
  assert.equal(normalizeBaseUrl("https://user:pw@storefront.example"), undefined);
  assert.equal(normalizeBaseUrl("storefront.example"), undefined);
});

test("KAIREN_CUSTOMERS_TOKENS gives sorted names, and a malformed value a problem that quotes no token", () => {
  assert.deepEqual(customersConnectionsFromEnv({}), {});
  const ok = customersConnectionsFromEnv({ KAIREN_CUSTOMERS_TOKENS: JSON.stringify({ storefront: TOKEN, backoffice: TOKEN }) });
  assert.deepEqual(ok.connections?.names, ["backoffice", "storefront"]);
  assert.ok(ok.connections?.client("storefront", BASE));
  assert.equal(ok.connections?.client("other", BASE), undefined);
  assert.match(customersConnectionsFromEnv({ KAIREN_CUSTOMERS_TOKENS: "{" }).problem ?? "", /not JSON/);
  assert.match(customersConnectionsFromEnv({ KAIREN_CUSTOMERS_TOKENS: "[]" }).problem ?? "", /must be a JSON object/);
  assert.match(customersConnectionsFromEnv({ KAIREN_CUSTOMERS_TOKENS: JSON.stringify({ "bad name": TOKEN }) }).problem ?? "", /connection name/);
  const short = customersConnectionsFromEnv({ KAIREN_CUSTOMERS_TOKENS: JSON.stringify({ storefront: "short" }) }).problem ?? "";
  assert.match(short, /at least 16 characters/);
  assert.ok(!short.includes("short\""));
});

// ----- desk -----------------------------------------------------------------------

const PROJECT = { id: "p1", slug: "storefront", name: "Storefront", settings: { mergePolicy: "manual", maxParallelDevelopment: 1, maxCorrectionRounds: 2 } } as never as Parameters<CustomersDesk["load"]>[0];

function withSettings(settings: Record<string, unknown>): Parameters<CustomersDesk["load"]>[0] {
  return { ...PROJECT, settings: { ...PROJECT.settings, ...settings } } as Parameters<CustomersDesk["load"]>[0];
}

test("the desk loads a connected project's customers, and says why for the others without throwing", async () => {
  const fake = fakeFetch((call) => (call.url.startsWith("https://down.example") ? { status: 500 } : { status: 200, body: answer() }));
  const { connections } = customersConnectionsFromEnv({ KAIREN_CUSTOMERS_TOKENS: JSON.stringify({ storefront: TOKEN }) }, fake.fetch);
  const desk = new CustomersDesk({ connections });
  assert.equal((await desk.load(PROJECT)).state, "not_connected");
  const ok = await desk.load(withSettings({ customersUrl: BASE, customersConnection: "storefront" }));
  assert.equal(ok.state, "ok");
  const failed = await desk.load(withSettings({ customersUrl: "https://down.example", customersConnection: "storefront" }));
  assert.equal(failed.state, "error");
  assert.match(failed.state === "error" ? failed.message : "", /answered 500/);
  const gone = await desk.load(withSettings({ customersUrl: BASE, customersConnection: "removed" }));
  assert.equal(gone.state, "error");
  assert.match(gone.state === "error" ? gone.message : "", /not a connection of KAIREN_CUSTOMERS_TOKENS/);
  assert.deepEqual(await desk.test(withSettings({ customersUrl: BASE, customersConnection: "storefront" })), { ok: true, app: "storefront", customers: 1, commercial: true });
  assert.deepEqual(await desk.test(PROJECT), { ok: false, message: "Enter the application's URL first." });
});

test("the desk validates what a project may hold", () => {
  const { connections } = customersConnectionsFromEnv({ KAIREN_CUSTOMERS_TOKENS: JSON.stringify({ storefront: TOKEN }) });
  const desk = new CustomersDesk({ connections });
  assert.equal(desk.checkConnection(" storefront "), "storefront");
  assert.equal(desk.checkConnection(""), undefined);
  assert.throws(() => desk.checkConnection("nope"), /not a connection of KAIREN_CUSTOMERS_TOKENS: choose one of storefront/);
  assert.equal(desk.checkBaseUrl("https://storefront.example/"), "https://storefront.example");
  assert.throws(() => desk.checkBaseUrl("http://storefront.example"), /must be an https URL/);
  assert.throws(() => new CustomersDesk({}).checkConnection("storefront"), /set KAIREN_CUSTOMERS_TOKENS/);
  assert.deepEqual(desk.settings(withSettings({ customersUrl: BASE, customersConnection: "old" })), { configured: true, names: ["storefront"], connection: "old", baseUrl: BASE, unknownConnection: true });
});

// ----- overview -------------------------------------------------------------------

function ok(slug: string, name: string, response: CustomersResponse): ProjectCustomers {
  return { project: { slug, name }, state: "ok", baseUrl: `https://${slug}.example`, response };
}

test("a summary counts statuses, activity in the last 30 days, alerts and paid invoices", () => {
  const response = parseCustomersResponse(
    answer({}, [
      customer(),
      customer({ id: "2", email: "b@x.io", status: "trial", alerts: [], totalPaidCents: null, lastSignInAt: "2026-08-01T00:00:00.000Z", lastActiveAt: null, signedUpAt: "2026-07-01T00:00:00.000Z" }),
      customer({ id: "3", email: "c@x.io", status: "complimentary", alerts: [], totalPaidCents: 2900 }),
      customer({ id: "4", email: "d@x.io", status: "past_due", alerts: [{ severity: "critical", message: "Paiement échoué" }] }),
    ]),
  );
  assert.deepEqual(summarizeCustomers(response), { customers: 4, active30d: 3, new30d: 3, paying: 1, trials: 1, complimentary: 1, pastDue: 1, canceled: 0, attention: 2, revenueCents: 14900 + 2900 + 14900, aiCostUsd: null, aiCostDays: null });
  assert.equal(summarizeCustomers(parseCustomersResponse(answer({ commercial: false }))).revenueCents, null, "an application that sells nothing has no revenue");
});

test("the overview keeps every project, lists every connected customer once per application, and names a person's other applications", () => {
  const storefront = parseCustomersResponse(answer());
  const backoffice = parseCustomersResponse(answer({ app: "backoffice", commercial: true, currency: "eur" }, [customer({ id: "ag-1", email: "ana@studio.com", totalPaidCents: 5000, alerts: [] }), customer({ id: "ag-2", email: null, alerts: [] })]));
  const overview = buildCustomersOverview([
    ok("storefront", "Storefront", storefront),
    ok("backoffice", "Backoffice", backoffice),
    { project: { slug: "snapnotes", name: "Snapnotes" }, state: "not_connected" },
    { project: { slug: "kairen", name: "Kairen" }, state: "error", message: "The application answered 500: the application failed" },
  ]);
  assert.deepEqual(
    overview.apps.map((card) => [card.project.slug, card.state]),
    [
      ["storefront", "ok"],
      ["backoffice", "ok"],
      ["snapnotes", "not_connected"],
      ["kairen", "error"],
    ],
  );
  assert.equal(overview.rows.length, 3);
  assert.deepEqual(overview.rows.find((row) => row.key === "storefront:ws-1")?.otherApps, ["Backoffice"]);
  assert.deepEqual(overview.rows.find((row) => row.key === "backoffice:ag-1")?.otherApps, ["Storefront"]);
  assert.deepEqual(overview.rows.find((row) => row.key === "backoffice:ag-2")?.otherApps, []);
  assert.deepEqual(overview.totals, {
    connected: 2,
    customers: 3,
    people: 2,
    attention: 1,
    revenue: [
      { currency: "eur", cents: 5000 + 14900 },
      { currency: "usd", cents: 14900 },
    ],
    aiCostUsd: null,
    aiCostDays: null,
  });
  assert.equal(overview.apps[3].message, "The application answered 500: the application failed");
});
