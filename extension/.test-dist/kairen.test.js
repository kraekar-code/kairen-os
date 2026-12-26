"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const kairen_js_1 = require("./kairen.js");
const SETTINGS = {
    baseUrl: "https://kairen.example.com",
    token: "s3cret",
    mappings: [
        { domain: "filmlab.example", project: "filmlab" },
        { domain: "staging.filmlab.example", project: "filmlab-staging" },
        { domain: "backoffice.com", project: "backoffice" },
    ],
};
const PICKED = {
    tabId: 7,
    url: "https://filmlab.example/pricing?plan=pro",
    selector: "#plans > li:nth-of-type(2)",
    screenshot: `data:image/jpeg;base64,${btoa("\xff\xd8jpeg")}`,
};
const BLOCKED = { id: "m-12", number: 12, title: "Fix pricing", status: "blocked", blocker: { decisionId: "d-3" } };
const TOKEN = { kind: "token", token: "s3cret" };
const SESSION = { kind: "session" };
/** A fetch answering from `routes` (keyed "METHOD path"), recording each request. */
function fakeFetch(routes) {
    const sent = [];
    const fn = async (url, init = {}) => {
        const method = init.method ?? "GET";
        const headers = (init.headers ?? {});
        const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
        sent.push({ url, method, headers, credentials: init.credentials, body });
        const path = url.replace(SETTINGS.baseUrl, "").split("?")[0];
        const route = routes[`${method} ${path}`];
        if (!route)
            return new Response(JSON.stringify({ error: "no route" }), { status: 404 });
        return new Response(JSON.stringify(route.body), { status: route.status, headers: { "content-type": "application/json" } });
    };
    return Object.assign(fn, { sent });
}
const UPLOADED = { status: 201, body: { url: "https://store.public.blob.vercel-storage.com/missions/screenshot-x.jpg", name: "screenshot.jpg" } };
(0, node_test_1.test)("the project is preselected from the tab's domain, the most specific mapping winning", () => {
    strict_1.default.equal((0, kairen_js_1.projectForHost)("filmlab.example", SETTINGS.mappings), "filmlab");
    strict_1.default.equal((0, kairen_js_1.projectForHost)("www.filmlab.example", SETTINGS.mappings), "filmlab");
    strict_1.default.equal((0, kairen_js_1.projectForHost)("app.staging.filmlab.example", SETTINGS.mappings), "filmlab-staging");
    strict_1.default.equal((0, kairen_js_1.projectForHost)("notfilmlab.example", SETTINGS.mappings), undefined);
    strict_1.default.equal((0, kairen_js_1.projectForHost)("example.com", SETTINGS.mappings), undefined);
    strict_1.default.deepEqual((0, kairen_js_1.projectsOf)([...SETTINGS.mappings, { domain: "film.lab", project: "filmlab" }]), ["filmlab", "filmlab-staging", "backoffice"]);
});
(0, node_test_1.test)("the remark carries the page URL and the element's selector", () => {
    const text = (0, kairen_js_1.commentText)("  The second plan's button is cut off  ", PICKED);
    strict_1.default.ok(text.startsWith("The second plan's button is cut off\n"));
    strict_1.default.ok(text.includes("https://filmlab.example/pricing?plan=pro"));
    strict_1.default.ok(text.includes("`#plans > li:nth-of-type(2)`"));
});
(0, node_test_1.test)("only a mission blocked on a decision takes an instruction", () => {
    strict_1.default.equal((0, kairen_js_1.acceptsInstruction)(BLOCKED), true);
    strict_1.default.equal((0, kairen_js_1.acceptsInstruction)({ ...BLOCKED, status: "development" }), false);
    strict_1.default.equal((0, kairen_js_1.acceptsInstruction)({ ...BLOCKED, blocker: {} }), false);
});
(0, node_test_1.test)("a screenshot data URL decodes to its bytes and type", () => {
    const { contentType, bytes } = (0, kairen_js_1.dataUrlBytes)(PICKED.screenshot);
    strict_1.default.equal(contentType, "image/jpeg");
    strict_1.default.deepEqual([...bytes.slice(0, 2)], [0xff, 0xd8]);
    strict_1.default.throws(() => (0, kairen_js_1.dataUrlBytes)("not a data url"), kairen_js_1.KairenError);
});
(0, node_test_1.test)("the Kairen session wins; the token is only the fallback without one", () => {
    strict_1.default.deepEqual((0, kairen_js_1.chooseAuth)(SETTINGS, "signed-in"), SESSION, "signed in: the session, even with a token configured");
    strict_1.default.deepEqual((0, kairen_js_1.chooseAuth)({ token: "" }, "signed-in"), SESSION);
    strict_1.default.deepEqual((0, kairen_js_1.chooseAuth)(SETTINGS, "signed-out"), TOKEN, "signed out: the token");
    strict_1.default.deepEqual((0, kairen_js_1.chooseAuth)({ token: " s3cret " }, "unknown"), TOKEN, "session check failed: the token");
    strict_1.default.throws(() => (0, kairen_js_1.chooseAuth)({ token: " " }, "signed-out"), { kind: "signed-out", message: kairen_js_1.SIGNED_OUT });
    strict_1.default.throws(() => (0, kairen_js_1.chooseAuth)({ token: "" }, "unknown"), { kind: "network" });
    strict_1.default.match(kairen_js_1.SIGNED_OUT, /connect/i);
});
(0, node_test_1.test)("resolveAuth asks Kairen for the session with the cookies, and sends nothing else when signed out without a token", async () => {
    const signedIn = fakeFetch({ "GET /api/auth/session": { status: 200, body: { user: { email: "o@example.com" }, expires: "2030-01-01" } } });
    strict_1.default.deepEqual(await (0, kairen_js_1.resolveAuth)({ ...SETTINGS, token: "" }, signedIn), SESSION);
    strict_1.default.equal(signedIn.sent[0].credentials, "include");
    const signedOut = fakeFetch({ "GET /api/auth/session": { status: 200, body: null } });
    await strict_1.default.rejects((0, kairen_js_1.resolveAuth)({ ...SETTINGS, token: "" }, signedOut), { kind: "signed-out" });
    strict_1.default.deepEqual(await (0, kairen_js_1.resolveAuth)(SETTINGS, signedOut), TOKEN);
    strict_1.default.deepEqual(signedOut.sent.map((s) => `${s.method} ${s.url}`), ["GET https://kairen.example.com/api/auth/session", "GET https://kairen.example.com/api/auth/session"]);
    const down = fakeFetch({ "GET /api/auth/session": { status: 500, body: {} } });
    strict_1.default.deepEqual(await (0, kairen_js_1.resolveAuth)(SETTINGS, down), TOKEN);
});
(0, node_test_1.test)("without a URL nothing is sent and the error names what is missing", async () => {
    const fetch = fakeFetch({});
    await strict_1.default.rejects((0, kairen_js_1.listMissions)({ ...SETTINGS, baseUrl: "" }, TOKEN, "filmlab", fetch), { kind: "missing-url", message: kairen_js_1.MISSING_URL });
    await strict_1.default.rejects((0, kairen_js_1.resolveAuth)({ ...SETTINGS, baseUrl: "" }, fetch), { kind: "missing-url" });
    strict_1.default.equal(fetch.sent.length, 0);
});
(0, node_test_1.test)("a token rejected with 401 when listing missions is reported as such", async () => {
    const fetch = fakeFetch({ "GET /api/missions": { status: 401, body: { error: "Unauthorized" } } });
    await strict_1.default.rejects((0, kairen_js_1.listMissions)(SETTINGS, TOKEN, "filmlab", fetch), { kind: "unauthorized", message: kairen_js_1.UNAUTHORIZED });
    strict_1.default.match(kairen_js_1.UNAUTHORIZED, /401/);
    strict_1.default.equal(fetch.sent.length, 1);
});
(0, node_test_1.test)("a session refused with 401 reads as signed out", async () => {
    const fetch = fakeFetch({ "GET /api/missions": { status: 401, body: { error: "Unauthorized" } } });
    await strict_1.default.rejects((0, kairen_js_1.listMissions)(SETTINGS, SESSION, "filmlab", fetch), { kind: "signed-out" });
});
(0, node_test_1.test)("a token rejected with 401 on the screenshot upload sends nothing else", async () => {
    const fetch = fakeFetch({ "POST /api/attachments": { status: 401, body: { error: "Invalid API token" } } });
    await strict_1.default.rejects((0, kairen_js_1.sendComment)(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "new" }, remark: "Hi", picked: PICKED }, fetch), { kind: "unauthorized" });
    strict_1.default.deepEqual(fetch.sent.map((s) => `${s.method} ${s.url}`), ["POST https://kairen.example.com/api/attachments?name=screenshot.jpg"]);
});
(0, node_test_1.test)("an empty remark or a mission that is not waiting for an instruction sends nothing", async () => {
    const fetch = fakeFetch({});
    await strict_1.default.rejects((0, kairen_js_1.sendComment)(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "new" }, remark: "  ", picked: PICKED }, fetch), { kind: "invalid" });
    await strict_1.default.rejects((0, kairen_js_1.sendComment)(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "instruction", mission: { ...BLOCKED, status: "done" } }, remark: "Hi", picked: PICKED }, fetch), { kind: "invalid" });
    await strict_1.default.rejects((0, kairen_js_1.addInstruction)(SETTINGS, SESSION, { project: "filmlab", mission: BLOCKED, instruction: " " }, fetch), { kind: "invalid" });
    strict_1.default.equal(fetch.sent.length, 0);
});
(0, node_test_1.test)("the mission list is read for the project with the bearer token, and no cookies", async () => {
    const fetch = fakeFetch({ "GET /api/missions": { status: 200, body: { missions: [BLOCKED] } } });
    strict_1.default.deepEqual(await (0, kairen_js_1.listMissions)(SETTINGS, TOKEN, "filmlab", fetch), [BLOCKED]);
    strict_1.default.equal(fetch.sent[0].url, "https://kairen.example.com/api/missions?project=filmlab");
    strict_1.default.equal(fetch.sent[0].headers.authorization, "Bearer s3cret");
    strict_1.default.equal(fetch.sent[0].credentials, "omit");
});
(0, node_test_1.test)("with the session, a V1 comment creates the mission with the cookies and no Authorization header", async () => {
    const fetch = fakeFetch({
        "POST /api/attachments": UPLOADED,
        "POST /api/missions": { status: 201, body: { kind: "mission", mission: { number: 42 }, href: "/projects/filmlab/missions/42" } },
    });
    const result = await (0, kairen_js_1.sendComment)({ ...SETTINGS, token: "" }, SESSION, { project: "filmlab", target: { kind: "new" }, remark: "Button is cut off", picked: PICKED }, fetch);
    strict_1.default.deepEqual(result, { kind: "mission", number: 42, href: "https://kairen.example.com/projects/filmlab/missions/42" });
    strict_1.default.equal(fetch.sent.length, 2);
    for (const sent of fetch.sent) {
        strict_1.default.equal(sent.credentials, "include");
        strict_1.default.equal(sent.headers.authorization, undefined);
    }
});
(0, node_test_1.test)("a new mission is created with the remark, URL, selector and the screenshot attached", async () => {
    const fetch = fakeFetch({
        "POST /api/attachments": UPLOADED,
        "POST /api/missions": { status: 201, body: { kind: "mission", mission: { number: 41 }, href: "/projects/filmlab/missions/41" } },
    });
    const result = await (0, kairen_js_1.sendComment)(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "new" }, remark: "Button is cut off", picked: PICKED }, fetch);
    strict_1.default.deepEqual(result, { kind: "mission", number: 41, href: "https://kairen.example.com/projects/filmlab/missions/41" });
    const [upload, create] = fetch.sent;
    strict_1.default.equal(upload.headers["content-type"], "image/jpeg");
    strict_1.default.ok(upload.body instanceof Uint8Array);
    strict_1.default.equal(create.url, "https://kairen.example.com/api/missions");
    strict_1.default.equal(create.headers.authorization, "Bearer s3cret");
    const body = create.body;
    strict_1.default.equal(body.project, "filmlab");
    for (const part of ["Button is cut off", PICKED.url, PICKED.selector])
        strict_1.default.ok(body.request.includes(part), `request lacks ${part}`);
    strict_1.default.deepEqual(body.attachments, [UPLOADED.body]);
});
(0, node_test_1.test)("an instruction goes to the chosen mission's block and creates no mission", async () => {
    const fetch = fakeFetch({
        "POST /api/attachments": UPLOADED,
        "POST /api/missions/m-12/provide-instruction": { status: 200, body: { ok: true, message: "Sent" } },
    });
    const result = await (0, kairen_js_1.sendComment)(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "instruction", mission: BLOCKED }, remark: "Still cut off", picked: PICKED }, fetch);
    strict_1.default.deepEqual(result, { kind: "instruction", number: 12, href: "https://kairen.example.com/projects/filmlab/missions/12" });
    strict_1.default.equal(fetch.sent.length, 2);
    strict_1.default.ok(!fetch.sent.some((s) => s.url.endsWith("/api/missions")), "no POST /api/missions");
    const body = fetch.sent[1].body;
    strict_1.default.equal(body.decisionId, "d-3");
    strict_1.default.ok(body.instruction.includes("Still cut off") && body.instruction.includes(PICKED.selector));
    strict_1.default.deepEqual(body.attachment, UPLOADED.body);
});
(0, node_test_1.test)("a refusal other than 401 reports Kairen's own reason", async () => {
    const fetch = fakeFetch({
        "POST /api/attachments": UPLOADED,
        "POST /api/missions/m-12/provide-instruction": { status: 409, body: { ok: false, message: "The mission is no longer blocked" } },
    });
    await strict_1.default.rejects((0, kairen_js_1.sendComment)(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "instruction", mission: BLOCKED }, remark: "Hi", picked: PICKED }, fetch), { kind: "refused", message: "Kairen answered 409: The mission is no longer blocked" });
});
