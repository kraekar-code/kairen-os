import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActionState } from "./action-state";
import { ASSISTANT_MAX_MESSAGE_CHARS } from "@/lib/control-plane/assistant-wire";
import { ASSISTANT_MAX_MESSAGE_CHARS as SERVER_CHARS } from "@/lib/control-plane/assistant-api";
import type { AttentionCard } from "@/lib/control-plane/attention-card";
import {
  ALREADY_HANDLED,
  AssistantComposer,
  AssistantThread,
  AttentionCardActionsProvider,
  attentionSummary,
  chatReducer,
  composerKeyAction,
  insertNewline,
  isAlreadyHandled,
  isThinking,
  MESSAGE_TOO_LONG,
  MockupCard,
  mockupHistory,
  mockupVersionLabel,
  newlineFromField,
  STARTER_QUESTIONS,
  STREAM_BROKEN,
  UnseatedNotice,
  writeProposalForm,
  type ChatMessage,
} from "./assistant-chat";
import type { WriteProposalCard } from "@/lib/control-plane/write-proposal-card";
import type { AttentionActionHandlers } from "./attention-buttons";
import { assistantReducer, initialAssistantState, readAssistantStream } from "./assistant-conversations";
import type { AssistantMockup } from "@/lib/control-plane/assistant";
import { toAssistantSse, type AssistantFrame } from "@/lib/control-plane/assistant-wire";

const confirm = async (): Promise<ActionState> => ({});
const ask = (messages: ChatMessage[] = [], text = "How is it going?") => chatReducer(messages, { type: "ask", userId: "u1", assistantId: "a1", text });
const thread = (messages: ChatMessage[]) => renderToStaticMarkup(<AssistantThread messages={messages} confirm={confirm} />);

test("the empty thread invites a first question", () => {
  assert.match(thread([]), /answers from this project’s state/);
});

test("starter questions show only with onStart and zero messages; the opening message does not count as one", () => {
  const onStart = () => {};
  const render = (messages: ChatMessage[], attention?: AttentionCard[]) => renderToStaticMarkup(<AssistantThread messages={messages} confirm={confirm} onStart={onStart} attention={attention} />);
  assert.ok(!thread([]).includes("data-starter-questions"), "without onStart, none");
  assert.match(render([]), /data-starter-questions/);
  assert.equal(STARTER_QUESTIONS.length, 3);
  for (const { question } of STARTER_QUESTIONS) assert.ok(render([]).includes(question));
  assert.ok(!render(ask()).includes("data-starter-questions"));
});

test("thinking: the question shows with a status and no answer text", () => {
  const messages = ask();
  assert.equal(isThinking(messages), true);
  const html = thread(messages);
  assert.match(html, /How is it going\?/);
  assert.match(html, /Thinking…/);
});

test("streaming: the start of the answer shows while the message is still streaming", () => {
  const messages = chatReducer(ask(), { type: "text", text: "Three missions" });
  assert.equal(messages[1].status, "streaming");
  assert.equal(isThinking(messages), false);
  const html = thread(messages);
  assert.match(html, /Three missions/);
  assert.ok(!html.includes("thinking"));
});

test("a failure with no text says there is no answer", () => {
  const html = thread(chatReducer(ask(), { type: "failure", message: "The Assistant cannot answer: model down" }));
  assert.match(html, /role="alert"/);
  assert.match(html, /No answer\./);
  assert.match(html, /model down/);
});

test("partial failure: the text already received stays visible beside the explicit failure", () => {
  let messages = chatReducer(ask(), { type: "text", text: "Three missions are" });
  messages = chatReducer(messages, { type: "failure", message: STREAM_BROKEN });
  const html = thread(messages);
  assert.match(html, /Three missions are/);
  assert.match(html, /role="alert"/);
  assert.match(html, /The answer stopped before the end\./);
  assert.match(html, /The connection broke/);
  // Later frames cannot reopen a failed message.
  assert.equal(chatReducer(messages, { type: "text", text: "!" }), messages);
});

test("a proposal renders a card with its editable fields and a confirm button, not a created item", () => {
  let messages = chatReducer(ask(), { type: "text", text: "Here is a mission." });
  messages = chatReducer(messages, { type: "proposal", proposal: { kind: "mission", title: "PDF export", request: "Export notes to PDF" } });
  messages = chatReducer(messages, { type: "proposal", proposal: { kind: "exploration", question: "Could we export?" } });
  messages = chatReducer(messages, { type: "done" });
  const html = thread(messages);
  assert.match(html, /<button[^>]*type="submit"[^>]*>Create this mission<\/button>/);
  assert.match(html, /<button[^>]*type="submit"[^>]*>Open this exploration<\/button>/);
  assert.match(html, /name="title"[^>]*aria-label="Mission title"|aria-label="Mission title"[^>]*name="title"/);
  assert.match(html, /value="mission"/);
  assert.ok(!html.includes("Created"));
});

// ----- attention cards (show_attention_item) -------------------------------------------------

const handlers: AttentionActionHandlers = { answerDecision: async () => ({ ok: true }), executeMerge: async () => ({ ok: true }) };

