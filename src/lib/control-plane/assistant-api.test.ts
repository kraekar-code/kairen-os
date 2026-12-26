import assert from "node:assert/strict";
import test from "node:test";
import type { VeqiQuestion } from "@/veqi/kairen/assistant-adapter";
import type { AssistantEvent } from "./assistant";
import { assistantResponse, assistantThreadResponse } from "./assistant-api";
import { IDEA_SESSION_MAX_MESSAGE_CHARS, parseAssistantSse, toAssistantSse } from "./assistant-wire";
import { FOCUS_MAX_PROJECTS } from "./veqi-focus-wire";
import { createIdeaSession, getIdeaSession } from "./idea-sessions";
import { createHarness, OWNER } from "./test-harness";

const OTHER = "other_owner";

function post(body: unknown, signal?: AbortSignal): Request {
  return new Request("http://kairen.test/api/assistant", { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body), signal });
}

/** Veqi as the route sees it: it records each question and plays `play`; a project's thread is `thread`. */
function fakeAssistant(play: (question: VeqiQuestion) => AsyncGenerator<AssistantEvent>, thread: Array<{ role: "user" | "assistant"; content: string }> = []) {
  const questions: VeqiQuestion[] = [];
  return {
    questions,
    ask(question: VeqiQuestion) {
      questions.push(question);
      return play(question);
    },
    async projectThread() {
      return thread;
    },
  };
}

const ASK = (slug: string) => ({ project: slug, message: "How is it going?" });

test("the stream sends text before the answer ends, with the SSE headers", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const assistant = fakeAssistant(async function* () {
    yield { type: "text", text: "Three missions" };
    await gate;
    yield { type: "text", text: " are open." };
    yield { type: "proposal", proposal: { kind: "exploration", question: "Why?" } };
    yield { type: "done" };
  });
  const response = await assistantResponse({ service: harness.service, chat: assistant }, OWNER, post(ASK(project.slug)));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store, no-transform");
  assert.equal(response.headers.get("x-accel-buffering"), "no");
  assert.deepEqual(assistant.questions[0], { ownerId: OWNER, slug: project.slug, message: "How is it going?", surface: "kairen-web", signal: assistant.questions[0].signal });

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const first = await reader.read();
  // The first frame is here while the generation is still blocked on the gate.
  assert.deepEqual(parseAssistantSse(decoder.decode(first.value)).frames, [{ type: "text", text: "Three missions" }]);
  release();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    rest += decoder.decode(value);
  }
  assert.deepEqual(
    parseAssistantSse(rest).frames.map((frame) => frame.type),
    ["text", "proposal", "done"],
  );
});

test("a valid pageItem reaches the Assistant; a malformed one is ignored and the message is still answered", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const assistant = fakeAssistant(async function* () {
    yield { type: "text", text: "ok" };
  });
  const send = async (pageItem: unknown) => {
    const response = await assistantResponse({ service: harness.service, chat: assistant }, OWNER, post({ ...ASK(project.slug), pageItem }));
    await response.text();
    const question = assistant.questions[assistant.questions.length - 1];
    assert.ok(question.ideaSessionId === undefined);
    return { status: response.status, question };
  };

  assert.deepEqual((await send({ kind: "mission", number: 5 })).question.pageItem, { kind: "mission", number: 5 });
  assert.deepEqual((await send({ kind: "exploration", number: 3 })).question.pageItem, { kind: "exploration", number: 3 });
  assert.deepEqual((await send({ kind: "idea", id: "abc" })).question.pageItem, { kind: "idea", id: "abc" });

  const malformed: unknown[] = [
    { kind: "release", number: 1 },
    { kind: "mission", number: 0 },
    { kind: "mission", number: -2 },
    { kind: "exploration", number: 1.5 },
    { kind: "mission", number: "5" },
    { kind: "mission" },
    { kind: "idea", id: "" },
    { kind: "idea", id: "   " },
    { kind: "idea" },
    "mission 5",
    [],
    null,
  ];
  for (const pageItem of malformed) {
    const { status, question } = await send(pageItem);
    assert.equal(status, 200, JSON.stringify(pageItem));
    assert.ok(!("pageItem" in question), JSON.stringify(pageItem));
  }
  assert.equal(assistant.questions.length, 3 + malformed.length);

  const { question } = await send(undefined);
  assert.ok(!("pageItem" in question));
});

test("a question asked out loud brings its effort to the Assistant; a typed one, or an unknown level, brings none", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const assistant = fakeAssistant(async function* () {
    yield { type: "text", text: "ok" };
  });
  const send = async (extra: object) => {
    const response = await assistantResponse({ service: harness.service, chat: assistant }, OWNER, post({ ...ASK(project.slug), ...extra }));
    await response.text();
    assert.equal(response.status, 200);
    const question = assistant.questions[assistant.questions.length - 1];
    assert.ok(question.ideaSessionId === undefined);
    return question;
  };
  assert.equal((await send({ effort: "simple" })).effort, "simple");
  assert.equal((await send({ effort: "complex" })).effort, "complex");
  assert.ok(!("effort" in (await send({}))));
  assert.ok(!("effort" in (await send({ effort: "max" }))));
});

