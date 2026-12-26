import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { AssistantEvent } from "@/lib/control-plane/assistant";
import type { VeqiQuestion } from "@/veqi/kairen/assistant-adapter";
import { ideaSessionRules, launchedSessionRules } from "@/lib/control-plane/idea-session-rules";
import { assistantResponse } from "@/lib/control-plane/assistant-api";
import { parseAssistantSse } from "@/lib/control-plane/assistant-wire";
import { BRIEF_EMPTY_LABEL } from "@/lib/control-plane/project-brief";
import { createIdeaSession, DEFAULT_IDEA_SESSION_TITLE, ideaSessionHref, ideaSessionPage, ideaSessionTitle, IDEA_SESSION_TITLE_CHARS, NEW_IDEA_WITH_VEQI_HREF } from "@/lib/control-plane/idea-sessions";
import { NotFoundError } from "@/lib/control-plane/service";
import { FileControlStore } from "@/lib/control-plane/store/store";
import { chatMessagesOf, IdeaSessionChat, IdeasInProgress } from "./idea-session-chat";
import { MAIN_NAV } from "./nav-items";
import { ProjectBriefPanel } from "./project-brief-panel";

/** Mission #328: the "New idea with Veqi" page, its entry points and "Ideas in progress". */

const OWNER = "owner-1";
const OTHER = "owner-2";

const router: AppRouterInstance = {
  push: () => undefined,
  replace: () => undefined,
  prefetch: () => undefined,
  back: () => undefined,
  forward: () => undefined,
  refresh: () => undefined,
  bfcacheId: "test",
} as unknown as AppRouterInstance;

function render(element: ReactElement, pathname = NEW_IDEA_WITH_VEQI_HREF): string {
  return renderToStaticMarkup(
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value={pathname}>{element}</PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

/** A JSON store on disk, and `reopen` to read it again as a reload of the page would. */
function fileStore() {
  const directory = mkdtempSync(path.join(tmpdir(), "kairen-idea-page-"));
  const file = path.join(directory, "control.json");
  return { store: new FileControlStore(file), reopen: () => new FileControlStore(file), close: () => rmSync(directory, { recursive: true, force: true }) };
}

/** Veqi answers the session's Nth message of the owner with "Réponse N", in two streamed fragments. */
function replyingAssistant() {
  return {
    projectThread: async () => [],
    ask(question: VeqiQuestion): AsyncGenerator<AssistantEvent> {
      const n = (question.ideaSessionId !== undefined ? question.history.filter((message) => message.role === "user").length : 0) + 1;
      return (async function* (): AsyncGenerator<AssistantEvent> {
        yield { type: "text", text: "Réponse " };
        yield { type: "text", text: String(n) };
        yield { type: "done" };
      })();
    },
  };
}

const noProject = { project: async () => Promise.reject(new NotFoundError("Project not found")) };

async function say(store: FileControlStore, owner: string, session: string, message: string) {
  const request = new Request("http://kairen.test/api/assistant", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ideaSession: session, message }) });
  return assistantResponse({ service: noProject, chat: replyingAssistant(), store }, owner, request);
}

test("with no project, the page opens empty and its first message starts a session that Veqi answers", async () => {
  const { store, close } = fileStore();
  try {
    assert.equal((await store.listProjects(OWNER)).length, 0);
    const page = await ideaSessionPage(store, OWNER);
    assert.deepEqual(page, { sessions: [] });

    const html = render(<IdeaSessionChat messages={[]} createSession={async () => ({})} />);
    assert.match(html, /Tell Veqi about your idea/);
    assert.match(html, /<textarea[^>]*aria-label="Message Veqi"/);

    const session = await createIdeaSession(store, OWNER, { title: ideaSessionTitle("Une app pour louer des vélos cargo\nentre voisins") });
    assert.equal(session.title, "Une app pour louer des vélos cargo");
    const response = await say(store, OWNER, session.id, "Une app pour louer des vélos cargo");
    assert.equal(response.status, 200);
    assert.deepEqual(parseAssistantSse(await response.text()).frames.map((frame) => frame.type), ["text", "text", "done"]);
  } finally {
    close();
  }
});

test("after a reload, the session is in 'Ideas in progress' with all its messages in the same order", async () => {
  const { store, reopen, close } = fileStore();
  try {
    const session = await createIdeaSession(store, OWNER, { title: "Vélos cargo" });
    for (const message of ["Premier message", "Deuxième message", "Troisième message"]) await (await say(store, OWNER, session.id, message)).text();

    // The reload reads the JSON file again, as a new server process would.
    const page = await ideaSessionPage(reopen(), OWNER, session.id);
    assert.deepEqual(
      page.sessions.map((row) => [row.id, row.title, row.messageCount]),
      [[session.id, "Vélos cargo", 6]],
    );
    const expected = ["Premier message", "Réponse 1", "Deuxième message", "Réponse 2", "Troisième message", "Réponse 3"];
    assert.deepEqual(page.session?.messages.map((message) => message.content), expected);
    assert.deepEqual(chatMessagesOf(page.session!.messages).map((message) => message.role), ["user", "assistant", "user", "assistant", "user", "assistant"]);

    const html = render(<IdeaSessionChat sessionId={session.id} messages={page.session!.messages} createSession={async () => ({})} />);
    const positions = expected.map((content) => html.indexOf(content));
    assert.ok(positions.every((position) => position > 0), "every message is shown");
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, "in the order they were saved");

    const list = render(<IdeasInProgress sessions={page.sessions.map((row) => ({ ...row, href: ideaSessionHref(row.id) }))} currentId={session.id} now={Date.now()} />);
    assert.match(list, /Ideas in progress/);
    assert.match(list, new RegExp(`<a aria-current="page"[^>]*href="/ideas/new-with-veqi\\?session=${session.id}"`));
    assert.match(list, /Vélos cargo/);
    assert.match(list, /6 messages/);
  } finally {
    close();
  }
});

