import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceptsInstruction,
  addInstruction,
  chooseAuth,
  commentText,
  dataUrlBytes,
  KairenError,
  listMissions,
  MISSING_URL,
  projectForHost,
  projectsOf,
  resolveAuth,
  sendComment,
  SIGNED_OUT,
  UNAUTHORIZED,
  type Auth,
  type Fetch,
  type MissionSummary,
  type PickedElement,
} from "./kairen.js";
import type { Settings } from "./settings.js";

const SETTINGS: Settings = {
  baseUrl: "https://kairen.example.com",
  token: "s3cret",
  mappings: [
    { domain: "filmlab.example", project: "filmlab" },
    { domain: "staging.filmlab.example", project: "filmlab-staging" },
    { domain: "backoffice.com", project: "backoffice" },
  ],
};

const PICKED: PickedElement = {
  tabId: 7,
  url: "https://filmlab.example/pricing?plan=pro",
  selector: "#plans > li:nth-of-type(2)",
  screenshot: `data:image/jpeg;base64,${btoa("\xff\xd8jpeg")}`,
};

const BLOCKED: MissionSummary = { id: "m-12", number: 12, title: "Fix pricing", status: "blocked", blocker: { decisionId: "d-3" } };

const TOKEN: Auth = { kind: "token", token: "s3cret" };
const SESSION: Auth = { kind: "session" };

type Sent = { url: string; method: string; headers: Record<string, string>; credentials?: RequestCredentials; body: unknown };

/** A fetch answering from `routes` (keyed "METHOD path"), recording each request. */
function fakeFetch(routes: Record<string, { status: number; body: unknown }>): Fetch & { sent: Sent[] } {
  const sent: Sent[] = [];
  const fn = async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    sent.push({ url, method, headers, credentials: init.credentials, body });
    const path = url.replace(SETTINGS.baseUrl, "").split("?")[0];
    const route = routes[`${method} ${path}`];
    if (!route) return new Response(JSON.stringify({ error: "no route" }), { status: 404 });
    return new Response(JSON.stringify(route.body), { status: route.status, headers: { "content-type": "application/json" } });
  };
  return Object.assign(fn, { sent });
}

const UPLOADED = { status: 201, body: { url: "https://store.public.blob.vercel-storage.com/missions/screenshot-x.jpg", name: "screenshot.jpg" } };

test("the project is preselected from the tab's domain, the most specific mapping winning", () => {
  assert.equal(projectForHost("filmlab.example", SETTINGS.mappings), "filmlab");
  assert.equal(projectForHost("www.filmlab.example", SETTINGS.mappings), "filmlab");
  assert.equal(projectForHost("app.staging.filmlab.example", SETTINGS.mappings), "filmlab-staging");
  assert.equal(projectForHost("notfilmlab.example", SETTINGS.mappings), undefined);
  assert.equal(projectForHost("example.com", SETTINGS.mappings), undefined);
  assert.deepEqual(projectsOf([...SETTINGS.mappings, { domain: "film.lab", project: "filmlab" }]), ["filmlab", "filmlab-staging", "backoffice"]);
});

test("the remark carries the page URL and the element's selector", () => {
  const text = commentText("  The second plan's button is cut off  ", PICKED);
  assert.ok(text.startsWith("The second plan's button is cut off\n"));
  assert.ok(text.includes("https://filmlab.example/pricing?plan=pro"));
  assert.ok(text.includes("`#plans > li:nth-of-type(2)`"));
});

test("only a mission blocked on a decision takes an instruction", () => {
  assert.equal(acceptsInstruction(BLOCKED), true);
  assert.equal(acceptsInstruction({ ...BLOCKED, status: "development" }), false);
  assert.equal(acceptsInstruction({ ...BLOCKED, blocker: {} }), false);
});

test("a screenshot data URL decodes to its bytes and type", () => {
  const { contentType, bytes } = dataUrlBytes(PICKED.screenshot);
  assert.equal(contentType, "image/jpeg");
  assert.deepEqual([...bytes.slice(0, 2)], [0xff, 0xd8]);
  assert.throws(() => dataUrlBytes("not a data url"), KairenError);
});

