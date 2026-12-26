import assert from "node:assert/strict";
import test from "node:test";
import type { AttentionCard } from "@/lib/control-plane/attention-card";
import type { ActionState } from "./action-state";
import type { AssistantDockViewProps } from "./assistant-dock";
import type { AttentionActionHandlers } from "./attention-buttons";

/**
 * Mounts the Assistant dock with react-dom/client on a minimal fake DOM (the
 * repo has no jsdom, as in assistant-attention-card.test.tsx) and clicks the
 * cards of Veqi's opening message: a click calls the injected Server Action
 * once and never sends anything to Veqi.
 */

type Listener = (event: unknown) => void;

class FakeNode {
  nodeType = 1;
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes: Record<string, string> = {};
  listeners: Record<string, Listener[]> = {};
  style: Record<string, string> = {};
  disabled = false;
  constructor(
    public nodeName: string,
    public ownerDocument: unknown,
    public text = "",
  ) {
    if (nodeName === "#text") this.nodeType = 3;
  }
  get namespaceURI() {
    return "http://www.w3.org/1999/xhtml";
  }
  get tagName() {
    return this.nodeName.toUpperCase();
  }
  /** React selects a `<select>`'s value through its options. */
  get options(): FakeNode[] {
    return this.childNodes.filter((child) => child.nodeName === "option");
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): FakeNode | null {
    return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null;
  }
  set textContent(value: string) {
    this.childNodes = [];
    if (value) this.appendChild(new FakeNode("#text", this.ownerDocument, value));
  }
  get textContent(): string {
    return this.nodeType === 3 ? this.text : this.childNodes.map((child) => child.textContent).join("");
  }
  set nodeValue(value: string) {
    this.text = value;
  }
  get nodeValue() {
    return this.text;
  }
  appendChild(child: FakeNode) {
    return this.insertBefore(child, null);
  }
  insertBefore(child: FakeNode, before: FakeNode | null) {
    child.parentNode?.removeChild(child);
    const index = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(index, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: FakeNode) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = String(value);
    if (name === "disabled") this.disabled = true;
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
    if (name === "disabled") this.disabled = false;
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  hasAttribute(name: string) {
    return name in this.attributes;
  }
  addEventListener(type: string, listener: Listener) {
    (this.listeners[type] ??= []).push(listener);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((l) => l !== listener);
  }
  focus() {}
  reset() {}
  scrollIntoView() {}
  closest() {
    return null;
  }
  find(predicate: (node: FakeNode) => boolean): FakeNode | undefined {
    if (predicate(this)) return this;
    for (const child of this.childNodes) {
      const found = child.find(predicate);
      if (found) return found;
    }
    return undefined;
  }
}

const doc = {
  nodeType: 9,
  createElement: (name: string) => new FakeNode(name, doc),
  createElementNS: (_ns: string, name: string) => new FakeNode(name, doc),
  createTextNode: (text: string) => new FakeNode("#text", doc, text),
  addEventListener() {},
  removeEventListener() {},
  // next/image (the avatar) reads the deployment id here.
  documentElement: { dataset: {}, removeAttribute() {} },
  activeElement: null,
};

// next/link schedules its prefetch with `self.requestIdleCallback` or `self.setTimeout`.
Object.assign(globalThis, { document: doc, IS_REACT_ACT_ENVIRONMENT: true, self: globalThis });
Object.defineProperty(globalThis, "window", {
  value: { document: doc, addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {}, event: undefined, location: { href: "http://localhost/" }, confirm: () => true },
  configurable: true,
});
// React reads the submitted form with `new FormData(form)`; the fake form has nothing to read.
Object.defineProperty(globalThis, "FormData", { value: class {}, configurable: true });

const decisionCard: AttentionCard = {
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

const mergeCard: AttentionCard = {
  key: "merge:m2",
  category: "merge_approval",
  missionNumber: 7,
  title: "Merge PR #12: Export",
  explanation: "Its checks passed.",
  decision: null,
  merge: { missionId: "m2", prNumber: 12, kind: "merge", simulated: false },
  kind: "mobile",
  href: "/projects/beta/merge-queue",
};

function recorder(result: ActionState) {
  const calls: unknown[][] = [];
  const actions: AttentionActionHandlers = {
    answerDecision: async (...args) => {
      calls.push(["answerDecision", args[0]]);
      return result;
    },
    executeMerge: async (...args) => {
      calls.push(["executeMerge", ...args]);
      return result;
    },
  };
  return { calls, actions };
}

const seated = { available: true, agent: "Ada" } as const;
const conversation = (slug: string) => ({ id: `assistant:${slug}`, slug, title: slug, messages: [], status: "idle" as const, minimized: false, activity: 1 });

async function mount(actions: AttentionActionHandlers, props: Partial<AssistantDockViewProps> = {}) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AssistantDockView } = await import("./assistant-dock");
  const sent: unknown[] = [];
  const container = new FakeNode("div", doc);
  const root = createRoot(container as unknown as Element);
  const noop = () => {};
  const render = (overrides: Partial<AssistantDockViewProps>) =>
    root.render(
      <AssistantDockView
        open
        conversations={[]}
        activeId={null}
        projects={[
          { slug: "alpha", name: "Alpha" },
          { slug: "beta", name: "Beta" },
        ]}
        seats={{ alpha: seated, beta: seated }}
        targetSlug="alpha"
        onTarget={noop}
        onActivate={noop}
        onClose={noop}
        onMinimize={noop}
        onOpen={noop}
        onSend={(...args) => sent.push(args)}
        confirm={async () => ({})}
        attentionActions={actions}
        attention={{ alpha: [decisionCard], beta: [mergeCard] }}
        {...props}
        {...overrides}
      />,
    );
  await React.act(async () => render({}));
  const button = (label: string) => container.find((node) => node.nodeName === "button" && node.textContent === label);
  /** Submits the form holding the button `label`, as a click on it does. */
  const click = (label: string) =>
    React.act(async () => {
      const submitter = button(label);
      assert.ok(submitter, `button "${label}" is rendered`);
      let form = submitter.parentNode;
      while (form && form.nodeName !== "form") form = form.parentNode;
      assert.ok(form, "the button is in a form");
      const event = { type: "submit", target: form, currentTarget: form, submitter, composedPath: () => [form, container], stopPropagation() {}, preventDefault() {} };
      for (const listener of container.listeners.submit ?? []) listener(event);
    });
  /** Clicks the plain button whose text starts with `label`. */
  const press = (label: string) =>
    React.act(async () => {
      const target = container.find((node) => node.nodeName === "button" && node.textContent.startsWith(label));
      assert.ok(target, `button "${label}" is rendered`);
      const event = { type: "click", button: 0, target, currentTarget: target, composedPath: () => [target, container], stopPropagation() {}, preventDefault() {} };
      for (const listener of container.listeners.click ?? []) listener(event);
    });
  const rerender = (overrides: Partial<AssistantDockViewProps>) => React.act(async () => render(overrides));
  const opening = () => container.find((node) => node.attributes["data-proactive-message"] !== undefined);
  const starters = () => container.find((node) => node.attributes["data-starter-questions"] !== undefined);
  return { container, sent, button, click, press, rerender, opening, starters, unmount: () => React.act(async () => root.unmount()) };
}

