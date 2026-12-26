"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const session_js_1 = require("./session.js");
const BASE = "https://kairen.example.com/";
function respond(status, body) {
    const calls = [];
    return {
        calls,
        fetch: async (url, init) => {
            calls.push({ url, init });
            return new Response(body, { status, headers: { "content-type": "application/json" } });
        },
    };
}
(0, node_test_1.test)("the session check is a cookie-authenticated GET on Kairen's /api/auth/session", async () => {
    const { fetch, calls } = respond(200, JSON.stringify({ user: { email: "owner@example.com" }, expires: "2026-11-20T00:00:00.000Z" }));
    strict_1.default.equal(await (0, session_js_1.checkSession)(BASE, fetch), "signed-in");
    strict_1.default.equal(calls.length, 1);
    strict_1.default.equal(calls[0].url, "https://kairen.example.com/api/auth/session");
    strict_1.default.equal(calls[0].init?.credentials, "include");
    strict_1.default.equal(calls[0].init?.cache, "no-store");
    strict_1.default.equal(calls[0].init?.method ?? "GET", "GET");
    strict_1.default.equal((0, session_js_1.sessionUrl)(BASE), calls[0].url);
});
(0, node_test_1.test)("no session (null or {}) is signed out", async () => {
    strict_1.default.equal(await (0, session_js_1.checkSession)(BASE, respond(200, "null").fetch), "signed-out");
    strict_1.default.equal(await (0, session_js_1.checkSession)(BASE, respond(200, "{}").fetch), "signed-out");
});
(0, node_test_1.test)("a failed check throws instead of reading as signed out", async () => {
    const failing = [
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
    for (const fetch of failing)
        await strict_1.default.rejects((0, session_js_1.checkSession)(BASE, fetch), session_js_1.SessionCheckError);
});
(0, node_test_1.test)("the login URL is Kairen's /login, back to its home", () => {
    strict_1.default.equal((0, session_js_1.loginUrl)(BASE), "https://kairen.example.com/login?callbackUrl=%2F");
});
function event() {
    const listeners = new Set();
    return { listeners, addListener: (c) => listeners.add(c), removeListener: (c) => listeners.delete(c) };
}
function fakeTabs(id = 7) {
    const onUpdated = event();
    const onRemoved = event();
    const created = [];
    const removed = [];
    const tabs = {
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
    const update = (tabId, status) => {
        for (const l of [...onUpdated.listeners])
            l(tabId, { status });
    };
    const close = (tabId) => {
        for (const l of [...onRemoved.listeners])
            l(tabId);
    };
    return { tabs, created, removed, update, close, onUpdated, onRemoved };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
(0, node_test_1.test)("the login opens in a normal active tab and closes once the session appears", async () => {
    const fake = fakeTabs();
    const answers = ["signed-out", new session_js_1.SessionCheckError("offline"), "signed-in"];
    let checks = 0;
    const flow = (0, session_js_1.openLoginTab)(BASE, {
        tabs: fake.tabs,
        check: async () => {
            checks++;
            const answer = answers.shift();
            if (answer instanceof Error)
                throw answer;
            return answer;
        },
    });
    await tick();
    strict_1.default.deepEqual(fake.created, [{ url: "https://kairen.example.com/login?callbackUrl=%2F", active: true }]);
    fake.update(7, "loading");
    fake.update(99, "complete");
    await tick();
    strict_1.default.equal(checks, 0, "only the login tab's finished loads are checked");
    fake.update(7, "complete"); // Google's page: still signed out
    await tick();
    fake.update(7, "complete"); // a failed check keeps watching
    await tick();
    strict_1.default.deepEqual(fake.removed, []);
    fake.update(7, "complete"); // back on Kairen, cookie set
    strict_1.default.equal(await flow.done, "signed-in");
    strict_1.default.deepEqual(fake.removed, [7]);
    strict_1.default.equal(checks, 3);
    strict_1.default.equal(fake.onUpdated.listeners.size, 0);
    strict_1.default.equal(fake.onRemoved.listeners.size, 0);
});
(0, node_test_1.test)("closing the login tab ends the wait without a sign-in", async () => {
    const fake = fakeTabs();
    const flow = (0, session_js_1.openLoginTab)(BASE, { tabs: fake.tabs, check: async () => "signed-out" });
    await tick();
    fake.close(3);
    fake.close(7);
    strict_1.default.equal(await flow.done, "closed");
    strict_1.default.deepEqual(fake.removed, []);
    strict_1.default.equal(fake.onUpdated.listeners.size, 0);
});
(0, node_test_1.test)("polling finds the session even without a page load", async () => {
    const fake = fakeTabs();
    let signedIn = false;
    const flow = (0, session_js_1.openLoginTab)(BASE, { tabs: fake.tabs, check: async () => (signedIn ? "signed-in" : "signed-out"), pollMs: 5 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    strict_1.default.deepEqual(fake.removed, []);
    signedIn = true;
    strict_1.default.equal(await flow.done, "signed-in");
    strict_1.default.deepEqual(fake.removed, [7]);
});
(0, node_test_1.test)("a cancelled wait stops watching and leaves the tab alone", async () => {
    const fake = fakeTabs();
    let checks = 0;
    const flow = (0, session_js_1.openLoginTab)(BASE, {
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
    strict_1.default.equal(checks, 0);
    strict_1.default.deepEqual(fake.removed, []);
    strict_1.default.equal(fake.onUpdated.listeners.size, 0);
});
(0, node_test_1.test)("a tab that cannot be opened rejects", async () => {
    const fake = fakeTabs(null);
    await strict_1.default.rejects((0, session_js_1.openLoginTab)(BASE, { tabs: fake.tabs, check: async () => "signed-in" }).done);
});