test("the Kairen session wins; the token is only the fallback without one", () => {
  assert.deepEqual(chooseAuth(SETTINGS, "signed-in"), SESSION, "signed in: the session, even with a token configured");
  assert.deepEqual(chooseAuth({ token: "" }, "signed-in"), SESSION);
  assert.deepEqual(chooseAuth(SETTINGS, "signed-out"), TOKEN, "signed out: the token");
  assert.deepEqual(chooseAuth({ token: " s3cret " }, "unknown"), TOKEN, "session check failed: the token");
  assert.throws(() => chooseAuth({ token: " " }, "signed-out"), { kind: "signed-out", message: SIGNED_OUT });
  assert.throws(() => chooseAuth({ token: "" }, "unknown"), { kind: "network" });
  assert.match(SIGNED_OUT, /connect/i);
});

test("resolveAuth asks Kairen for the session with the cookies, and sends nothing else when signed out without a token", async () => {
  const signedIn = fakeFetch({ "GET /api/auth/session": { status: 200, body: { user: { email: "o@example.com" }, expires: "2030-01-01" } } });
  assert.deepEqual(await resolveAuth({ ...SETTINGS, token: "" }, signedIn), SESSION);
  assert.equal(signedIn.sent[0].credentials, "include");

  const signedOut = fakeFetch({ "GET /api/auth/session": { status: 200, body: null } });
  await assert.rejects(resolveAuth({ ...SETTINGS, token: "" }, signedOut), { kind: "signed-out" });
  assert.deepEqual(await resolveAuth(SETTINGS, signedOut), TOKEN);
  assert.deepEqual(signedOut.sent.map((s) => `${s.method} ${s.url}`), ["GET https://kairen.example.com/api/auth/session", "GET https://kairen.example.com/api/auth/session"]);

  const down = fakeFetch({ "GET /api/auth/session": { status: 500, body: {} } });
  assert.deepEqual(await resolveAuth(SETTINGS, down), TOKEN);
});

test("without a URL nothing is sent and the error names what is missing", async () => {
  const fetch = fakeFetch({});
  await assert.rejects(listMissions({ ...SETTINGS, baseUrl: "" }, TOKEN, "filmlab", fetch), { kind: "missing-url", message: MISSING_URL });
  await assert.rejects(resolveAuth({ ...SETTINGS, baseUrl: "" }, fetch), { kind: "missing-url" });
  assert.equal(fetch.sent.length, 0);
});

test("a token rejected with 401 when listing missions is reported as such", async () => {
  const fetch = fakeFetch({ "GET /api/missions": { status: 401, body: { error: "Unauthorized" } } });
  await assert.rejects(listMissions(SETTINGS, TOKEN, "filmlab", fetch), { kind: "unauthorized", message: UNAUTHORIZED });
  assert.match(UNAUTHORIZED, /401/);
  assert.equal(fetch.sent.length, 1);
});

test("a session refused with 401 reads as signed out", async () => {
  const fetch = fakeFetch({ "GET /api/missions": { status: 401, body: { error: "Unauthorized" } } });
  await assert.rejects(listMissions(SETTINGS, SESSION, "filmlab", fetch), { kind: "signed-out" });
});

test("a token rejected with 401 on the screenshot upload sends nothing else", async () => {
  const fetch = fakeFetch({ "POST /api/attachments": { status: 401, body: { error: "Invalid API token" } } });
  await assert.rejects(sendComment(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "new" }, remark: "Hi", picked: PICKED }, fetch), { kind: "unauthorized" });
  assert.deepEqual(fetch.sent.map((s) => `${s.method} ${s.url}`), ["POST https://kairen.example.com/api/attachments?name=screenshot.jpg"]);
});

test("an empty remark or a mission that is not waiting for an instruction sends nothing", async () => {
  const fetch = fakeFetch({});
  await assert.rejects(sendComment(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "new" }, remark: "  ", picked: PICKED }, fetch), { kind: "invalid" });
  await assert.rejects(
    sendComment(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "instruction", mission: { ...BLOCKED, status: "done" } }, remark: "Hi", picked: PICKED }, fetch),
    { kind: "invalid" },
  );
  await assert.rejects(addInstruction(SETTINGS, SESSION, { project: "filmlab", mission: BLOCKED, instruction: " " }, fetch), { kind: "invalid" });
  assert.equal(fetch.sent.length, 0);
});