function attentionCard(overrides: Partial<AttentionCard> = {}): AttentionCard {
  return {
    key: "decision:d1",
    category: "product_decision",
    missionNumber: 4,
    title: "Split the export?",
    explanation: "Two features in one request.",
    decision: { id: "d1", kind: "split", options: [{ id: "split", label: "Split it" }, { id: "keep", label: "Keep it whole" }] },
    merge: null,
    kind: "mobile",
    href: "/projects/snapnotes/missions/4",
    ...overrides,
  };
}

/** The thread with one Veqi message showing `card`, with the attention actions provided unless `provided` is false. */
const writeCard: WriteProposalCard = {
  action: "create_mission",
  projectSlug: "snapnotes",
  projectName: "Snapnotes",
  title: "Offline sync",
  summary: "Make notes editable offline.",
  confirmLabel: "Create this mission",
  pendingLabel: "Creating…",
  fields: { request: "Offline sync\n\nMake notes editable offline." },
};

test("a write card shows the project, the server-built title and summary, and its confirm button once the actions are provided", () => {
  let messages = chatReducer(ask(), { type: "proposal", proposal: { kind: "write", card: writeCard } });
  messages = chatReducer(messages, { type: "done" });
  const html = renderToStaticMarkup(<AssistantThread messages={messages} confirm={confirm} slug="snapnotes" attentionActions={{ ...handlers, submitRequest: async () => ({ ok: true }) }} />);
  assert.match(html, /data-write-card="create_mission"/);
  assert.match(html, /Proposed mission/);
  assert.match(html, />Snapnotes</);
  assert.match(html, />Offline sync</);
  assert.match(html, />Make notes editable offline\.</);
  assert.match(html, /<button[^>]*type="submit"[^>]*>Create this mission<\/button>/);
  // Without the Server Action, there is no button that could not act.
  const withheld = renderToStaticMarkup(<AssistantThread messages={messages} confirm={confirm} slug="snapnotes" attentionActions={handlers} />);
  assert.ok(!withheld.includes("Create this mission</button>"));
});

test("a write card's confirm sends the card's fields, named as the UI's own form names them", () => {
  const form = writeProposalForm(writeCard);
  assert.deepEqual([...form.entries()], [["request", "Offline sync\n\nMake notes editable offline."]]);
  assert.deepEqual([...writeProposalForm({ ...writeCard, action: "create_exploration", fields: { question: "Why?" } }).entries()], [["question", "Why?"]]);
});

function attentionThread(card: AttentionCard, provided = true): string {
  let messages = chatReducer(ask(), { type: "text", text: "This waits for you." });
  messages = chatReducer(messages, { type: "proposal", proposal: { kind: "attention", card } });
  messages = chatReducer(messages, { type: "done" });
  return renderToStaticMarkup(<AssistantThread messages={messages} confirm={confirm} slug="snapnotes" attentionActions={provided ? handlers : null} />);
}

test("the thread's attentionActions override those of an enclosing provider, and leaving them out keeps the provider's", () => {
  let messages = chatReducer(ask(), { type: "proposal", proposal: { kind: "attention", card: attentionCard() } });
  messages = chatReducer(messages, { type: "done" });
  const inherited = renderToStaticMarkup(
    <AttentionCardActionsProvider value={handlers}>
      <AssistantThread messages={messages} confirm={confirm} slug="snapnotes" />
    </AttentionCardActionsProvider>,
  );
  assert.match(inherited, /<button[^>]*value="split"[^>]*>Split it<\/button>/);
  const withheld = renderToStaticMarkup(
    <AttentionCardActionsProvider value={handlers}>
      <AssistantThread messages={messages} confirm={confirm} slug="snapnotes" attentionActions={null} />
    </AttentionCardActionsProvider>,
  );
  assert.ok(!withheld.includes(">Split it</button>"));
});