test("'Ideas in progress' lists the open sessions by latest activity, without archived ones or another owner's", async () => {
  const { store, close } = fileStore();
  try {
    let minute = 0;
    // Before the real clock the API's messages are dated with.
    const now = () => new Date(Date.UTC(2020, 0, 1, 10, minute++));
    const older = await createIdeaSession(store, OWNER, { title: "Older" }, { now });
    const newer = await createIdeaSession(store, OWNER, { title: "Newer" }, { now });
    const archived = await createIdeaSession(store, OWNER, { title: "Archived" }, { now });
    await store.updateIdeaSession(OWNER, archived.id, { status: "archivée" }, now().toISOString());
    await createIdeaSession(store, OTHER, { title: "Someone else's" }, { now });
    assert.deepEqual((await ideaSessionPage(store, OWNER)).sessions.map((row) => row.title), ["Newer", "Older"]);

    // A message in the older one brings it back on top.
    await (await say(store, OWNER, older.id, "Encore une chose")).text();
    assert.deepEqual((await ideaSessionPage(store, OWNER)).sessions.map((row) => row.id), [older.id, newer.id]);

    // Resuming another owner's session is not found (a 404 on the page).
    await assert.rejects(ideaSessionPage(store, OTHER, older.id), NotFoundError);
  } finally {
    close();
  }
});

test("an opening message's first line titles the session, cut at the limit", () => {
  assert.equal(ideaSessionTitle("   "), "New idea");
  const long = ideaSessionTitle("x".repeat(200));
  assert.equal(long.length, IDEA_SESSION_TITLE_CHARS);
  assert.ok(long.endsWith("…"));
});

test("Veqi's blocker message in a launched session shows its attention card with the card's buttons", () => {
  const card = {
    key: "decision:d1",
    category: "blocked_mission" as const,
    missionNumber: 4,
    title: "The Developer could not work on Mission #4",
    explanation: "Fix the cause, then retry.",
    decision: { id: "d1", kind: "agent_failure" as const, options: [{ id: "retry", label: "Retry" }, { id: "cancel", label: "Cancel the mission" }] },
    merge: null,
    kind: "mobile" as const,
    href: "/projects/notes/missions/4",
  };
  const messages = [{ id: "m1", author: "ren" as const, content: "Mission #4 is blocked and needs your decision: **The Developer could not work on Mission #4**", attention: card, createdAt: "2026-10-16T10:00:00.000Z" }];
  assert.deepEqual(chatMessagesOf(messages)[0].proposals, [{ kind: "attention", card }]);

  const actions = { answerDecision: async () => ({}), executeMerge: async () => ({}) };
  const html = render(<IdeaSessionChat sessionId="s1" messages={messages} createSession={async () => ({})} attentionActions={actions} />);
  assert.ok(html.includes('data-attention-card="decision:d1"'));
  assert.match(html, />Retry</);
  assert.match(html, />Cancel the mission</);
});

test("the main navigation no longer links to 'New idea with Veqi': its field opens Veqi Focus (Mission #465)", () => {
  assert.ok(!MAIN_NAV.some((entry) => (entry.href as string) === NEW_IDEA_WITH_VEQI_HREF));
  assert.ok(MAIN_NAV.some((entry) => entry.href === "/veqi" && entry.label === "Focus with Veqi"));
});

/** French letters with diacritics, and the French quotation marks. */
const FRENCH_CHARACTERS = /[àâäéèêëîïôöùûüÿçœæÀÂÄÉÈÊËÎÏÔÖÙÛÜŸÇŒÆ«»]/;

/** The string literals and JSX text of a source file, comments left out. */
function copyOf(file: string): string {
  const source = readFileSync(path.join(process.cwd(), file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  const literals = source.match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? [];
  const jsxText = source.match(/>[^<>{}]+</g) ?? [];
  return [...literals, ...jsxText].join("\n");
}

test("Mission #331: the idea-session page, its navigation entry and the copy it renders contain no French text", () => {
  for (const file of [
    "src/app/(app)/ideas/new-with-veqi/page.tsx",
    "src/app/(app)/ideas/new-with-veqi/loading.tsx",
    "src/app/(app)/ideas/new-with-veqi/error.tsx",
    "src/components/control/nav-items.ts",
    "src/components/control/navigation.tsx",
    "src/components/control/idea-session-chat.tsx",
    "src/components/control/project-brief-panel.tsx",
  ]) {
    assert.doesNotMatch(copyOf(file), FRENCH_CHARACTERS, file);
  }
  for (const label of [DEFAULT_IDEA_SESSION_TITLE, BRIEF_EMPTY_LABEL]) assert.doesNotMatch(label, FRENCH_CHARACTERS);

  const html = render(<IdeaSessionChat messages={[]} createSession={async () => ({})} />) + render(<IdeasInProgress sessions={[]} now={Date.now()} />) + render(<ProjectBriefPanel brief={undefined} />);
  assert.doesNotMatch(html, FRENCH_CHARACTERS);
  assert.doesNotMatch(html, /\b(Nouvelle|idée|Idées|Racontez|Valider|discuter)\b/);
});

test("Mission #331: Veqi's prompts for an idea session are in English", () => {
  const prompt = ideaSessionRules() + launchedSessionRules("Notes");
  assert.doesNotMatch(prompt, FRENCH_CHARACTERS);
  assert.match(prompt, /'Validate stack'/);
  assert.match(prompt, /'To discuss'/);
});