test("clicking a card of Veqi's opening message calls the item's action once and sends nothing to Veqi", async () => {
  const { calls, actions } = recorder({ ok: true, message: "Answer recorded" });
  const view = await mount(actions, { conversations: [conversation("alpha")], activeId: "assistant:alpha" });
  assert.ok(view.opening()?.textContent.includes("You have 1 thing waiting on you"));
  await view.click("Split it");
  assert.deepEqual(calls, [["answerDecision", "d1"]]);
  assert.deepEqual(view.sent, [], "no message to the model");
  assert.ok(view.container.textContent.includes("Answer recorded"));
  assert.equal(view.button("Split it"), undefined, "no option left to click again");
  await view.unmount();
});

test("a card whose item was handled before the click shows 'Already handled' and leaves no second action", async () => {
  // What answerDecision answers, answering nothing, on a decision that is no longer open.
  const { calls, actions } = recorder({ ok: true, message: "Already decided" });
  const view = await mount(actions, { conversations: [conversation("alpha")], activeId: "assistant:alpha" });
  await view.click("Split it");
  assert.equal(calls.length, 1);
  assert.ok(view.container.textContent.includes("Already handled"));
  assert.equal(view.button("Split it"), undefined);
  assert.deepEqual(view.sent, []);
  await view.unmount();
});

