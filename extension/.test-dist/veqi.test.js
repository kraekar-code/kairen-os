"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const node_crypto_1 = require("node:crypto");
const veqi_js_1 = require("./veqi.js");
function memoryArea() {
    const data = {};
    return {
        data,
        async get(keys) {
            return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => key in data).map((key) => [key, data[key]]));
        },
        async set(items) {
            Object.assign(data, items);
        },
        async remove(keys) {
            for (const key of Array.isArray(keys) ? keys : [keys])
                delete data[key];
        },
    };
}
function fakeFetch(respond) {
    const sent = [];
    const fetch = async (url, init = {}) => {
        const call = { url, init };
        sent.push(call);
        return respond(call);
    };
    return { fetch, sent };
}
const TOKEN = { token: "veqi_abc", id: "t1", expiresAt: "2030-01-01T00:00:00.000Z" };
(0, node_test_1.test)("connecting asks Veqi for a device token with the Kairen session, and keeps it", async () => {
    const area = memoryArea();
    const { fetch, sent } = fakeFetch(() => Response.json(TOKEN, { status: 201 }));
    strict_1.default.deepEqual(await (0, veqi_js_1.connectVeqi)("https://kairen.example.com/", fetch, area), TOKEN);
    strict_1.default.equal(sent[0].url, "https://kairen.example.com/api/veqi/v1/auth/token");
    strict_1.default.equal(sent[0].init.credentials, "include");
    strict_1.default.equal(sent[0].init.method, "POST");
    strict_1.default.deepEqual(await (0, veqi_js_1.loadVeqiToken)(area, Date.parse("2026-10-21")), TOKEN);
    strict_1.default.equal(await (0, veqi_js_1.loadVeqiToken)(area, Date.parse("2031-01-01")), undefined, "an expired token is not used");
    await (0, veqi_js_1.forgetVeqiToken)(area);
    strict_1.default.equal(area.data[veqi_js_1.VEQI_TOKEN_KEY], undefined);
});
(0, node_test_1.test)("signed out of Kairen or with Veqi off, nothing is kept", async () => {
    const area = memoryArea();
    await strict_1.default.rejects((0, veqi_js_1.connectVeqi)("https://k.example.com", fakeFetch(() => Response.json({ error: "Sign in" }, { status: 401 })).fetch, area), (error) => error instanceof veqi_js_1.VeqiError && error.kind === "signed-out");
    await strict_1.default.rejects((0, veqi_js_1.connectVeqi)("https://k.example.com", fakeFetch(() => Response.json({}, { status: 404 })).fetch, area), (error) => error instanceof veqi_js_1.VeqiError && error.kind === "unavailable");
    strict_1.default.deepEqual(area.data, {});
});
(0, node_test_1.test)("the page is shared only when the user ticks it, with its mapped Kairen project", () => {
    strict_1.default.equal((0, veqi_js_1.veqiContext)({ share: false, url: "https://filmlab.example/a", title: "A" }), undefined);
    strict_1.default.equal((0, veqi_js_1.veqiContext)({ share: true, url: "chrome://settings" }), undefined);
    strict_1.default.deepEqual((0, veqi_js_1.veqiContext)({ share: true, url: "https://filmlab.example/a", title: " A ", selection: " picked ", project: "filmlab" }), {
        page: { url: "https://filmlab.example/a", title: "A", selection: "picked" },
        app: { connector: "kairen", workspace: "filmlab" },
    });
});
(0, node_test_1.test)("chat sends the message with the device token only, and streams Veqi's events, split frames included", async () => {
    const frames = [
        `event: conversation\ndata: ${JSON.stringify({ type: "conversation", id: "c1" })}\n\n`,
        `event: text\ndata: ${JSON.stringify({ type: "text", text: "Hel" })}\n\nevent: te`,
        `xt\ndata: ${JSON.stringify({ type: "text", text: "lo" })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ type: "done" })}`,
    ];
    const { fetch, sent } = fakeFetch(() => new Response(new ReadableStream({
        start(controller) {
            for (const frame of frames)
                controller.enqueue(new TextEncoder().encode(frame));
            controller.close();
        },
    })));
    const events = [];
    await (0, veqi_js_1.chatWithVeqi)({ baseUrl: "https://k.example.com", token: TOKEN, message: "Hi", conversation: "c0", context: { page: { url: "https://a.example" } }, fetch, onEvent: (event) => events.push(event) });
    strict_1.default.deepEqual(events.map((event) => event.type), ["conversation", "text", "text", "done"]);
    strict_1.default.equal(sent[0].init.credentials, "omit");
    strict_1.default.equal(sent[0].init.headers.authorization, "Bearer veqi_abc");
    strict_1.default.deepEqual(JSON.parse(String(sent[0].init.body)), { message: "Hi", surface: "extension", conversation: "c0", context: { page: { url: "https://a.example" } } });
});
(0, node_test_1.test)("a revoked token is reported as signed out", async () => {
    const { fetch } = fakeFetch(() => Response.json({ error: "Invalid" }, { status: 401 }));
    await strict_1.default.rejects((0, veqi_js_1.chatWithVeqi)({ baseUrl: "https://k.example.com", token: TOKEN, message: "Hi", fetch, onEvent: () => undefined }), (error) => error instanceof veqi_js_1.VeqiError && error.kind === "signed-out");
    strict_1.default.deepEqual((0, veqi_js_1.parseVeqiSse)("data: not json\n\n").events, []);
});
(0, node_test_1.test)("a PKCE pair is a 43-character verifier and its S256 challenge", async () => {
    const { verifier, challenge } = await (0, veqi_js_1.pkcePair)();
    strict_1.default.match(verifier, /^[A-Za-z0-9_-]{43}$/);
    strict_1.default.equal(challenge, (0, node_crypto_1.createHash)("sha256").update(verifier).digest("base64url"));
});
(0, node_test_1.test)("signing in with Google opens Veqi's start in the sign-in window and trades the returned code with the verifier only", async () => {
    const area = memoryArea();
    const launched = [];
    const { fetch, sent } = fakeFetch(() => Response.json(TOKEN, { status: 201 }));
    const redirectUrl = "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/veqi";
    const token = await (0, veqi_js_1.signInWithGoogle)({
        baseUrl: "https://kairen.example.com",
        fetch,
        area,
        redirectUrl,
        random: (bytes) => bytes.fill(7),
        launch: async (url) => {
            launched.push(url);
            return `${redirectUrl}?code=handoff-code`;
        },
    });
    strict_1.default.deepEqual(token, TOKEN);
    const start = new URL(launched[0]);
    strict_1.default.equal(start.origin + start.pathname, "https://kairen.example.com/api/veqi/v1/auth/google/start");
    strict_1.default.equal(start.searchParams.get("redirect_uri"), redirectUrl);
    const body = JSON.parse(String(sent[0].init.body));
    strict_1.default.equal(body.code, "handoff-code");
    strict_1.default.equal(start.searchParams.get("challenge"), (0, node_crypto_1.createHash)("sha256").update(body.verifier).digest("base64url"));
    strict_1.default.ok(!launched[0].includes(body.verifier), "the verifier never leaves through the browser");
    strict_1.default.equal(sent[0].init.credentials, "omit");
    strict_1.default.deepEqual(area.data[veqi_js_1.VEQI_TOKEN_KEY], TOKEN);
});
(0, node_test_1.test)("a refused or closed Google window keeps nothing and sends nothing", async () => {
    const area = memoryArea();
    const { fetch, sent } = fakeFetch(() => Response.json(TOKEN, { status: 201 }));
    const base = { baseUrl: "https://k.example.com", fetch, area, redirectUrl: "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/veqi" };
    await strict_1.default.rejects((0, veqi_js_1.signInWithGoogle)({ ...base, launch: async (url) => `${base.redirectUrl}?error=access_denied&from=${encodeURIComponent(url)}` }), /refusée/);
    await strict_1.default.rejects((0, veqi_js_1.signInWithGoogle)({ ...base, launch: async () => { throw new Error("closed"); } }), (error) => error instanceof veqi_js_1.VeqiError);
    strict_1.default.equal(sent.length, 0);
    strict_1.default.deepEqual(area.data, {});
});
