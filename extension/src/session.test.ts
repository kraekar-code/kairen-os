import assert from "node:assert/strict";
import { test } from "node:test";
import type { Fetch } from "./kairen.js";
import { checkSession, loginUrl, openLoginTab, SessionCheckError, sessionUrl, type LoginTabs, type SessionStatus } from "./session.js";

const BASE = "https://kairen.example.com/";

function respond(status: number, body: string): { fetch: Fetch; calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return new Response(body, { status, headers: { "content-type": "application/json" } });
    },
  };
}

test("the session check is a cookie-authenticated GET on Kairen's /api/auth/session", async () => {
  const { fetch, calls } = respond(200, JSON.stringify({ user: { email: "owner@example.com" }, expires: "2026-11-20T00:00:00.000Z" }));
  assert.equal(await checkSession(BASE, fetch), "signed-in");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://kairen.example.com/api/auth/session");
  assert.equal(calls[0].init?.credentials, "include");
  assert.equal(calls[0].init?.cache, "no-store");
  assert.equal(calls[0].init?.method ?? "GET", "GET");
  assert.equal(sessionUrl(BASE), calls[0].url);
});

test("no session (null or {}) is signed out", async () => {
  assert.equal(await checkSession(BASE, respond(200, "null").fetch), "signed-out");
  assert.equal(await checkSession(BASE, respond(200, "{}").fetch), "signed-out");
});

test("a failed check throws instead of reading as signed out", async () => {
  const failing: Fetch[] = [
    async () => {
      throw new TypeError("Failed to fetch");
    },
    respond(500, "{}").fetch,
    respond(401, "null").fetch,
    respond(200, "<!doctype html><title>Login</title>").fetch,
    respond(200, "[]").fetch,
    respond(200, '"signed-in"').fetch,
    respond(200, JSON.stringify({ expires: "soon" })).fetch,
    respond(200, JSON.stringify({ user: null })).fetch,
  ];
  for (const fetch of failing) await assert.rejects(checkSession(BASE, fetch), SessionCheckError);
});

test("the login URL is Kairen's /login, back to its home", () => {
  assert.equal(loginUrl(BASE), "https://kairen.example.com/login?callbackUrl=%2F");
});

type Listener<T> = { listeners: Set<T>; addListener(callback: T): void; removeListener(callback: T): void };
function event<T>(): Listener<T> {
  const listeners = new Set<T>();
  return { listeners, addListener: (c) => listeners.add(c), removeListener: (c) => listeners.delete(c) };
}

function fakeTabs(id: number | null = 7) {
  const onUpdated = event<(tabId: number, changeInfo: { status?: string; url?: string }) => void>();
  const onRemoved = event<(tabId: number) => void>();
  const created: { url: string; active: boolean }[] = [];
  const removed: number[] = [];
  const tabs: LoginTabs = {
    create: async (properties) => {
      created.push(properties);
      return { id: id ?? undefined };
    },
    remove: async (tabId) => {
      removed.push(tabId);
    },
    onUpdated,
    onRemoved,
  };
  const update = (tabId: number, status: string) => {
    for (const l of [...onUpdated.listeners]) l(tabId, { status });
  };
  const close = (tabId: number) => {
    for (const l of [...onRemoved.listeners]) l(tabId);
  };
  return { tabs, created, removed, update, close, onUpdated, onRemoved };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("the login opens in a normal active tab and closes once the session appears", async () => {
  const fake = fakeTabs();
  const answers: (SessionStatus | Error)[] = ["signed-out", new SessionCheckError("offline"), "signed-in"];
  let checks = 0;
  const flow = openLoginTab(BASE, {
    tabs: fake.tabs,
    check: async () => {
      checks++;
      const answer = answers.shift()!;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  await tick();
  assert.deepEqual(fake.created, [{ url: "https://kairen.example.com/login?callbackUrl=%2F", active: true }]);

  fake.update(7, "loading");
  fake.update(99, "complete");
  await tick();
  assert.equal(checks, 0, "only the login tab's finished loads are checked");

  fake.update(7, "complete"); // Google's page: still signed out
  await tick();
  fake.update(7, "complete"); // a failed check keeps watching
  await tick();
  assert.deepEqual(fake.removed, []);

  fake.update(7, "complete"); // back on Kairen, cookie set
  assert.equal(await flow.done, "signed-in");
  assert.deepEqual(fake.removed, [7]);
  assert.equal(checks, 3);
  assert.equal(fake.onUpdated.listeners.size, 0);
  assert.equal(fake.onRemoved.listeners.size, 0);
});

test("closing the login tab ends the wait without a sign-in", async () => {
  const fake = fakeTabs();
  const flow = openLoginTab(BASE, { tabs: fake.tabs, check: async () => "signed-out" });
  await tick();
  fake.close(3);
  fake.close(7);
  assert.equal(await flow.done, "closed");
  assert.deepEqual(fake.removed, []);
  assert.equal(fake.onUpdated.listeners.size, 0);
});

test("polling finds the session even without a page load", async () => {
  const fake = fakeTabs();
  let signedIn = false;
  const flow = openLoginTab(BASE, { tabs: fake.tabs, check: async () => (signedIn ? "signed-in" : "signed-out"), pollMs: 5 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(fake.removed, []);
  signedIn = true;
  assert.equal(await flow.done, "signed-in");
  assert.deepEqual(fake.removed, [7]);
});

test("a cancelled wait stops watching and leaves the tab alone", async () => {
  const fake = fakeTabs();
  let checks = 0;
  const flow = openLoginTab(BASE, {
    tabs: fake.tabs,
    check: async () => {
      checks++;
      return "signed-in";
    },
  });
  await tick();
  flow.cancel();
  fake.update(7, "complete");
  await tick();
  assert.equal(checks, 0);
  assert.deepEqual(fake.removed, []);
  assert.equal(fake.onUpdated.listeners.size, 0);
});

test("a tab that cannot be opened rejects", async () => {
  const fake = fakeTabs(null);
  await assert.rejects(openLoginTab(BASE, { tabs: fake.tabs, check: async () => "signed-in" }).done);
});