test("the projects picked in the dock reach the Assistant as the turn's scope; none picked is an empty list, absent leaves the page's project", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const assistant = fakeAssistant(async function* () {
    yield { type: "text", text: "ok" };
  });
  const send = async (extra: object) => {
    const response = await assistantResponse({ service: harness.service, chat: assistant }, OWNER, post({ ...ASK(project.slug), ...extra }));
    await response.text();
    return { status: response.status, question: assistant.questions[assistant.questions.length - 1] };
  };
  const picked = await send({ projects: [project.slug, project.slug] });
  assert.equal(picked.status, 200);
  assert.deepEqual((picked.question as { projects?: string[] }).projects, [project.slug]);
  assert.deepEqual(((await send({ projects: [] })).question as { projects?: string[] }).projects, []);
  assert.ok(!("projects" in (await send({})).question));
});

test("projects that are not the owner's, not a list, or more than FOCUS_MAX_PROJECTS are a 400 and Veqi is not asked", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const assistant = fakeAssistant(async function* () {
    yield { type: "done" };
  });
  const status = async (projects: unknown) => (await assistantResponse({ service: harness.service, chat: assistant }, OWNER, post({ ...ASK(project.slug), projects }))).status;
  assert.equal(await status(["nobody"]), 400);
  assert.equal(await status("alpha"), 400);
  assert.equal(await status(Array.from({ length: FOCUS_MAX_PROJECTS + 1 }, (_, index) => `p${index}`)), 400);
  assert.equal(assistant.questions.length, 0);
});

test("a project of another owner is a 404 with no data, and the Assistant is never asked", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const assistant = fakeAssistant(async function* () {
    yield { type: "text", text: "secret" };
  });
  const response = await assistantResponse({ service: harness.service, chat: assistant }, OTHER, post(ASK(project.slug)));
  assert.equal(response.status, 404);
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  const body = JSON.stringify(await response.json());
  assert.ok(!body.includes("Snapnotes") && !body.includes("secret"));
  assert.equal(assistant.questions.length, 0);

  const missing = await assistantResponse({ service: harness.service, chat: assistant }, OWNER, post(ASK("nope")));
  assert.equal(missing.status, 404);
});

test("malformed bodies are 400", async () => {
  const harness = createHarness();
  const assistant = fakeAssistant(async function* () {});
  for (const body of ["not json", {}, { project: "x" }, { project: "x", message: "   " }, { project: "x", message: 42 }, { message: "hi" }]) {
    const response = await assistantResponse({ service: harness.service, chat: assistant }, OWNER, post(body));
    assert.equal(response.status, 400, JSON.stringify(body));
  }
});

test("a disconnecting client cancels the Assistant's stream through request.signal", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const abort = new AbortController();
  let stopped = false;
  let seen: AbortSignal | undefined;
  const assistant = fakeAssistant(async function* (question) {
    seen = question.signal;
    try {
      yield { type: "text", text: "start" };
      await new Promise((resolve) => question.signal?.addEventListener("abort", resolve));
    } finally {
      stopped = true;
    }
  });
  const response = await assistantResponse({ service: harness.service, chat: assistant }, OWNER, post(ASK(project.slug), abort.signal));
  const reader = response.body!.getReader();
  await reader.read();
  assert.ok(seen && !seen.aborted);
  abort.abort();
  await reader.cancel();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(seen?.aborted, true);
  assert.equal(stopped, true);
});

test("a generator that throws ends the stream with a failure frame", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const assistant = fakeAssistant(async function* () {
    yield { type: "text", text: "part" };
    throw new Error("boom");
  });
  const response = await assistantResponse({ service: harness.service, chat: assistant }, OWNER, post(ASK(project.slug)));
  const frames = parseAssistantSse(await response.text()).frames;
  assert.deepEqual(frames.map((frame) => frame.type), ["text", "failure"]);
});

// ----- idea sessions ------------------------------------------------------------------------

async function ideaHarness() {
  const harness = createHarness();
  const session = await createIdeaSession(harness.store, OWNER);
  const assistant = fakeAssistant(async function* () {
    yield { type: "text", text: "Bonne " };
    yield { type: "text", text: "idée." };
    yield { type: "done" };
  });
  const respond = (body: unknown, ownerId = OWNER) => assistantResponse({ service: harness.service, chat: assistant, store: harness.store }, ownerId, post(body));
  return { harness, session, assistant, respond };
}