test("the mission list is read for the project with the bearer token, and no cookies", async () => {
  const fetch = fakeFetch({ "GET /api/missions": { status: 200, body: { missions: [BLOCKED] } } });
  assert.deepEqual(await listMissions(SETTINGS, TOKEN, "filmlab", fetch), [BLOCKED]);
  assert.equal(fetch.sent[0].url, "https://kairen.example.com/api/missions?project=filmlab");
  assert.equal(fetch.sent[0].headers.authorization, "Bearer s3cret");
  assert.equal(fetch.sent[0].credentials, "omit");
});

test("with the session, a V1 comment creates the mission with the cookies and no Authorization header", async () => {
  const fetch = fakeFetch({
    "POST /api/attachments": UPLOADED,
    "POST /api/missions": { status: 201, body: { kind: "mission", mission: { number: 42 }, href: "/projects/filmlab/missions/42" } },
  });
  const result = await sendComment({ ...SETTINGS, token: "" }, SESSION, { project: "filmlab", target: { kind: "new" }, remark: "Button is cut off", picked: PICKED }, fetch);
  assert.deepEqual(result, { kind: "mission", number: 42, href: "https://kairen.example.com/projects/filmlab/missions/42" });
  assert.equal(fetch.sent.length, 2);
  for (const sent of fetch.sent) {
    assert.equal(sent.credentials, "include");
    assert.equal(sent.headers.authorization, undefined);
  }
});

test("a new mission is created with the remark, URL, selector and the screenshot attached", async () => {
  const fetch = fakeFetch({
    "POST /api/attachments": UPLOADED,
    "POST /api/missions": { status: 201, body: { kind: "mission", mission: { number: 41 }, href: "/projects/filmlab/missions/41" } },
  });
  const result = await sendComment(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "new" }, remark: "Button is cut off", picked: PICKED }, fetch);
  assert.deepEqual(result, { kind: "mission", number: 41, href: "https://kairen.example.com/projects/filmlab/missions/41" });
  const [upload, create] = fetch.sent;
  assert.equal(upload.headers["content-type"], "image/jpeg");
  assert.ok(upload.body instanceof Uint8Array);
  assert.equal(create.url, "https://kairen.example.com/api/missions");
  assert.equal(create.headers.authorization, "Bearer s3cret");
  const body = create.body as { project: string; request: string; attachments: unknown[] };
  assert.equal(body.project, "filmlab");
  for (const part of ["Button is cut off", PICKED.url, PICKED.selector]) assert.ok(body.request.includes(part), `request lacks ${part}`);
  assert.deepEqual(body.attachments, [UPLOADED.body]);
});

test("an instruction goes to the chosen mission's block and creates no mission", async () => {
  const fetch = fakeFetch({
    "POST /api/attachments": UPLOADED,
    "POST /api/missions/m-12/provide-instruction": { status: 200, body: { ok: true, message: "Sent" } },
  });
  const result = await sendComment(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "instruction", mission: BLOCKED }, remark: "Still cut off", picked: PICKED }, fetch);
  assert.deepEqual(result, { kind: "instruction", number: 12, href: "https://kairen.example.com/projects/filmlab/missions/12" });
  assert.equal(fetch.sent.length, 2);
  assert.ok(!fetch.sent.some((s) => s.url.endsWith("/api/missions")), "no POST /api/missions");
  const body = fetch.sent[1].body as { decisionId: string; instruction: string; attachment: unknown };
  assert.equal(body.decisionId, "d-3");
  assert.ok(body.instruction.includes("Still cut off") && body.instruction.includes(PICKED.selector));
  assert.deepEqual(body.attachment, UPLOADED.body);
});

test("a refusal other than 401 reports Kairen's own reason", async () => {
  const fetch = fakeFetch({
    "POST /api/attachments": UPLOADED,
    "POST /api/missions/m-12/provide-instruction": { status: 409, body: { ok: false, message: "The mission is no longer blocked" } },
  });
  await assert.rejects(
    sendComment(SETTINGS, TOKEN, { project: "filmlab", target: { kind: "instruction", mission: BLOCKED }, remark: "Hi", picked: PICKED }, fetch),
    { kind: "refused", message: "Kairen answered 409: The mission is no longer blocked" },
  );
});
