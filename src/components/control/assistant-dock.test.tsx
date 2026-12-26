import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { chatReducer, STARTER_QUESTIONS } from "./assistant-chat";
import { assistantReducer, initialAssistantState, latestConversation, type AssistantState } from "./assistant-conversations";
import { ATTENTION_ARRIVAL_CLASS, askProject, headerMood, launcherMood, AssistantDockView, autoStartProject, conversationTitle, defaultProjectSlug, noteAttentionArrival, projectOfPathname, toggleProjectSelection, type AssistantDockViewProps } from "./assistant-dock";
import { FOCUS_MAX_PROJECTS } from "@/lib/control-plane/veqi-focus-wire";
import type { AttentionCard } from "@/lib/control-plane/attention-card";
import type { AttentionActionHandlers } from "./attention-buttons";
import { JUMP_DOCK_OFFSET } from "./explore";

const projects = [
  { slug: "alpha", name: "Alpha" },
  { slug: "beta", name: "Beta" },
];
const seated = { available: true, agent: "Ada" } as const;

function stateOf(...slugs: string[]): AssistantState {
  return slugs.reduce((state, slug) => assistantReducer(state, { type: "open", id: `assistant:${slug}`, slug, title: slug }), initialAssistantState);
}

const noop = () => {};
function view(overrides: Partial<AssistantDockViewProps> = {}) {
  const state = stateOf("alpha", "beta");
  return renderToStaticMarkup(
    <AssistantDockView
      open
      conversations={state.conversations}
      activeId={state.activeId}
      projects={projects}
      seats={{ alpha: seated, beta: seated }}
      targetSlug="alpha"
      onTarget={noop}
      onActivate={noop}
      onClose={noop}
      onMinimize={noop}
      onOpen={noop}
      onSend={noop}
      confirm={async () => ({})}
      {...overrides}
    />,
  );
}

/** The conversation rows' opening tags, each with its tab button: `[row class, button tag]`. */
function rowsOf(html: string): [string, string][] {
  return [...html.matchAll(/<div data-conversation-row="" class="([^"]*)"><button([^>]*)>/g)].map((match) => [match[1], match[2]]);
}

function hasClass(classes: string, name: string): boolean {
  return new RegExp(`(?:^|\\s)${name.replace(/[[\]:]/g, "\\$&")}(?:\\s|$)`).test(classes);
}

test("from lg: a right side panel with a row per conversation, the active one selected, each closable", () => {
  const html = view();
  assert.match(html, /<aside[^>]*lg:sticky[^>]*lg:w-96/);
  assert.equal((html.match(/role="tab"/g) ?? []).length, 2);
  assert.equal(rowsOf(html).length, 2);
  assert.match(html, /role="tab"[^>]*aria-selected="false"/);
  assert.equal((html.match(/aria-label="Close"/g) ?? []).length, 2);
});

test("the active row uses accent-soft/accent-strong; inactive rows muted-foreground on the glass", () => {
  const rows = rowsOf(view());
  const active = rows.filter(([, button]) => button.includes('aria-selected="true"'));
  const inactive = rows.filter(([, button]) => button.includes('aria-selected="false"'));
  assert.equal(active.length, 1);
  assert.equal(inactive.length, 1);
  for (const [classes] of active) {
    assert.ok(hasClass(classes, "bg-accent-soft") && hasClass(classes, "text-accent-strong"), classes);
    assert.ok(!hasClass(classes, "text-muted-foreground") && !hasClass(classes, "bg-surface"), classes);
  }
  for (const [classes] of inactive) {
    assert.ok(hasClass(classes, "bg-transparent") && hasClass(classes, "text-muted-foreground"), classes);
    assert.ok(!hasClass(classes, "bg-accent-soft") && !hasClass(classes, "text-accent-strong"), classes);
  }
});

test("every row shows a surface-alt background on hover and keyboard focus, active or not", () => {
  const html = view();
  for (const [classes, button] of rowsOf(html)) {
    assert.ok(hasClass(classes, "rounded-lg") && hasClass(classes, "min-w-0"), classes);
    assert.ok(hasClass(classes, "hover:bg-surface-alt"), classes);
    assert.ok(hasClass(classes, "has-[:focus-visible]:bg-surface-alt") && hasClass(classes, "has-[:focus-visible]:ring-2"), classes);
    assert.match(button, /class="[^"]*(?<![\w:-])focus-visible:bg-surface-alt(?![\w-])/);
  }
});

test("a row's title stays on one line, truncated with an ellipsis; the project is a separate xs label", () => {
  const long = "Why is the release blocked on the pricing page migration that started last week ".repeat(3).trim();
  const state = stateOf("alpha", "beta");
  const messages = chatReducer([], { type: "ask", userId: "u", assistantId: "a", text: long });
  const html = view({ conversations: [{ ...state.conversations[0], messages }, state.conversations[1]], activeId: "assistant:alpha" });
  const escaped = conversationTitle({ messages }).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(html, new RegExp(`<button[^>]*role="tab"[^>]*class="[^"]*min-w-0[^"]*"><span class="min-w-0 flex-1 truncate text-sm font-medium">${escaped}</span>`));
  const list = html.slice(html.indexOf('<div role="tablist"'), html.indexOf("data-assistant-scroll"));
  assert.ok(!/whitespace-normal|break-words|line-clamp/.test(list), "nothing in the list lets a title wrap");
  assert.match(html, /<span class="max-w-24 shrink-0 truncate text-xs text-muted-foreground">Alpha<\/span>/);
});