test("an idea session needs no project: a 15,000-character message is answered, and both messages are saved in order", async () => {
  const { harness, session, assistant, respond } = await ideaHarness();
  assert.equal((await harness.store.listProjects(OWNER)).length, 0);
  const pitch = "a".repeat(15_000);
  const response = await respond({ ideaSession: session.id, message: pitch });
  assert.equal(response.status, 200);
  assert.deepEqual(parseAssistantSse(await response.text()).frames.map((frame) => frame.type), ["text", "text", "done"]);

  const first = assistant.questions[0];
  assert.ok(first.ideaSessionId === session.id);
  assert.equal(first.slug, undefined);
  assert.equal(first.message, pitch);
  assert.deepEqual(first.history, []);
  const saved = await getIdeaSession(harness.store, OWNER, session.id);
  assert.deepEqual(saved.messages.map((message) => [message.author, message.content]), [["human", pitch], ["ren", "Bonne idée."]]);

  // The next turn carries the session's conversation.
  await (await respond({ ideaSession: session.id, message: "Et la cible ?" })).text();
  const second = assistant.questions[1];
  assert.ok(second.ideaSessionId !== undefined);
  assert.equal(second.message, "Et la cible ?");
  assert.deepEqual(second.history, [{ role: "user", content: pitch }, { role: "assistant", content: "Bonne idée." }]);
});

test("an idea session refuses a 20,001-character message with the limit, and the Assistant is never asked", async () => {
  const { harness, session, assistant, respond } = await ideaHarness();
  const response = await respond({ ideaSession: session.id, message: "a".repeat(IDEA_SESSION_MAX_MESSAGE_CHARS + 1) });
  assert.equal(response.status, 400);
  assert.equal(IDEA_SESSION_MAX_MESSAGE_CHARS, 20_000);
  assert.match(((await response.json()) as { error: string }).error, /20000 characters at most/);
  assert.equal(assistant.questions.length, 0);
  assert.equal((await getIdeaSession(harness.store, OWNER, session.id)).messages.length, 0);
  // A project conversation keeps its own, lower cap.
  const project = await harness.createProject();
  const long = await assistantResponse({ service: harness.service, chat: assistant }, OWNER, post({ project: project.slug, message: "a".repeat(15_000) }));
  assert.equal(long.status, 400);
});

test("an idea session of another owner, or a missing one, is a 404 and the Assistant is never asked", async () => {
  const { session, assistant, respond } = await ideaHarness();
  assert.equal((await respond({ ideaSession: session.id, message: "hi" }, OTHER)).status, 404);
  assert.equal((await respond({ ideaSession: "nope", message: "hi" })).status, 404);
  assert.equal((await respond({ ideaSession: session.id, message: "  " })).status, 400);
  assert.equal(assistant.questions.length, 0);
});

test("an idea session's failed answer saves the owner's message and no reply from Veqi", async () => {
  const harness = createHarness();
  const session = await createIdeaSession(harness.store, OWNER);
  const assistant = fakeAssistant(async function* () {
    yield { type: "text", text: "part" };
    yield { type: "failure", message: "Veqi: provider down" };
  });
  const response = await assistantResponse({ service: harness.service, chat: assistant, store: harness.store }, OWNER, post({ ideaSession: session.id, message: "Une idée" }));
  assert.deepEqual(parseAssistantSse(await response.text()).frames.map((frame) => frame.type), ["text", "failure"]);
  assert.deepEqual((await getIdeaSession(harness.store, OWNER, session.id)).messages.map((message) => message.author), ["human"]);
});

test("GET reads the project's thread for the dock; another owner's project is a 404 and its thread is never read", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  let reads = 0;
  const thread = [{ role: "user" as const, content: "From WhatsApp" }, { role: "assistant" as const, content: "Noted." }];
  const assistant = { ...fakeAssistant(async function* () {}, thread), projectThread: async () => (reads += 1, thread) };
  const get = (slug: string, ownerId = OWNER) => assistantThreadResponse({ service: harness.service, chat: assistant }, ownerId, new Request(`http://kairen.test/api/assistant?project=${slug}`));

  const response = await get(project.slug);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { messages: thread });
  assert.equal((await get(project.slug, OTHER)).status, 404);
  assert.equal((await get("")).status, 400);
  assert.equal(reads, 1);
});

test("SSE frames round-trip and keep an unfinished frame for the next chunk", () => {
  const wire = toAssistantSse({ type: "text", text: "a\nb" }) + toAssistantSse({ type: "done" });
  const cut = wire.length - 5;
  const first = parseAssistantSse(wire.slice(0, cut));
  assert.deepEqual(first.frames, [{ type: "text", text: "a\nb" }]);
  assert.deepEqual(parseAssistantSse(first.rest + wire.slice(cut)).frames, [{ type: "done" }]);
});
