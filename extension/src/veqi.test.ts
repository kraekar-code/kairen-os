import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { chatWithVeqi, connectVeqi, forgetVeqiToken, loadVeqiToken, parseVeqiSse, pkcePair, signInWithGoogle, VEQI_TOKEN_KEY, veqiContext, VeqiError, type VeqiEvent } from "./veqi.js";

function memoryArea() {
  const data: Record<string, unknown> = {};
  return {
    data,
    async get(keys: string | string[]) {
      return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => key in data).map((key) => [key, data[key]]));
    },
    async set(items: Record<string, unknown>) {
      Object.assign(data, items);
    },
    async remove(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
    },
  };
}

type Sent = { url: string; init: RequestInit };

function fakeFetch(respond: (sent: Sent) => Response) {
  const sent: Sent[] = [];
  const fetch = async (url: string, init: RequestInit = {}) => {
    const call = { url, init };
    sent.push(call);
    return respond(call);
  };
  return { fetch, sent };
}

const TOKEN = { token: "veqi_abc", id: "t1", expiresAt: "2030-01-01T00:00:00.000Z" };

test("connecting asks Veqi for a device token with the Kairen session, and keeps it", async () => {
  const area = memoryArea();
  const { fetch, sent } = fakeFetch(() => Response.json(TOKEN, { status: 201 }));
  assert.deepEqual(await connectVeqi("https://kairen.example.com/", fetch, area), TOKEN);
  assert.equal(sent[0].url, "https://kairen.example.com/api/veqi/v1/auth/token");
  assert.equal(sent[0].init.credentials, "include");
  assert.equal(sent[0].init.method, "POST");
  assert.deepEqual(await loadVeqiToken(area, Date.parse("2026-10-21")), TOKEN);
  assert.equal(await loadVeqiToken(area, Date.parse("2031-01-01")), undefined, "an expired token is not used");
  await forgetVeqiToken(area);
  assert.equal(area.data[VEQI_TOKEN_KEY], undefined);
});

test("signed out of Kairen or with Veqi off, nothing is kept", async () => {
  const area = memoryArea();
  await assert.rejects(connectVeqi("https://k.example.com", fakeFetch(() => Response.json({ error: "Sign in" }, { status: 401 })).fetch, area), (error: unknown) => error instanceof VeqiError && error.kind === "signed-out");
  await assert.rejects(connectVeqi("https://k.example.com", fakeFetch(() => Response.json({}, { status: 404 })).fetch, area), (error: unknown) => error instanceof VeqiError && error.kind === "unavailable");
  assert.deepEqual(area.data, {});
});

test("the page is shared only when the user ticks it, with its mapped Kairen project", () => {
  assert.equal(veqiContext({ share: false, url: "https://filmlab.example/a", title: "A" }), undefined);
  assert.equal(veqiContext({ share: true, url: "chrome://settings" }), undefined);
  assert.deepEqual(veqiContext({ share: true, url: "https://filmlab.example/a", title: " A ", selection: " picked ", project: "filmlab" }), {
    page: { url: "https://filmlab.example/a", title: "A", selection: "picked" },
    app: { connector: "kairen", workspace: "filmlab" },
  });
});

test("chat sends the message with the device token only, and streams Veqi's events, split frames included", async () => {
  const frames = [
    `event: conversation\ndata: ${JSON.stringify({ type: "conversation", id: "c1" })}\n\n`,
    `event: text\ndata: ${JSON.stringify({ type: "text", text: "Hel" })}\n\nevent: te`,
    `xt\ndata: ${JSON.stringify({ type: "text", text: "lo" })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ type: "done" })}`,
  ];
  const { fetch, sent } = fakeFetch(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
            controller.close();
          },
        }),
      ),
  );
  const events: VeqiEvent[] = [];
  await chatWithVeqi({ baseUrl: "https://k.example.com", token: TOKEN, message: "Hi", conversation: "c0", context: { page: { url: "https://a.example" } }, fetch, onEvent: (event) => events.push(event) });
  assert.deepEqual(events.map((event) => event.type), ["conversation", "text", "text", "done"]);
  assert.equal(sent[0].init.credentials, "omit");
  assert.equal((sent[0].init.headers as Record<string, string>).authorization, "Bearer veqi_abc");
  assert.deepEqual(JSON.parse(String(sent[0].init.body)), { message: "Hi", surface: "extension", conversation: "c0", context: { page: { url: "https://a.example" } } });
});

test("a revoked token is reported as signed out", async () => {
  const { fetch } = fakeFetch(() => Response.json({ error: "Invalid" }, { status: 401 }));
  await assert.rejects(chatWithVeqi({ baseUrl: "https://k.example.com", token: TOKEN, message: "Hi", fetch, onEvent: () => undefined }), (error: unknown) => error instanceof VeqiError && error.kind === "signed-out");
  assert.deepEqual(parseVeqiSse("data: not json\n\n").events, []);
});

test("a PKCE pair is a 43-character verifier and its S256 challenge", async () => {
  const { verifier, challenge } = await pkcePair();
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(challenge, createHash("sha256").update(verifier).digest("base64url"));
});

test("signing in with Google opens Veqi's start in the sign-in window and trades the returned code with the verifier only", async () => {
  const area = memoryArea();
  const launched: string[] = [];
  const { fetch, sent } = fakeFetch(() => Response.json(TOKEN, { status: 201 }));
  const redirectUrl = "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/veqi";
  const token = await signInWithGoogle({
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
  assert.deepEqual(token, TOKEN);
  const start = new URL(launched[0]);
  assert.equal(start.origin + start.pathname, "https://kairen.example.com/api/veqi/v1/auth/google/start");
  assert.equal(start.searchParams.get("redirect_uri"), redirectUrl);
  const body = JSON.parse(String(sent[0].init.body)) as { code: string; verifier: string };
  assert.equal(body.code, "handoff-code");
  assert.equal(start.searchParams.get("challenge"), createHash("sha256").update(body.verifier).digest("base64url"));
  assert.ok(!launched[0].includes(body.verifier), "the verifier never leaves through the browser");
  assert.equal(sent[0].init.credentials, "omit");
  assert.deepEqual(area.data[VEQI_TOKEN_KEY], TOKEN);
});

test("a refused or closed Google window keeps nothing and sends nothing", async () => {
  const area = memoryArea();
  const { fetch, sent } = fakeFetch(() => Response.json(TOKEN, { status: 201 }));
  const base = { baseUrl: "https://k.example.com", fetch, area, redirectUrl: "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/veqi" };
  await assert.rejects(signInWithGoogle({ ...base, launch: async (url) => `${base.redirectUrl}?error=access_denied&from=${encodeURIComponent(url)}` }), /refusée/);
  await assert.rejects(signInWithGoogle({ ...base, launch: async () => { throw new Error("closed"); } }), (error: unknown) => error instanceof VeqiError);
  assert.equal(sent.length, 0);
  assert.deepEqual(area.data, {});
});