test("the conversation list is capped in height and scrolls by itself", () => {
  const html = view();
  const list = html.match(/<div role="tablist"[^>]*>/)?.[0] ?? "";
  for (const name of ["max-h-36", "overflow-y-auto", "shrink-0", "flex-col"]) {
    assert.match(list, new RegExp(`class="[^"]*(?<![\\w:-])${name}(?![\\w-])`), name);
  }
  assert.match(list, /aria-orientation="vertical"/);
  // The same list shows on every width: no desktop-only or mobile-only variant.
  assert.ok(!/(?<![\w:-])(hidden|lg:flex|lg:hidden)(?![\w-])/.test(list.match(/class="([^"]*)"/)?.[1] ?? ""));
});

test("a row without messages is Untitled; the project labels it only across projects", () => {
  const html = view();
  assert.match(html, /aria-label="Alpha · Untitled"/);
  assert.match(html, /aria-label="Beta · Untitled"/);
  const single = view({ conversations: stateOf("alpha").conversations, activeId: "assistant:alpha" });
  assert.match(single, /role="tab"[^>]*aria-label="Untitled"[^>]*><span[^>]*>Untitled<\/span><\/button>/);
  assert.ok(!single.includes("Alpha · Untitled"));
});

test("a row opens its project's conversation, and there is no New conversation: a project has one thread", () => {
  const source = readFileSync(join(process.cwd(), "src/components/control/assistant-dock.tsx"), "utf8");
  assert.ok(source.includes("onClick={() => onActivate(conversation.id)}"));
  assert.ok(source.includes("onClick={() => onClose(conversation.id)}"));
  assert.ok(!source.includes("New conversation"));
  // What onActivate does: the clicked conversation becomes the one shown, the others untouched.
  let state = stateOf("alpha", "beta");
  state = assistantReducer(state, { type: "activate", id: "assistant:alpha" });
  const html = view({ conversations: state.conversations, activeId: state.activeId });
  assert.match(html, /role="tab" aria-selected="true" aria-label="Alpha · Untitled"/);
  assert.match(html, /role="tab" aria-selected="false" aria-label="Beta · Untitled"/);
});

const seatedLine = { available: true, agent: "Ada", modelLine: "Anthropic · Claude Sonnet" } as const;

/** The header row's markup: from its h-12 container to the start of the conversation selector or the scroller. */
function headerOf(html: string): string {
  const start = html.indexOf('<div class="flex h-12');
  const end = html.search(/<div role="tablist"|<div data-assistant-scroll/);
  assert.ok(start > -1 && end > start);
  return html.slice(start, end);
}

test("the header is one h-12 row: identity, project pill, then the Minimise icon button", () => {
  const header = headerOf(view({ seats: { alpha: seatedLine, beta: seatedLine } }));
  const identity = header.indexOf("<h2");
  const pill = header.indexOf("<select");
  const group = header.indexOf('aria-label="Minimise Veqi"');
  assert.ok(identity > -1 && pill > identity && group > pill);
  assert.match(header, /<h2[^>]*>Veqi<\/h2>/);
  assert.match(header, /<select aria-label="Project"[^>]*appearance-none[^>]*text-base[^>]*sm:text-xs/);
  assert.match(header, /<button[^>]*aria-label="Minimise Veqi"[^>]*pointer-coarse:min-h-11 pointer-coarse:min-w-11/);
  assert.equal((header.match(/<button[^>]*>\s*<svg/g) ?? []).length, 1);
  assert.ok(!header.includes(">+<") && !header.includes(">—<"));
  assert.match(header, /data-veqi-badge=""[^>]*>V</);
  assert.doesNotMatch(header, /data-veqi-face/);
});

test("seated at rest: only the text badge and the Veqi title, with no status dot and no seat line", () => {
  for (const targetSlug of ["alpha", "beta"]) {
    const header = headerOf(view({ targetSlug, seats: { alpha: seatedLine, beta: seatedLine } }));
    assert.match(header, /data-veqi-badge=""/);
    assert.match(header, /<h2[^>]*>Veqi<\/h2>/);
    assert.ok(!/<h2[^>]*>\s*<a/.test(header), "the title is not a link");
    assert.ok(!header.includes("bg-success"));
    assert.ok(!header.includes('data-status="seated"'));
    assert.ok(!header.includes("data-badge"));
    assert.ok(!header.includes("Anthropic · Claude Sonnet"));
    assert.ok(!header.includes("/agents/assistant"));
    assert.ok(!/<a\s/.test(header));
    assert.ok(!header.includes("animate-pulse-dot"));
    assert.ok(!header.includes("Not seated"));
    assert.doesNotMatch(header, /<span[^>]*data-veqi-mood="[^"]*"[^>]*opacity-50/);
    assert.match(header, /data-veqi-mood="idle"/);
  }
});

test("streaming: Veqi in the header thinks, with the violet arc around it", () => {
  const state = stateOf("alpha");
  const header = headerOf(view({ conversations: [{ ...state.conversations[0], status: "streaming" }], activeId: "assistant:alpha" }));
  assert.match(header, /data-veqi-mood="thinking"/);
  assert.match(header, /data-veqi-ring="thinking"/);
  assert.ok(!header.includes("bg-success"));
});

test("the header's Veqi rests while unseated, thinks while streaming, else wants attention while items wait", () => {
  assert.equal(headerMood(false, true, [1]), "idle");
  assert.equal(headerMood(true, true, [1]), "thinking");
  assert.equal(headerMood(true, false, [1]), "attention");
  assert.equal(headerMood(true, false, []), "idle");
  assert.equal(headerMood(true, false, undefined), "idle");
});

test("unseated: a dimmed portrait without badge and a Not seated pill; the notice stays in the body", () => {
  const html = view({ seats: { alpha: { available: false, reason: "No agent seated" }, beta: seated }, activeId: "assistant:alpha" });
  const header = headerOf(html);
  assert.match(header, /<span[^>]*data-veqi-mood="idle"[^>]*opacity-50/);
  assert.ok(!header.includes("data-veqi-ring"));
  assert.ok(!header.includes("data-badge"));
  assert.match(header, /bg-warning-soft[^>]*text-warning-strong[^>]*>Not seated</);
  assert.ok(!header.includes("/agents/assistant"));
  assert.match(html, /Veqi’s seat is not filled\./);
});

test("without a target project the pill is disabled; Minimise stays enabled", () => {
  const header = headerOf(view({ conversations: [], activeId: null, projects: [], targetSlug: undefined }));
  assert.match(header, /<select[^>]*disabled/);
  assert.ok(!/<button[^>]*aria-label="Minimise Veqi"[^>]*\sdisabled=""/.test(header));
  assert.ok(!/<button[^>]*\sdisabled=""[^>]*aria-label="Minimise Veqi"/.test(header));
});

test("with no conversation yet the scroller shows no start button: the dock opens one by itself", () => {
  const html = view({ conversations: [], activeId: null });
  const scroll = html.slice(html.indexOf("data-assistant-scroll"));
  // The scroller is a flex column and the wrapper fills it, so it centres in the whole body.
  assert.match(scroll.slice(0, scroll.indexOf(">")), /class="[^"]*\bflex\b[^"]*\bflex-col\b/);
  assert.match(scroll, /<div class="flex min-h-full flex-1 flex-col items-center justify-center/);
  assert.ok(!scroll.includes("<button"), "no button in the body");
  assert.ok(!html.includes("Nouvelle conversation sur"));
  assert.ok(!html.includes("Pas encore de conversation"));
  assert.ok(!html.includes("No conversation yet"));
});

test("without any project the body says so, with no start button", () => {
  const html = view({ conversations: [], activeId: null, projects: [], targetSlug: undefined });
  const scroll = html.slice(html.indexOf("data-assistant-scroll"));
  assert.match(scroll, /Pas encore de projet/);
  assert.ok(!scroll.includes("<button"));
});

test("autoStartProject: the target project while the dock shows with no conversation, else none", () => {
  const seats = { alpha: seated, beta: seated };
  const base = { open: true, conversations: [], targetSlug: "alpha", projects, seats };
  assert.deepEqual(autoStartProject(base), { slug: "alpha", name: "Alpha" });
  assert.deepEqual(autoStartProject({ ...base, targetSlug: "beta" }), { slug: "beta", name: "Beta" });
  // Another project's conversations do not count: the target project still has none.
  assert.deepEqual(autoStartProject({ ...base, conversations: stateOf("beta").conversations }), { slug: "alpha", name: "Alpha" });
  // Minimised, with a conversation on the target already, without a target or on an empty seat: nothing starts.
  assert.equal(autoStartProject({ ...base, open: false }), undefined);
  assert.equal(autoStartProject({ ...base, conversations: stateOf("alpha").conversations }), undefined);
  assert.equal(autoStartProject({ ...base, targetSlug: "beta", conversations: stateOf("alpha", "beta").conversations }), undefined);
  assert.equal(autoStartProject({ ...base, targetSlug: undefined }), undefined);
  assert.equal(autoStartProject({ ...base, seats: { alpha: { available: false, reason: "No agent seated" } } }), undefined);
});

test("askProject: a question from the header's search goes to the target project, unless its seat is empty (Mission #302)", () => {
  const seats = { alpha: seated, beta: seated };
  const base = { targetSlug: "alpha", projects, seats };
  assert.deepEqual(askProject(base), { slug: "alpha", name: "Alpha" });
  assert.deepEqual(askProject({ ...base, targetSlug: "beta" }), { slug: "beta", name: "Beta" });
  assert.equal(askProject({ ...base, targetSlug: undefined }), undefined, "no project: the dock only opens");
  assert.equal(askProject({ ...base, seats: { alpha: { available: false, reason: "No agent seated" } } }), undefined, "an empty seat: the unseated notice shows");
});

test("a question from the header is sent in the target project's conversation, and no empty one starts beside it", () => {
  const dock = readFileSync(join(process.cwd(), "src/components/control/assistant-dock.tsx"), "utf8");
  assert.ok(dock.includes("if (project) open(project.slug, project.name, pendingAsk.text);"));
  assert.ok(dock.includes("autoStartProject({ open: dockOpen && !pendingAsk,"));
  const provider = readFileSync(join(process.cwd(), "src/components/control/assistant-provider.tsx"), "utf8");
  // The streams only send to a conversation they have observed: the first message waits for the state to hold it.
  assert.match(provider, /if \(message\) queued\.current\.set\(id, message\);/);
  assert.match(provider, /streams\.observe\(state\);\s*for \(const \[id, text\] of queued\.current\)/);
  assert.match(provider, /const question = text\.trim\(\);\s*if \(!question\) return;/, "a blank question opens nothing");
});

test("the dock's launcher opens on the latest conversation and an empty dock starts one, on desktop and mobile alike", () => {
  const source = readFileSync(join(process.cwd(), "src/components/control/assistant-dock.tsx"), "utf8");
  assert.ok(source.includes("onOpen={() => openDockWithVoice(targetSlug)}"));
  assert.match(source, /useEffect\(\(\) => \{\s*if \(autoStart\) open\(autoStart\.slug, autoStart\.name\);/);
});

test("the avatar launcher opens Veqi in voice mode: the voice button starts the call once, other entry points do not", () => {
  const provider = readFileSync(join(process.cwd(), "src/components/control/assistant-provider.tsx"), "utf8");
  const button = readFileSync(join(process.cwd(), "src/components/speech/VeqiVoiceButton.tsx"), "utf8");
  const dock = readFileSync(join(process.cwd(), "src/components/control/assistant-dock.tsx"), "utf8");
  // Only the launcher asks for voice; the project picker and notifications keep the text view.
  assert.match(provider, /openDock\(slug\);\s*setVoiceLaunch\(true\);/);
  assert.equal(dock.match(/openDockWithVoice\(/g)?.length, 1);
  // The request is taken before the call starts, so it fires once, and a minimised dock drops it.
  assert.match(button, /if \(!launch\.pending\) return;\s*launch\.take\(\);\s*if \(voice\.state === "idle"\) void voice\.start\(\);/);
  assert.match(provider, /if \(!next\) setVoiceLaunch\(false\);/);
  // Audio only: no keyboard control hides the call view.
  assert.ok(!button.includes("onKeyboard"));
});

test("the launcher's dock renders the conversation with the latest question, thread and composer", () => {
  let state = stateOf("alpha", "beta");
  state = assistantReducer(state, { type: "ask", id: "assistant:alpha", userId: "u1", assistantId: "a1", text: "Latest question" });
  // What openDock does: activate the latest conversation.
  const latest = latestConversation(state.conversations);
  assert.ok(latest);
  assert.equal(latest.id, "assistant:alpha");
  state = assistantReducer(state, { type: "activate", id: latest.id });
  const html = view({ conversations: state.conversations, activeId: state.activeId });
  assert.match(html, /role="tab" aria-selected="true" aria-label="Alpha · Latest question"/);
  assert.match(html, /Latest question<\/p>/);
  assert.match(html, /<footer[\s\S]*Parler avec Veqi/);
});

test("the launcher opens the target project's latest conversation, not another project's more recent one", () => {
  let state = stateOf("alpha", "beta");
  state = assistantReducer(state, { type: "open", id: "assistant:alpha:2", slug: "alpha", title: "Alpha" });
  state = assistantReducer(state, { type: "ask", id: "assistant:alpha:2", userId: "u1", assistantId: "a1", text: "Alpha question" });
  state = assistantReducer(state, { type: "ask", id: "assistant:beta", userId: "u2", assistantId: "a2", text: "Beta question" });
  // What openDock("alpha") does: activate alpha's latest, though beta's is more recent.
  const latest = latestConversation(state.conversations, "alpha");
  assert.equal(latest?.id, "assistant:alpha:2");
  state = assistantReducer(state, { type: "activate", id: "assistant:alpha:2" });
  const html = view({ conversations: state.conversations, activeId: state.activeId, targetSlug: "alpha" });
  assert.match(html, /role="tab" aria-selected="true" aria-label="Alpha · Alpha question"/);
  // A project with no conversation yet has none to activate: the dock starts its empty one.
  assert.equal(latestConversation(state.conversations, "gamma"), undefined);
});

test("the footer is audio only: a voice button after the scrolling thread, no text field", () => {
  const html = view();
  const scroll = html.indexOf("data-assistant-scroll");
  const footer = html.indexOf('<footer class="shrink-0 border-t');
  assert.ok(scroll > -1 && footer > scroll, "the footer sits after the scrolling element");
  assert.match(html, /<footer[^>]*safe-area-inset-bottom/);
  assert.match(html.slice(footer), /aria-label="Parler avec Veqi"/);
  assert.ok(!html.includes("<textarea"));
  assert.ok(!html.includes("Message Veqi"));
  assert.ok(!html.includes('aria-label="Send"'));
  assert.ok(!html.includes('aria-label="Keyboard"'));
});

test("the help sentence appears only while the conversation is empty", () => {
  assert.match(view(), /Ada answers from this project’s state/);
  const messages = chatReducer([], { type: "ask", userId: "u", assistantId: "a", text: "Hi" });
  const state = stateOf("alpha");
  const html = view({ conversations: [{ ...state.conversations[0], messages }], activeId: "assistant:alpha" });
  assert.ok(!html.includes("answers from this project"));
  assert.match(html, /bg-accent-soft [^"]*text-foreground/);
});

test("below lg: a sheet under the 48 px header with the same conversation list", () => {
  const html = view();
  assert.match(html, /<aside[^>]*fixed inset-x-0 bottom-0 top-12/);
  assert.ok(!html.includes('<select aria-label="Conversation"'));
  assert.match(html, /<div role="tablist" aria-label="Conversations"/);
});

test("minimised, only a launcher shows", () => {
  const html = view({ open: false });
  assert.match(html, /data-assistant-launcher/);
  assert.ok(!html.includes("<aside"));
});

test("the launcher is the Ask Veqi pill: Veqi's face and its label, fixed at the bottom right", () => {
  const html = view({ open: false });
  const open = html.match(/^<button[^>]*>/)?.[0] ?? "";
  assert.match(open, /aria-label="Open Veqi"/);
  for (const name of ["fixed", "bottom-20", "right-6", "z-\\[19\\]", "rounded-full", "bg-navy", "shadow-lg"]) {
    assert.match(open, new RegExp(`class="[^"]*(?<![\\w:-])${name}(?![\\w-])`), name);
  }
  assert.match(open, /data-veqi-mood="idle"/);
  assert.match(html, /data-veqi-badge=""[^>]*class="[^"]*rounded-full[^"]*bg-accent-soft[^"]*"[^>]*>V</);
  assert.doesNotMatch(html, /data-veqi-face=""/);
  assert.match(html, />Ask Veqi<\/button>$/);
  assert.doesNotMatch(html, /assistant-mascot/);
});

test("the launcher's Veqi thinks while a conversation streams, else wants attention while items wait, else rests", () => {
  const streaming = [{ status: "streaming" }] as unknown as Parameters<typeof launcherMood>[0];
  const idle = [{ status: "idle" }] as unknown as Parameters<typeof launcherMood>[0];
  assert.equal(launcherMood(streaming, [1]), "thinking");
  assert.equal(launcherMood(idle, [1]), "attention");
  assert.equal(launcherMood(idle, []), "idle");
  assert.equal(launcherMood([], undefined), "idle");
});

test("the launcher shows a pointer cursor on hover, as it is clickable", () => {
  const open = view({ open: false }).match(/^<button[^>]*>/)?.[0] ?? "";
  assert.match(open, /class="[^"]*(?<![\w:-])cursor-pointer(?![\w-])/);
});

test("a tab shows the first question as its title", () => {
  const state = stateOf("alpha");
  const messages = chatReducer([], { type: "ask", userId: "u", assistantId: "a", text: "What is blocked?" });
  assert.equal(conversationTitle({ messages }), "What is blocked?");
  const html = view({ conversations: [{ ...state.conversations[0], messages }], activeId: "assistant:alpha" });
  assert.match(html, />What is blocked\?<\/span><\/button>/);
});

test("the project selector lists the projects and defaults to the target", () => {
  const html = view({ targetSlug: "beta" });
  assert.match(html, /<select aria-label="Project"[^>]*>[\s\S]*<option value="alpha">Alpha<\/option><option value="beta" selected="">Beta<\/option>/);
});

test("the project is deduced from the pathname like the navigation does", () => {
  assert.equal(projectOfPathname("/projects/beta/missions", projects)?.slug, "beta");
  assert.equal(projectOfPathname("/projects/beta", projects)?.slug, "beta");
  assert.equal(projectOfPathname("/projects/betamax", projects), undefined);
  assert.equal(projectOfPathname("/missions", projects), undefined);
});

test("switching, closing and opening another project leave the other conversations intact", () => {
  let state = stateOf("alpha", "beta");
  state = assistantReducer(state, { type: "ask", id: "assistant:alpha", userId: "u", assistantId: "a", text: "Hi" });
  state = assistantReducer(state, { type: "activate", id: "assistant:alpha" });
  assert.equal(state.activeId, "assistant:alpha");
  state = assistantReducer(state, { type: "open", id: "assistant:gamma", slug: "gamma", title: "Gamma" });
  assert.equal(state.activeId, "assistant:gamma");
  assert.equal(state.conversations.find((c) => c.slug === "alpha")?.messages.length, 2);
  state = assistantReducer(state, { type: "close", id: "assistant:gamma" });
  assert.deepEqual(
    state.conversations.map((c) => c.slug),
    ["alpha", "beta"],
  );
});

test("a new conversation on a project that has one adds a second, leaving the first intact", () => {
  let state = stateOf("alpha");
  state = assistantReducer(state, { type: "ask", id: "assistant:alpha", userId: "u", assistantId: "a", text: "Hi" });
  state = assistantReducer(state, { type: "open", id: "assistant:alpha:1", slug: "alpha", title: "Alpha" });
  assert.equal(state.conversations.length, 2);
  assert.equal(state.activeId, "assistant:alpha:1");
  assert.equal(state.conversations[0].messages.length, 2);
  assert.equal(state.conversations[1].messages.length, 0);
});

test("visiting the assistant page opens the project's existing conversation again without resetting it", () => {
  let state = stateOf("alpha", "beta");
  state = assistantReducer(state, { type: "ask", id: "assistant:alpha", userId: "u", assistantId: "a", text: "Hi" });
  state = assistantReducer(state, { type: "open", id: "assistant:alpha", slug: "alpha", title: "Alpha" });
  assert.equal(state.activeId, "assistant:alpha");
  assert.equal(state.conversations.length, 2);
  assert.equal(state.conversations[0].messages.length, 2);
});

test("with the seat empty the dock shows the unseated state, with the reason", () => {
  const html = view({ seats: { alpha: { available: false, reason: "No agent seated" }, beta: seated } , activeId: "assistant:alpha" });
  assert.match(html, /Veqi’s seat is not filled\./);
  assert.match(html, /No agent seated/);
  assert.ok(!html.includes("Message Veqi"));
});

test("the composer shows Veqi Focus's project selector button, with no project picked even on a project's page", () => {
  const html = view({ targetSlug: "alpha" });
  assert.equal((html.match(/aria-label="Bring projects into the conversation"/g) ?? []).length, 1);
  assert.ok(!html.includes('type="checkbox"'));
});

test("the dock reuses Focus's ContextPicker and its FOCUS_MAX_PROJECTS cap, and sends the picked projects, not the pathname's", () => {
  const source = readFileSync(join(process.cwd(), "src/components/control/assistant-dock.tsx"), "utf8");
  assert.match(source, /import \{ ContextPicker \} from "\.\/veqi-focus"/);
  assert.match(source, /slice\(0, FOCUS_MAX_PROJECTS\)/);
  assert.match(source, /useState<string\[\] \| null>\(null\)/);
  assert.match(source, /projects: selectedProjects/);
});

test("toggling in the dock's selector adds and removes projects, several at once, up to the Focus cap", () => {
  let selected: string[] = [];
  selected = toggleProjectSelection(selected, "alpha");
  selected = toggleProjectSelection(selected, "beta");
  assert.deepEqual(selected, ["alpha", "beta"]);
  assert.deepEqual(toggleProjectSelection(selected, "alpha"), ["beta"]);
  const full = Array.from({ length: FOCUS_MAX_PROJECTS }, (_, index) => `p${index}`);
  assert.deepEqual(toggleProjectSelection(full, "extra"), full);
});

test("deselecting the last project leaves an empty selection, sent as no projects, like Focus", () => {
  assert.deepEqual(toggleProjectSelection(["alpha"], "alpha"), []);
  const source = readFileSync(join(process.cwd(), "src/components/control/assistant-dock.tsx"), "utf8");
  // The picked list lives in the dock's state (not the picker's popover), so it persists across opening and closing the selector.
  assert.match(source, /const \[pickedProjects, setPickedProjects\] = useState/);
  assert.match(source, /pickedProjects \?\? \(defaultProjectSlug \? \[defaultProjectSlug\] : \[\]\)/);
  assert.match(source, /setPickedProjects\(toggleProjectSelection\(selectedProjects, slug\)\)/);
});

test("outside a project's pages the selector starts on KRN; on a project's page, or without KRN, on nothing", () => {
  const withKrn = [...projects, { slug: "kairen", name: "Kairen" }];
  assert.equal(defaultProjectSlug({ current: undefined, projects: withKrn }), "kairen");
  assert.equal(defaultProjectSlug({ current: projects[0], projects: withKrn }), undefined);
  assert.equal(defaultProjectSlug({ current: undefined, projects }), undefined);
});

test("the dock passes the default only off project pages, and a hand pick replaces it", () => {
  const source = readFileSync(join(process.cwd(), "src/components/control/assistant-dock.tsx"), "utf8");
  assert.match(source, /defaultProjectSlug=\{defaultProjectSlug\(\{ current, projects \}\)\}/);
  assert.match(source, /pickedProjects \?\? \(defaultProjectSlug \? \[defaultProjectSlug\] : \[\]\)/);
  assert.match(source, /setPickedProjects\(/);
});

test("with KRN as the default, the view renders and offers the selector", () => {
  const html = view({ defaultProjectSlug: "alpha" });
  assert.equal((html.match(/aria-label="Bring projects into the conversation"/g) ?? []).length, 1);
});

test("the dock's thread renders an attention card's buttons with attentionActions, and only its page link without them", () => {
  const card: AttentionCard = {
    key: "decision:d1",
    category: "product_decision",
    missionNumber: 4,
    title: "Split the export?",
    explanation: "Two features in one request.",
    decision: { id: "d1", kind: "split", options: [{ id: "split", label: "Split it" }] },
    merge: null,
    kind: "mobile",
    href: "/projects/alpha/missions/4",
  };
  let messages = chatReducer([], { type: "ask", userId: "u", assistantId: "a", text: "What waits for me?" });
  messages = chatReducer(messages, { type: "proposal", proposal: { kind: "attention", card } });
  messages = chatReducer(messages, { type: "done" });
  const conversations = [{ ...stateOf("alpha").conversations[0], messages }];
  const actions: AttentionActionHandlers = { answerDecision: async () => ({ ok: true }), executeMerge: async () => ({ ok: true }) };
  const wired = view({ conversations, activeId: "assistant:alpha", attentionActions: actions });
  assert.match(wired, /data-attention-card="decision:d1"/);
  assert.match(wired, />Mission #4</);
  assert.match(wired, /<button[^>]*value="split"[^>]*>Split it<\/button>/);
  const unwired = view({ conversations, activeId: "assistant:alpha" });
  assert.match(unwired, /data-attention-card="decision:d1"/);
  assert.ok(!unwired.includes(">Split it</button>"));
});

const waiting: AttentionCard[] = [
  {
    key: "decision:d1",
    category: "product_decision",
    missionNumber: 4,
    title: "Split the export?",
    explanation: "Two features in one request.",
    decision: { id: "d1", kind: "split", options: [{ id: "split", label: "Split it" }] },
    merge: null,
    kind: "mobile",
    href: "/projects/alpha/missions/4",
  },
  {
    key: "merge:m2",
    category: "merge_approval",
    missionNumber: 7,
    title: "Merge PR #12: Export",
    explanation: "Its checks passed.",
    decision: null,
    merge: { missionId: "m2", prNumber: 12, kind: "merge", simulated: false },
    kind: "mobile",
    href: "/projects/alpha/merge-queue",
  },
];
const wiredActions: AttentionActionHandlers = { answerDecision: async () => ({ ok: true }), executeMerge: async () => ({ ok: true }) };

test("Veqi's opening message comes first in the conversation: the count, then one action card per item", () => {
  const html = view({ activeId: "assistant:alpha", attention: { alpha: waiting, beta: [] }, attentionActions: wiredActions });
  assert.match(html, /<li data-message-role="assistant" data-proactive-message=""/);
  assert.match(html, /<p>You have 2 things waiting on you<\/p>/);
  // The first message of the log, inside the scrolling thread.
  assert.match(html, /<ol role="log"[^>]*><li data-message-role="assistant" data-proactive-message=""/);
  assert.ok(html.indexOf("data-assistant-scroll") < html.indexOf("data-proactive-message"));
  assert.equal((html.match(/data-attention-card=/g) ?? []).length, 2);
  // The same card as show_attention_item: category, mission, title, explanation and its buttons.
  assert.match(html, /data-attention-card="decision:d1".*>Product decision<.*>Mission #4<.*>Split the export\?<.*>Two features in one request\.<.*<button[^>]*value="split"[^>]*>Split it<\/button>/);
  assert.match(html, /data-attention-card="merge:m2".*>Merge approval<.*>Mission #7<.*>Merge PR #12: Export<.*>Its checks passed\.</);
  // Instead of the empty conversation's help sentence.
  assert.ok(!html.includes("answers from this project"));
});

test("one item: the opening message is singular", () => {
  const html = view({ activeId: "assistant:alpha", attention: { alpha: [waiting[0]] } });
  assert.match(html, /<p>You have 1 thing waiting on you<\/p>/);
  assert.equal((html.match(/data-attention-card=/g) ?? []).length, 1);
});

test("no item, or no attention data (ren-attention-cards off): no opening message, the conversation opens as before", () => {
  for (const html of [view({ activeId: "assistant:alpha", attention: { alpha: [], beta: [] } }), view({ activeId: "assistant:alpha", attention: {} }), view({ activeId: "assistant:alpha" })]) {
    assert.ok(!html.includes("data-proactive-message"));
    assert.ok(!html.includes("waiting on you"));
    assert.match(html, /Ada answers from this project’s state/);
  }
});

test("the 'Waiting on you' banner no longer renders, and no French copy is left", () => {
  for (const html of [view({ attention: { alpha: waiting } }), view({ conversations: [], activeId: null, attention: { alpha: waiting } })]) {
    assert.ok(!html.includes("data-attention-banner"));
    assert.ok(!html.includes("Waiting on you"));
    assert.ok(!html.includes("En attente de vous"));
    assert.ok(!html.includes("en attente"));
    assert.ok(!html.includes("data-attention-row"));
  }
});

test("the opening message is about the conversation shown, the selected project's before any", () => {
  const attention = { alpha: waiting, beta: [waiting[0]] };
  assert.match(view({ targetSlug: "beta", activeId: "assistant:beta", attention }), /You have 1 thing waiting on you/);
  assert.match(view({ targetSlug: "alpha", activeId: "assistant:alpha", attention }), /You have 2 things waiting on you/);
  // No conversation and no seat: the selected project's items still show.
  assert.match(view({ targetSlug: "beta", conversations: [], activeId: null, seats: {}, attention }), /You have 1 thing waiting on you/);
});

test("the opening message shows when the Assistant seat is empty, beside the unseated notice", () => {
  const unseated = { available: false, reason: "No agent seated" } as const;
  const html = view({ seats: { alpha: unseated, beta: unseated }, activeId: "assistant:alpha", attention: { alpha: waiting } });
  assert.match(html, /data-proactive-message=""/);
  assert.match(html, /No agent seated/);
  const empty = view({ conversations: [], activeId: null, seats: { alpha: unseated }, attention: { alpha: waiting } });
  assert.match(empty, /data-proactive-message=""/);
  const noSeats = view({ seats: {}, activeId: "assistant:alpha", attention: { alpha: waiting } });
  assert.match(noSeats, /data-proactive-message=""/);
});

test("switching the dock's project lands on that project's latest conversation, so the opening message follows it", () => {
  const dock = readFileSync(join(process.cwd(), "src/components/control/assistant-dock.tsx"), "utf8");
  assert.match(dock, /onTarget=\{\(slug\) => \{\s*setPicked\(\{ pathname, slug \}\);[\s\S]*?openDock\(slug\);/);
});

test("the shell leaves the bell, its panel, read state and push wiring as they were", () => {
  const layout = readFileSync(join(process.cwd(), "src/app/(app)/layout.tsx"), "utf8");
  assert.ok(!layout.includes("attentionCardAction"));
  // One set of props for the mobile header's bell and the desktop sidebar's.
  assert.match(layout, /notifications,\s+unread,\s+markReadAction: markNotificationReadAction,\s+markAllReadAction: markAllNotificationsReadAction,/);
  assert.ok(layout.includes("push: { publicKey: loadPushPublicKey(), subscribeAction: subscribePushAction, hasSubscriptionAction: hasPushSubscriptionAction, unsubscribeAction: unsubscribePushAction }"));
  assert.ok(layout.includes("<NotificationCenter {...notificationCenter} />") && layout.includes('<NotificationCenter {...notificationCenter} align="start" />'));
});

test("a new attention key animates the launcher once; the same key never again, even after it leaves and returns", () => {
  const seen = new Map<string, Set<string>>();
  assert.equal(noteAttentionArrival(seen, "alpha", [], false), false);
  assert.equal(noteAttentionArrival(seen, "alpha", ["decision:d1"], false), true);
  assert.equal(noteAttentionArrival(seen, "alpha", ["decision:d1"], false), false);
  assert.equal(noteAttentionArrival(seen, "alpha", [], false), false);
  assert.equal(noteAttentionArrival(seen, "alpha", ["decision:d1"], false), false);
  assert.equal(noteAttentionArrival(seen, "alpha", ["decision:d1", "merge:m2"], false), true);
  assert.equal(noteAttentionArrival(seen, "alpha", ["merge:m2", "decision:d1"], false), false);
});

test("each project keeps its own seen keys, so switching project animates only for keys new to it", () => {
  const seen = new Map<string, Set<string>>();
  assert.equal(noteAttentionArrival(seen, "alpha", ["decision:d1"], false), true);
  assert.equal(noteAttentionArrival(seen, "beta", ["decision:d1"], false), true);
  assert.equal(noteAttentionArrival(seen, "alpha", ["decision:d1"], false), false);
  assert.equal(noteAttentionArrival(seen, "beta", ["decision:d1"], false), false);
});

test("reduced motion: no animation, but the key counts as seen so none plays later", () => {
  const seen = new Map<string, Set<string>>();
  assert.equal(noteAttentionArrival(seen, "alpha", ["decision:d1"], true), false);
  assert.ok(seen.get("alpha")?.has("decision:d1"));
  assert.equal(noteAttentionArrival(seen, "alpha", ["decision:d1"], false), false);
});

test("the launcher renders without the arrival class; the class is one-shot and off under reduced motion", () => {
  const html = view({ open: false, attention: { alpha: waiting } });
  assert.match(html, /data-assistant-launcher=""/);
  assert.ok(!html.includes(ATTENTION_ARRIVAL_CLASS));
  const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
  const rule = css.match(/\.animate-attention-arrival \{\s*animation: ([^;]+);/)?.[1] ?? "";
  assert.match(rule, /^attention-arrival [\d.]+s .* 1$/);
  assert.ok(!rule.includes("infinite"));
  assert.match(css, /prefers-reduced-motion: reduce\)[\s\S]*\.animate-attention-arrival \{\s*animation: none;/);
  // Distinct from the streaming WorkingDot's looping pulse.
  assert.match(css, /\.animate-pulse-dot \{\s*animation: pulse-dot 2s ease-in-out infinite;/);
});

test("the dock is an ink panel, like the sidebar, on the desktop panel and the mobile sheet alike", () => {
  const aside = view().match(/<aside[^>]*>/)?.[0] ?? "";
  assert.match(aside, /class="theme-ink [^"]*fixed inset-x-0 bottom-0 top-12[^"]*lg:sticky/);
  assert.ok(!/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i.test(readFileSync(join(process.cwd(), "src/components/control/assistant-dock.tsx"), "utf8")), "no hardcoded color");
});

test("an empty conversation lists the starter questions, with the lead-in, in a rounded-xl list of rows", () => {
  const html = view();
  const scroll = html.slice(html.indexOf("data-assistant-scroll"), html.indexOf("<footer"));
  assert.match(scroll, /Ask Veqi anything about this project/);
  assert.match(scroll, /data-starter-questions=""/);
  assert.match(scroll, /<ul aria-labelledby="assistant-starters-label" class="[^"]*rounded-xl/);
  for (const { question } of STARTER_QUESTIONS) assert.ok(scroll.includes(`>${question}<`), question);
  const rows = [...scroll.matchAll(/<button type="button" class="([^"]*)"/g)].map((match) => match[1]);
  assert.equal(rows.length, STARTER_QUESTIONS.length);
  for (const classes of rows) for (const name of ["flex", "items-center", "rounded-lg", "hover:bg-surface-alt", "focus-visible:outline-accent", "pointer-coarse:min-h-11"]) assert.ok(hasClass(classes, name), name);
  // The voice bar stays below, usable.
  assert.match(html, /<footer[^>]*>[\s\S]*Parler avec Veqi/);
});

test("the starter questions also show below Veqi's opening message, which still comes first", () => {
  const html = view({ activeId: "assistant:alpha", attention: { alpha: waiting } });
  assert.ok(html.indexOf("data-proactive-message") > -1 && html.indexOf("data-starter-questions") > html.indexOf("data-proactive-message"));
});

test("once a message exists the starter questions are gone, while streaming and after", () => {
  const state = stateOf("alpha");
  const asked = chatReducer([], { type: "ask", userId: "u", assistantId: "a", text: "Hi" });
  const done = chatReducer(asked, { type: "done" });
  for (const [messages, status] of [[asked, "streaming"], [done, "idle"]] as const) {
    const html = view({ conversations: [{ ...state.conversations[0], messages, status }], activeId: "assistant:alpha", attention: { alpha: waiting } });
    assert.ok(!html.includes("data-starter-questions"));
    assert.ok(html.includes("data-proactive-message"), "the opening message is unchanged");
  }
});

test("no starter questions when the seat is empty or there is no project: nothing could send them", () => {
  assert.ok(!view({ seats: { alpha: { available: false, reason: "No agent seated" }, beta: seated }, activeId: "assistant:alpha" }).includes("data-starter-questions"));
  assert.ok(!view({ conversations: [], activeId: null, projects: [], targetSlug: undefined }).includes("data-starter-questions"));
});

test("Jump to latest moves left of the dock panel, which is 24rem wide", () => {
  assert.equal(JUMP_DOCK_OFFSET, "lg:right-[25.5rem]");
  assert.match(view(), /lg:w-96/);
});