test("a refresh dropping the item just handled leaves its card and result in the opening message", async () => {
  const { actions } = recorder({ ok: true, message: "Answer recorded" });
  const view = await mount(actions, { conversations: [conversation("alpha")], activeId: "assistant:alpha" });
  await view.click("Split it");
  await view.rerender({ attention: { alpha: [], beta: [mergeCard] } });
  assert.ok(view.container.find((node) => node.attributes["data-attention-card"] === "decision:d1"));
  assert.ok(view.container.textContent.includes("Answer recorded"));
  await view.unmount();
});

test("switching to another project's conversation shows that project's items instead", async () => {
  const { actions } = recorder({ ok: true });
  const conversations = [conversation("alpha"), conversation("beta")];
  const view = await mount(actions, { conversations, activeId: "assistant:alpha" });
  assert.ok(view.container.find((node) => node.attributes["data-attention-card"] === "decision:d1"));
  await view.rerender({ conversations, activeId: "assistant:beta", targetSlug: "beta" });
  assert.equal(view.container.find((node) => node.attributes["data-attention-card"] === "decision:d1"), undefined);
  assert.ok(view.container.find((node) => node.attributes["data-attention-card"] === "merge:m2"));
  // A project with nothing waiting: no opening message.
  await view.rerender({ conversations, activeId: "assistant:beta", targetSlug: "beta", attention: { alpha: [decisionCard], beta: [] } });
  await view.rerender({ conversations, activeId: "assistant:alpha", targetSlug: "alpha", attention: { alpha: [], beta: [] } });
  assert.equal(view.opening(), undefined);
  await view.unmount();
});

test("clicking a starter question sends it as the conversation's first message; once it exists the list is gone", async () => {
  const { actions } = recorder({ ok: true });
  const view = await mount(actions, { conversations: [conversation("alpha")], activeId: "assistant:alpha", attention: {} });
  assert.ok(view.starters(), "an empty conversation lists the starter questions");
  await view.press("What needs my attention?");
  assert.deepEqual(view.sent, [["assistant:alpha", "What needs my attention?", { projects: [] }]]);
  // The provider records the question and starts the reply, as for a typed one.
  const { chatReducer } = await import("./assistant-chat");
  const messages = chatReducer([], { type: "ask", userId: "u", assistantId: "a", text: "What needs my attention?" });
  await view.rerender({ conversations: [{ ...conversation("alpha"), messages, status: "streaming" }], activeId: "assistant:alpha", attention: {} });
  assert.equal(view.starters(), undefined);
  assert.ok(view.container.textContent.includes("Thinking…"));
  await view.unmount();
});

test("the starter questions sit below Veqi's opening message, which still acts as before", async () => {
  const { calls, actions } = recorder({ ok: true, message: "Answer recorded" });
  const view = await mount(actions, { conversations: [conversation("alpha")], activeId: "assistant:alpha" });
  assert.ok(view.opening() && view.starters());
  await view.click("Split it");
  assert.deepEqual(calls, [["answerDecision", "d1"]]);
  assert.deepEqual(view.sent, [], "acting on a card sends nothing");
  assert.ok(view.starters(), "a card's action is not a message: the starters stay");
  await view.press("What is the status of this project?");
  assert.deepEqual(view.sent, [["assistant:alpha", "What is the status of this project?", { projects: [] }]]);
  await view.unmount();
});

test("with the Assistant seat empty, the opening message still shows and its cards still act", async () => {
  const { calls, actions } = recorder({ ok: true, message: "Answer recorded" });
  const view = await mount(actions, { seats: { alpha: { available: false, reason: "No agent seated" } } });
  assert.ok(view.container.textContent.includes("No agent seated"));
  assert.ok(view.opening()?.textContent.includes("You have 1 thing waiting on you"));
  await view.click("Split it");
  assert.deepEqual(calls, [["answerDecision", "d1"]]);
  assert.deepEqual(view.sent, []);
  await view.unmount();
});