test("an attention card shows the category, 'Mission #N', the title, the explanation and the decision's option buttons", () => {
  const html = attentionThread(attentionCard());
  assert.match(html, /data-attention-card="decision:d1"/);
  assert.match(html, />Product decision</);
  assert.match(html, />Mission #4</);
  assert.match(html, />Split the export\?</);
  assert.match(html, />Two features in one request\.</);
  assert.match(html, /<button[^>]*type="submit"[^>]*name="optionId"[^>]*value="split"[^>]*>Split it<\/button>|<button[^>]*value="split"[^>]*>Split it<\/button>/);
  assert.match(html, /<button[^>]*value="keep"[^>]*>Keep it whole<\/button>/);
  assert.ok(!html.includes("View on desktop"));
  // It is not a creation card.
  assert.ok(!html.includes("Create this mission") && !html.includes("Open this exploration"));
});

test("a merge card shows the merge button and the merge queue link", () => {
  const html = attentionThread(attentionCard({ key: "merge:m1", category: "merge_approval", title: "Merge PR #12: Export", decision: null, merge: { missionId: "m1", prNumber: 12, kind: "merge", simulated: true }, href: "/projects/snapnotes/merge-queue" }));
  assert.match(html, />Merge approval</);
  assert.match(html, /<button[^>]*type="submit"[^>]*>Merge<\/button>/);
  assert.match(html, /href="\/projects\/snapnotes\/merge-queue"[^>]*>Open merge queue</);
});

test("knowledge_update and architecture cards show only a link to the desktop page, no action button", () => {
  for (const kind of ["knowledge_update", "architecture"] as const) {
    const html = attentionThread(attentionCard({ category: kind === "architecture" ? "approval" : "product_decision", decision: { id: "d1", kind, options: [{ id: "apply", label: "Apply" }] }, kind: "desktop_only" }));
    assert.match(html, /href="\/projects\/snapnotes\/missions\/4"[^>]*>View on desktop</, kind);
    assert.ok(!html.includes("<button"), `${kind}: no button`);
    assert.ok(!html.includes('name="optionId"'), kind);
  }
});

test("an unblock-flow blocker shows its decision options and a link to the mission page", () => {
  const html = attentionThread(
    attentionCard({ category: "blocked_mission", title: "The developer failed", decision: { id: "d2", kind: "agent_failure", options: [{ id: "retry", label: "Retry" }, { id: "stop", label: "Stop" }] } }),
  );
  assert.match(html, />Blocked mission</);
  assert.match(html, /<button[^>]*value="retry"[^>]*>Retry<\/button>/);
  assert.match(html, /<button[^>]*value="stop"[^>]*>Stop<\/button>/);
  assert.match(html, /href="\/projects\/snapnotes\/missions\/4"[^>]*>Open mission</);
});

test("without the attention actions (the flag off in the shell), a card only links to its page", () => {
  const html = attentionThread(attentionCard(), false);
  assert.match(html, />View on desktop</);
  assert.ok(!html.includes("<button"));
});

test("only an already-answered decision or an already-done merge reads as handled before", () => {
  assert.equal(ALREADY_HANDLED, "Already handled");
  assert.equal(isAlreadyHandled({ ok: true, message: "Already decided" }), true);
  assert.equal(isAlreadyHandled({ error: "This mission is not in the merge queue" }), true);
  assert.equal(isAlreadyHandled({ ok: true, message: "Answer recorded" }), false);
  assert.equal(isAlreadyHandled({ error: "Choose one of the options" }), false);
  assert.equal(isAlreadyHandled({}), false);
});

test("the composer refuses what the server would: the same message limit", () => {
  assert.equal(ASSISTANT_MAX_MESSAGE_CHARS, SERVER_CHARS);
});

test("an oversized message shows an alert and stays in the composer's flow", () => {
  assert.match(MESSAGE_TOO_LONG, /8000 characters/);
  const html = renderToStaticMarkup(<AssistantComposer busy={false} notice={MESSAGE_TOO_LONG} onSend={() => {}} />);
  assert.match(html, /role="alert"[^>]*>This message is over 8000 characters/);
  assert.ok(!/counter|\/\s*8000/i.test(html));
});

test("unseated: says the seat is not filled and links to /agents/assistant", () => {
  const html = renderToStaticMarkup(<UnseatedNotice reason="No Assistant on the team" />);
  assert.match(html, /seat is not filled/);
  assert.match(html, /No Assistant on the team/);
  assert.match(html, /href="\/agents\/assistant"/);
  assert.match(renderToStaticMarkup(<UnseatedNotice />), /href="\/agents\/assistant"/);
});

const key = (over: Partial<Parameters<typeof composerKeyAction>[0]> = {}) => ({ key: "Enter", keyCode: 13, shiftKey: false, metaKey: false, ctrlKey: false, isComposing: false, ...over });

test("the newline edit is built from the textarea value, which can differ from the draft", () => {
  const draft = "hello";
  const field = { value: "hello dictated words", selectionStart: 5, selectionEnd: 5 };
  const next = newlineFromField(field);
  assert.equal(next.value, "hello\n dictated words");
  assert.equal(next.caret, 6);
  assert.notEqual(next.value, insertNewline(draft, 5, 5).value);
});

test("Enter sends; Shift+Enter and Cmd/Ctrl+Enter insert a newline", () => {
  assert.equal(composerKeyAction(key(), false), "send");
  assert.equal(composerKeyAction(key({ shiftKey: true }), false), "newline");
  assert.equal(composerKeyAction(key({ metaKey: true }), false), "newline");
  assert.equal(composerKeyAction(key({ ctrlKey: true }), false), "newline");
  assert.equal(composerKeyAction(key({ key: "a" }), false), "none");
});

test("Enter in an IME composition is left to the browser", () => {
  assert.equal(composerKeyAction(key({ isComposing: true }), false), "none");
  assert.equal(composerKeyAction(key({ keyCode: 229 }), false), "none");
});

test("on a coarse pointer Enter is not a send", () => {
  assert.equal(composerKeyAction(key(), true), "none");
  assert.equal(composerKeyAction(key({ shiftKey: true }), true), "newline");
});

test("a newline replaces the selection and the caret lands after it", () => {
  assert.deepEqual(insertNewline("hello world", 5, 5), { value: "hello\n world", caret: 6 });
  assert.deepEqual(insertNewline("hello world", 5, 11), { value: "hello\n", caret: 6 });
});

test("the active thread is a polite log; an inactive one is not live", () => {
  const messages = ask();
  const live = renderToStaticMarkup(<AssistantThread messages={messages} confirm={confirm} />);
  assert.match(live, /<ol[^>]*role="log"[^>]*aria-live="polite"/);
  assert.match(live, /role="status"/);
  const idle = renderToStaticMarkup(<AssistantThread messages={messages} confirm={confirm} active={false} />);
  assert.match(idle, /<ol[^>]*role="log"[^>]*aria-live="off"/);
  assert.ok(!idle.includes('role="status"'));
});

test("the composer declares its shortcuts, shows a hint and has a Send button", () => {
  const html = renderToStaticMarkup(<AssistantComposer busy={false} onSend={() => {}} />);
  assert.match(html, /<textarea[^>]*aria-keyshortcuts="Enter Shift\+Enter/);
  assert.match(html, /Enter to send/);
  assert.match(html, /<button type="submit" aria-label="Send"[^>]*pointer-coarse:min-h-11/);
});

test("the composer is a growing 1 to 6 line field, with the microphone left of the Send icon outside it", () => {
  const html = renderToStaticMarkup(<AssistantComposer busy={false} onSend={() => {}} />);
  assert.match(html, /<textarea[^>]*rows="1"/);
  assert.match(html, /<textarea[^>]*max-h-\[calc\(6lh\+1rem\)\][^>]*rounded-xl border border-surface-border-strong/);
  assert.ok(!/<textarea[^>]*rounded-lg/.test(html));
  assert.ok(!/<textarea[^>]*pr-12/.test(html), "the field reserves no room for controls over it");
  const fieldEnd = html.indexOf("</textarea>");
  const mic = html.indexOf('aria-label="Dictate your message"');
  const send = html.indexOf('aria-label="Send"');
  assert.ok(fieldEnd < mic && mic < send, "the microphone follows the field and precedes Send");
  assert.ok(!html.slice(0, mic).includes("absolute"), "nothing is positioned over the field");
  assert.match(html.slice(send), /<svg[^>]*aria-hidden="true"/);
  assert.ok(!html.includes(">Send<"));
});

test("the input is a 16 px VoiceTextarea with an aria-label and no placeholder", () => {
  const html = renderToStaticMarkup(<AssistantComposer busy={false} onSend={() => {}} />);
  assert.match(html, /<textarea[^>]*aria-label="Message Veqi"/);
  assert.match(html, /<textarea[^>]*text-base[^>]*sm:text-sm/);
  assert.ok(!/\splaceholder="/.test(html));
  assert.match(html, /role="status"[^>]*aria-live="polite"/);
});

test("the composer's typed text is the foreground token resolved with the field's background", () => {
  const html = renderToStaticMarkup(<AssistantComposer busy={false} onSend={() => {}} />);
  const classes = /<textarea[^>]*class="([^"]*)"/.exec(html)?.[1] ?? "";
  const list = classes.split(/\s+/);
  assert.ok(list.includes("text-(color:--input-foreground)"), classes);
  assert.ok(!list.includes("text-foreground"), classes);
  assert.ok(!list.some((name) => /^text-(muted|gray|grey|neutral|slate|zinc|stone)/.test(name) || /^text-\[#/.test(name)), classes);
  assert.ok(!classes.includes("--input-background"), classes);
  assert.ok(list.includes("field"), classes);
  // `.field` paints --input-background, resolved at :root: the text color is
  // --foreground resolved in the same block, so the ink dock's light
  // foreground never sits on the field's light-theme white.
  const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
  const root = /:root \{[^}]*--input-background: var\(--surface-elevated\);[^}]*\}/.exec(css)?.[0] ?? "";
  assert.match(root, /--input-foreground: var\(--foreground\);/);
});

test("an owner message is a right-aligned tinted bubble; an Assistant reply has no bubble, beside an avatar", () => {
  const html = thread([
    { id: "u", role: "user", content: "Hi", proposals: [], status: "done" },
    { id: "a", role: "assistant", content: "Hello", proposals: [], status: "done" },
  ]);
  assert.match(html, /<li data-message-role="user" class="flex justify-end"><p class="min-w-0 max-w-\[85%\][^"]*bg-accent-soft [^"]*text-foreground[^"]*"><span class="sr-only">You: <\/span>Hi<\/p>/);
  assert.match(html, /<li data-message-role="assistant" class="flex min-w-0 gap-3[^"]*"><span aria-hidden="true" data-veqi-badge=""[^>]*class="[^"]*rounded-full[^"]*bg-accent-soft[^"]*">V<\/span>/);
  assert.doesNotMatch(html, /<li data-message-role="assistant"[^>]*><img/);
  assert.ok(!html.includes(">A</span>"));
  assert.match(html, /<p class="[^"]*text-\[11px\][^"]*text-muted-foreground">Veqi<\/p>/);
  assert.ok(!/<li data-message-role="assistant"[^>]*border/.test(html));
  assert.match(html, /<ol [^>]*max-w-3xl flex-col gap-5 px-4 py-5 sm:px-5/);
});

test("a streaming assistant row is aria-busy and a finished one is not", () => {
  assert.match(thread(ask()), /<li data-message-role="assistant" aria-busy="true"/);
  const done = thread([{ id: "a", role: "assistant", content: "Hello", proposals: [], status: "done" }]);
  assert.ok(!/<li data-message-role="assistant"[^>]*aria-busy/.test(done));
});

test("thinking is one status line with a WorkingDot", () => {
  const html = thread(ask());
  assert.match(html, /<p role="status"[^>]*><span[^>]*animate-pulse-dot|<p role="status"[^>]*><span class="relative/);
  assert.match(html, /Thinking…/);
  assert.ok(!html.includes("is thinking"));
  assert.ok(!html.includes("<img"), "no avatar");
  assert.ok(!html.includes("text-[11px]"), "no author row");
  assert.ok(!html.includes(">Veqi<"));
});

test("the help sentence shows only in an empty conversation", () => {
  const empty = renderToStaticMarkup(<AssistantThread messages={[]} confirm={confirm} agent="Claude" />);
  assert.match(empty, /Claude answers from this project’s state/);
  assert.match(empty, /<img alt=""[^>]*width="40" height="60"[^>]*class="[^"]*rounded-\[5px\][^>]*src="\/_next\/image\?url=%2Fagents%2Fassistant-mascot\.webp/);
  assert.ok(!empty.includes(">A</span>"));
  assert.ok(!thread(ask()).includes("answers from this project"));
});

// ----- rich formatting in Assistant replies ------------------------------------------------------

/** The reply's markup without the author line's avatar `<img>` (next/image adds its own inline style). */
const reply = (content: string, status: ChatMessage["status"] = "done") => thread([{ id: "a", role: "assistant", content, proposals: [], status }]).replace(/<img[^>]*>/, "");

test("rich: inline formatting, headings, block quotes and links render as matching elements", () => {
  const html = reply("## Title\n#### Small\n**b** *i* ~~s~~ `c`\n> quoted\n[docs](https://example.com/a)");
  for (const expected of [/<h3[^>]*>Title<\/h3>/, /<h4[^>]*>Small<\/h4>/, /<strong>b<\/strong>/, /<em>i<\/em>/, /<del>s<\/del>/, /<code[^>]*>c<\/code>/, /<blockquote/, /<a [^>]*href="https:\/\/example.com\/a"[^>]*rel="noopener noreferrer"/]) assert.match(html, expected);
});

test("rich: lists nest three levels, ordered in unordered and the reverse", () => {
  const html = reply("- a\n  1. b\n    - c\n1. d\n   - e\n     1. f");
  assert.match(html, /<ul[^>]*><li>a<ol[^>]*><li>b<ul[^>]*><li>c<\/li><\/ul><\/li><\/ol><\/li><\/ul>/);
  assert.match(html, /<ol[^>]*><li>d<ul[^>]*><li>e<ol[^>]*><li>f<\/li>/);
  assert.match(html, /pl-5/);
});

test("rich: a pipe table renders thead/tbody, alignment and a horizontal scroll container", () => {
  const html = reply("| Name | N | Mid |\n| :--- | ---: | :---: |\n| a | 1 | x |\n| b | 2 | y |");
  assert.match(html, /<div class="my-2 max-w-full overflow-x-auto"><table/);
  assert.match(html, /<thead[^>]*><tr><th[^>]*text-left[^>]*>Name<\/th><th[^>]*text-right[^>]*>N<\/th><th[^>]*text-center[^>]*>Mid<\/th>/);
  assert.match(html, /<tbody><tr><td[^>]*text-left[^>]*>a<\/td><td[^>]*text-right[^>]*>1<\/td>/);
  assert.match(html, /border-surface-border/);
});

test("rich: highlight and the five tones map to design tokens; unknown tones and colors stay plain text", () => {
  const html = reply("==hot== :success[a] :warning[b] :danger[c] :info[d] :accent[e]");
  assert.match(html, /<mark class="[^"]*bg-warning-soft[^"]*">hot<\/mark>/);
  for (const [tone, text] of [["success", "a"], ["warning", "b"], ["danger", "c"], ["info", "d"], ["accent", "e"]]) assert.match(html, new RegExp(`text-${tone}-strong[^>]*>${text}<`));
  const plain = reply(":purple[x] :#ff0000[y] :rgb(1,2,3)[z] :red[w]");
  assert.match(plain, /:purple\[x\]/);
  assert.match(plain, /:red\[w\]/);
  assert.ok(!plain.includes("style="));
  assert.ok(!/font-medium text-\w+-strong/.test(plain));
});

test("rich: raw HTML is escaped and javascript: links are not links", () => {
  const html = reply('<script>alert(1)</script> <img src=x onerror=alert(1)> <span style="color:red">x</span> [bad](javascript:alert(1))');
  assert.ok(!html.includes("<script"));
  assert.ok(!html.includes("<img"));
  assert.ok(!/<[^>]*style=/.test(html));
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;img/);
  assert.ok(!/<a /.test(html));
});

test("rich: partial markdown while streaming renders without throwing", () => {
  for (const partial of ["**unclosed", "| a | b |\n| --- |", "| a | b |", "```js\nconst x", "- a\n  -", "> ", "==x", ":success[oops", "[l](https://x", "1."]) {
    assert.doesNotThrow(() => reply(partial, "streaming"));
  }
  assert.match(reply("**unclosed", "streaming"), /\*\*unclosed/);
  assert.match(reply("| a | b |\n| --- | --- |", "streaming"), /<table/);
  assert.match(reply("**done**"), /<strong>done<\/strong>/);
});

test("rich: human messages stay plain text", () => {
  const html = thread([{ id: "u", role: "user", content: "**not bold** ==x==", proposals: [], status: "done" }]);
  assert.match(html, /\*\*not bold\*\* ==x==/);
  assert.ok(!html.includes("<strong>"));
});

// ----- aria-busy and Mission/Exploration references ---------------------------------------------

/** Like `reply`, with the conversation's project set and the author line's avatar `<img>` stripped. */
const linked = (content: string, status: ChatMessage["status"] = "done") => renderToStaticMarkup(<AssistantThread messages={[{ id: "a", role: "assistant", content, proposals: [], status }]} confirm={confirm} slug="acme" />).replace(/<img[^>]*>/, "");

test("aria-busy is true while a reply streams and false after success, failure and partial failure", () => {
  const streaming = chatReducer(ask(), { type: "text", text: "Three" });
  assert.match(thread(ask()), /<ol[^>]*role="log"[^>]*aria-busy="true"/);
  assert.match(thread(streaming), /<ol[^>]*aria-busy="true"/);
  assert.match(thread(chatReducer(streaming, { type: "done" })), /<ol[^>]*aria-busy="false"/);
  assert.match(thread(chatReducer(ask(), { type: "failure", message: "x" })), /<ol[^>]*aria-busy="false"/);
  assert.match(thread(chatReducer(streaming, { type: "failure", message: STREAM_BROKEN })), /<ol[^>]*aria-busy="false"/);
});

test("references: Mission #N and Exploration #N link to the conversation's project", () => {
  const html = linked("See Mission #12 and **Exploration #3**.");
  assert.match(html, /<a [^>]*href="\/projects\/acme\/missions\/12"[^>]*>Mission #12<\/a>/);
  assert.match(html, /<strong><a [^>]*href="\/projects\/acme\/explore\/3"[^>]*>Exploration #3<\/a><\/strong>/);
});

test("references: not linked in code, fenced code or existing links, nor without the option", () => {
  const html = linked("`Mission #1`\n\n```\nMission #2\n```\n\n[Mission #3](https://example.com)");
  assert.ok(!html.includes("/projects/"));
  assert.match(html, /<a [^>]*href="https:\/\/example.com"[^>]*>Mission #3<\/a>/);
  assert.ok(!reply("Mission #12").includes("/projects/"));
});

test("references: labels of relative and mailto Markdown links are not linked", () => {
  const html = linked("[Mission #3](/projects/acme/missions/3) and [Exploration #2](mailto:x@example.com)");
  assert.ok(!/<a /.test(html));
  assert.match(html, /\[Mission #3\]\(\/projects\/acme\/missions\/3\)/);
  assert.match(html, /\[Exploration #2\]\(mailto:x@example.com\)/);
});

test("references: labels of Markdown links with a title or whitespace in the destination are not linked", () => {
  const html = linked('[Mission #3](/projects/acme/missions/3 "details") and [Exploration #2](</a b> "t") and [Mission #4](/x_(y))');
  assert.ok(!/<a /.test(html));
  assert.match(html, /\[Mission #3\]\(\/projects\/acme\/missions\/3 /);
});

test("references: labels of Markdown links with several levels of nested or escaped parentheses are not linked", () => {
  const html = linked("[Mission #3](/foo((bar))) and [Exploration #2](/a(b(c(d)))e) and [Mission #5](/x\\)y)");
  assert.ok(!/<a /.test(html));
  assert.match(html, /\[Mission #3\]\(\/foo\(\(bar\)\)\)/);
  assert.match(html, /\[Exploration #2\]\(\/a\(b\(c\(d\)\)\)e\)/);
});

test("references: labels of Markdown links nested deeper than any fixed depth are not linked", () => {
  const deep = `/${"(".repeat(20)}x${")".repeat(20)}`;
  const html = linked(`[Mission #3](${deep}) then Mission #4`);
  assert.equal(html.match(/<a /g)?.length, 1);
  assert.match(html, /missions\/4/);
  assert.ok(!/missions\/3/.test(html));
});

test("references: partial markdown still renders without throwing", () => {
  for (const partial of ["Mission #1 `open", "Mission #1 [lbl](https://x", "Exploration #"]) assert.doesNotThrow(() => linked(partial, "streaming"));
});

// ----- mockups Veqi draws (draw_mockup) ----------------------------------------------------------

const accueil = (version: number, id = `v${version}`): AssistantMockup => ({ id, screen: "Accueil", title: "Accueil", width: 390, height: 844, version });

test("a drawn screen adds a mockup card: a frame whose sandbox has no allow-same-origin, 'Ouvrir en grand' and its version label", () => {
  let messages = chatReducer(ask(), { type: "drawing", screen: "Accueil" });
  messages = chatReducer(messages, { type: "drawn", screen: "Accueil", mockup: accueil(2, "mv-2") });
  messages = chatReducer(messages, { type: "done" });
  const html = thread(messages);
  assert.match(html, /data-mockup-card="mv-2"/);
  const frame = html.match(/<iframe[^>]*>/)?.[0] ?? "";
  assert.match(frame, /src="\/mockups\/mv-2"/);
  assert.match(frame, /sandbox=""/);
  assert.ok(!frame.includes("allow-same-origin"), frame);
  assert.match(html, /<a href="\/mockups\/mv-2" target="_blank"[^>]*>Ouvrir en grand ↗<\/a>/);
  assert.match(html, />Accueil v2</);
  assert.equal(mockupVersionLabel(accueil(2)), "Accueil v2");
  assert.ok(!html.includes("Veqi dessine…"));
});

test("'Veqi dessine…' shows while draw_mockup is in flight, beside the text, and goes when it ends, drawn or not", () => {
  let messages = chatReducer(ask(), { type: "drawing", screen: "Accueil" });
  // Even before any word, the indicator shows instead of 'Thinking…'.
  assert.match(thread(messages), /role="status"[^>]*>.*Veqi dessine…/);
  assert.ok(!thread(messages).includes("Thinking…"));
  messages = chatReducer(messages, { type: "text", text: "Je dessine." });
  const drawing = thread(messages);
  assert.match(drawing, /Je dessine\./);
  assert.match(drawing, /data-mockup-pending=""/);
  assert.ok(!drawing.includes("<iframe"));
  // No agent could draw it: the indicator goes and no empty card is added.
  const unavailable = chatReducer(messages, { type: "drawn", screen: "Accueil" });
  assert.ok(!thread(unavailable).includes("Veqi dessine…"));
  assert.ok(!thread(unavailable).includes("data-mockup-card"));
  // A stream that ends while drawing ends the indicator too.
  assert.ok(!thread(chatReducer(messages, { type: "failure", message: STREAM_BROKEN })).includes("Veqi dessine…"));
  assert.ok(!thread(chatReducer(messages, { type: "done" })).includes("Veqi dessine…"));
});

test("each card of a screen offers the versions drawn up to it, the card's own shown", () => {
  let messages = chatReducer(ask(), { type: "drawn", screen: "Accueil", mockup: accueil(1) });
  messages = chatReducer(messages, { type: "done" });
  messages = chatReducer(ask(messages, "Plus sobre"), { type: "drawn", screen: "accueil ", mockup: { ...accueil(2), screen: "accueil " } });
  messages = chatReducer(messages, { type: "done" });
  const history = mockupHistory(messages);
  assert.deepEqual(history.get("v1")?.map((mockup) => mockup.id), ["v1"]);
  assert.deepEqual(history.get("v2")?.map((mockup) => mockup.id), ["v1", "v2"]);
  const html = thread(messages);
  assert.equal((html.match(/data-mockup-card=/g) ?? []).length, 2);
  assert.equal((html.match(/role="group" aria-label="Versions de/g) ?? []).length, 1, "a single version needs no switch");
  assert.match(html, /<button type="button" aria-pressed="false"[^>]*>v1<\/button><button type="button" aria-pressed="true"[^>]*>v2<\/button>/);
  const card = renderToStaticMarkup(<MockupCard mockup={accueil(2)} versions={[accueil(1), accueil(2)]} />);
  assert.match(card, /src="\/mockups\/v2"/);
});

/** A server-sent stream the test writes frame by frame. */
function frameStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const encoder = new TextEncoder();
  return { body, send: (frame: AssistantFrame) => controller.enqueue(encoder.encode(toAssistantSse(frame))), close: () => controller.close() };
}

test("an exploration card and a mission card in one exchange both reach the thread through the stream", async () => {
  let messages = ask([], "Explore offline sync, then prepare the notifications fix");
  const stream = frameStream();
  const reading = readAssistantStream(stream.body, (action) => (messages = chatReducer(messages, action)));
  stream.send({ type: "text", text: "Two cards for you." });
  stream.send({ type: "proposal", proposal: { kind: "exploration", question: "Should notes sync offline?" } });
  stream.send({ type: "proposal", proposal: { kind: "mission", title: "Fix notifications", request: "Notifications never arrive." } });
  stream.send({ type: "done" });
  stream.close();
  assert.equal(await reading, true);

  const html = thread(messages);
  assert.match(html, /Proposed exploration/);
  assert.match(html, /Should notes sync offline\?/);
  assert.match(html, /<button[^>]*type="submit"[^>]*>Open this exploration<\/button>/);
  assert.match(html, /Proposed mission/);
  assert.match(html, /value="Fix notifications"/);
  assert.match(html, /<button[^>]*type="submit"[^>]*>Create this mission<\/button>/);
});

test("Veqi's text for a turn that draws renders before the mockup is ready (a deliberately delayed fake drawMockup)", async () => {
  let messages = ask();
  const stream = frameStream();
  const reading = readAssistantStream(stream.body, (action) => (messages = chatReducer(messages, action)));
  let finishDrawing: () => void = () => {};
  const drawMockup = () => new Promise<AssistantMockup>((resolve) => (finishDrawing = () => resolve(accueil(1, "mv-1"))));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  // The server's order: the text written so far, the call, then the drawing when it is ready.
  stream.send({ type: "text", text: "Voici ton accueil, " });
  stream.send({ type: "drawing", screen: "Accueil" });
  const drawn = drawMockup().then((mockup) => stream.send({ type: "drawn", screen: "Accueil", mockup }));
  await settle();
  const whileDrawing = thread(messages);
  assert.match(whileDrawing, /Voici ton accueil,/);
  assert.match(whileDrawing, /Veqi dessine…/);
  assert.ok(!whileDrawing.includes("<iframe"), "no mockup yet");

  stream.send({ type: "text", text: "je le dessine." });
  await settle();
  assert.match(thread(messages), /je le dessine\./);
  assert.ok(!thread(messages).includes("<iframe"), "the text keeps coming while it draws");

  finishDrawing();
  await drawn;
  stream.send({ type: "done" });
  stream.close();
  assert.equal(await reading, true);
  const done = thread(messages);
  assert.match(done, /<iframe[^>]*src="\/mockups\/mv-1"[^>]*sandbox=""/);
  assert.match(done, />Accueil v1</);
  assert.ok(!done.includes("Veqi dessine…"));
  assert.ok(done.indexOf("je le dessine.") < done.indexOf("<iframe"), "the text comes first in the reply");
});

const noConfirm = async (): Promise<ActionState> => ({});

test("the assistant page opens a project on its one conversation, empty and ready to type until its thread loads", () => {
  const state = assistantReducer(initialAssistantState, { type: "open", id: "assistant:snapnotes", slug: "snapnotes", title: "Snapnotes" });
  assert.equal(state.activeId, "assistant:snapnotes");
  const html = renderToStaticMarkup(<AssistantThread messages={state.conversations[0].messages} confirm={noConfirm} agent="Ada" />);
  assert.match(html, /Ada answers from this project’s state\./);
  assert.ok(!html.includes("<button"), "nothing to click before typing");
});

test("the project's thread loads before what the conversation holds already", () => {
  let state = assistantReducer(initialAssistantState, { type: "open", id: "assistant:snapnotes", slug: "snapnotes", title: "Snapnotes" });
  state = assistantReducer(state, { type: "ask", id: "assistant:snapnotes", userId: "u1", assistantId: "a1", text: "Typed before it loaded" });
  state = assistantReducer(state, { type: "loaded", id: "assistant:snapnotes", messages: [{ id: "h-1", role: "user", content: "From WhatsApp", proposals: [], status: "done" }, { id: "h-2", role: "assistant", content: "Noted.", proposals: [], status: "done" }] });
  assert.deepEqual(state.conversations[0].messages.map((message) => message.content), ["From WhatsApp", "Noted.", "Typed before it loaded", ""]);
  // Opening it again keeps it: one conversation per project.
  state = assistantReducer(state, { type: "open", id: "assistant:snapnotes", slug: "snapnotes", title: "Snapnotes" });
  assert.equal(state.conversations.length, 1);
});

test("the assistant page, the dock and the sheet share the same opening rule", () => {
  const provider = readFileSync(join(process.cwd(), "src/components/control/assistant-provider.tsx"), "utf8");
  assert.ok(provider.includes("const id = conversationId(slug);"), "the page's open lands on the project's one conversation");
  assert.ok(provider.includes("if (created) void streams.load(id, slug);"), "its thread loads the first time it opens");
  assert.ok(provider.includes("latestConversation(latest.current.conversations, slug)"), "the launcher lands on the target project's conversation");
  const page = readFileSync(join(process.cwd(), "src/app/(app)/projects/[slug]/assistant/page.tsx"), "utf8");
  assert.ok(page.includes("<OpenInAssistantDock"));
  assert.ok(!page.includes("AttentionBanner"), "the page shows no banner of its own");
});

const openingCard = (key: string, title: string): AttentionCard => ({
  key,
  category: "product_decision",
  missionNumber: 4,
  title,
  explanation: "Two features in one request.",
  decision: { id: key, kind: "split", options: [{ id: "split", label: "Split it" }] },
  merge: null,
  kind: "mobile",
  href: "/projects/snapnotes/missions/4",
});

test("Veqi's opening message counts the items, singular for one", () => {
  assert.equal(attentionSummary(1), "You have 1 thing waiting on you");
  assert.equal(attentionSummary(2), "You have 2 things waiting on you");
  assert.equal(attentionSummary(5), "You have 5 things waiting on you");
});

test("the opening message leads the thread, above its messages, with one card per item", () => {
  const messages = chatReducer(ask(), { type: "done" });
  const html = renderToStaticMarkup(<AssistantThread messages={messages} confirm={confirm} slug="snapnotes" attention={[openingCard("decision:a", "First"), openingCard("decision:b", "Second")]} />);
  assert.match(html, /<ol role="log"[^>]*><li data-message-role="assistant" data-proactive-message=""/);
  assert.ok(html.indexOf("You have 2 things waiting on you") <html.indexOf("How is it going?"));
  assert.equal((html.match(/data-attention-card=/g) ?? []).length, 2);
  // An empty conversation shows it in place of the help sentence; with no item, the help sentence as before.
  const empty = renderToStaticMarkup(<AssistantThread messages={[]} confirm={confirm} attention={[openingCard("decision:a", "First")]} />);
  assert.match(empty, /You have 1 thing waiting on you/);
  assert.ok(!empty.includes("answers from this project"));
  assert.match(renderToStaticMarkup(<AssistantThread messages={[]} confirm={confirm} attention={[]} />), /answers from this project’s state/);
});

test("the opening message is not a message of the conversation: only the owner's message is sent", () => {
  const messages = chatReducer(ask(), { type: "done" });
  const html = renderToStaticMarkup(<AssistantThread messages={messages} confirm={confirm} attention={[openingCard("decision:a", "First")]} />);
  assert.match(html, /You have 1 thing waiting on you/);
  const streams = readFileSync(join(process.cwd(), "src/components/control/assistant-conversations.ts"), "utf8");
  assert.ok(streams.includes("body: JSON.stringify({ project: conversation.slug, message: text, ...(pageItem ? { pageItem } : {}), ...(effort ? { effort } : {}), ...(projects ? { projects } : {}) })"));
  // The dock passes the items beside the messages, never into them.
  const dock = readFileSync(join(process.cwd(), "src/components/control/assistant-dock.tsx"), "utf8");
  assert.ok(dock.includes("messages={active.messages}"));
  assert.ok(!/chatReducer|dispatch\(/.test(dock));
});
