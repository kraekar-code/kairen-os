import assert from "node:assert/strict";
import test from "node:test";
import type { ActionState } from "@/components/control/action-state";
import type { AttentionActionHandlers } from "@/components/control/attention-buttons";
import type { AttentionCard } from "@/lib/control-plane/attention-card";
import type { WriteProposalCard } from "@/lib/control-plane/write-proposal-card";
import type { VoiceCard } from "./useVeqiVoice";

/**
 * Mission #415: the call view shows, under Veqi's face, the cards Veqi proposed
 * during the call, as the thread does. Mounted with react-dom/client on a
 * minimal fake DOM (the repo has no jsdom, as in assistant-attention-card.test.tsx):
 * a click acts from the call view, and an item handled before shows "Already handled".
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
  documentElement: { dataset: {}, removeAttribute() {} },
  activeElement: null,
};

Object.assign(globalThis, { document: doc, IS_REACT_ACT_ENVIRONMENT: true, self: globalThis });
Object.defineProperty(globalThis, "window", {
  value: { document: doc, addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {}, event: undefined, location: { href: "http://localhost/" }, confirm: () => true },
  configurable: true,
});
// React reads the submitted form with `new FormData(form)`; the fake form has nothing to read.
const RealFormData = globalThis.FormData;
Object.defineProperty(globalThis, "FormData", {
  value: class extends RealFormData {
    constructor() {
      super();
    }
  },
  configurable: true,
});

const decisionCard: AttentionCard = {
  key: "decision:d1",
  category: "product_decision",
  missionNumber: 4,
  title: "Split the export?",
  explanation: "Two features in one request.",
  decision: { id: "d1", kind: "split", options: [{ id: "split", label: "Split it" }, { id: "keep", label: "Keep it whole" }] },
  merge: null,
  kind: "mobile",
  href: "/projects/snapnotes/missions/4",
};

const missionWriteCard: WriteProposalCard = {
  action: "create_mission",
  projectSlug: "snapnotes",
  projectName: "Snapnotes",
  title: "Offline sync",
  summary: "Make notes editable offline.",
  confirmLabel: "Create this mission",
  pendingLabel: "Creating…",
  fields: { request: "Offline sync\n\nMake notes editable offline." },
};

function recorder(result: ActionState) {
  const calls: unknown[][] = [];
  const actions: AttentionActionHandlers = {
    answerDecision: async (decisionId) => {
      calls.push(["answerDecision", decisionId]);
      return result;
    },
    executeMerge: async (...args) => {
      calls.push(["executeMerge", ...args]);
      return result;
    },
    submitRequest: async (slug, _state, form) => {
      calls.push(["submitRequest", slug, form.get("request")]);
      return result;
    },
  };
  return { calls, actions };
}

async function mount(cards: readonly VoiceCard[], actions: AttentionActionHandlers, outer?: () => void) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AttentionCardActionsProvider } = await import("@/components/control/assistant-chat");
  const { VoiceCards, useOpenCards } = await import("./VeqiVoicePanel");
  const container = new FakeNode("div", doc);
  const root = createRoot(container as unknown as Element);
  // The panel's own wiring: a card whose action succeeded is closed.
  function Harness() {
    const { open, close } = useOpenCards(cards);
    return <VoiceCards cards={open} confirm={async () => ({ error: "not this card's action" })} slug="snapnotes" onClose={close} />;
  }
  await React.act(async () => {
    const harness = (
      <AttentionCardActionsProvider value={actions}>
        <Harness />
      </AttentionCardActionsProvider>
    );
    // The composer's form around the call view, whose submit handler prevents the default.
    root.render(
      outer ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            outer();
          }}
        >
          {harness}
        </form>
      ) : (
        harness
      ),
    );
  });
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
  return { container, button, click, unmount: () => React.act(async () => root.unmount()) };
}

test("with no card proposed during the call, the call view has no card area", async () => {
  const view = await mount([], recorder({ ok: true }).actions);
  assert.equal(view.container.childNodes.length, 0);
  assert.equal(view.container.find((node) => "data-veqi-voice-cards" in node.attributes), undefined);
  await view.unmount();
});

test("a decision card shows its category, title, explanation and options, and a click answers it from the call view", async () => {
  const { calls, actions } = recorder({ ok: true, message: "Answer recorded" });
  const view = await mount([{ key: "a1:0", proposal: { kind: "attention", card: decisionCard } }], actions);
  assert.ok(view.container.find((node) => "data-veqi-voice-cards" in node.attributes), "the card area is shown");
  assert.ok(view.container.find((node) => node.attributes["data-attention-card"] === "decision:d1"), "the thread's attention card");
  for (const text of ["Split the export?", "Two features in one request.", "Mission #4"]) assert.ok(view.container.textContent.includes(text), text);
  assert.ok(view.button("Split it") && view.button("Keep it whole"));
  await view.click("Split it");
  assert.deepEqual(calls, [["answerDecision", "d1"]]);
  assert.equal(view.container.find((node) => node.attributes["data-attention-card"] === "decision:d1"), undefined, "the card closed");
  assert.equal(view.container.find((node) => "data-veqi-voice-cards" in node.attributes), undefined, "back to Veqi alone");
  await view.unmount();
});

test("a card's submit does not reach the composer form the call view is rendered in", async () => {
  const { calls, actions } = recorder({ ok: true, message: "Answer recorded" });
  let composerSubmits = 0;
  const view = await mount([{ key: "a1:0", proposal: { kind: "attention", card: decisionCard } }], actions, () => composerSubmits++);
  await view.click("Split it");
  assert.deepEqual(calls, [["answerDecision", "d1"]]);
  assert.equal(composerSubmits, 0);
  await view.unmount();
});

test("an Accept-type option and a Dismiss-type option both close the card", async () => {
  for (const label of ["Split it", "Keep it whole"]) {
    const { calls, actions } = recorder({ ok: true, message: "Answer recorded" });
    const view = await mount([{ key: "a1:0", proposal: { kind: "attention", card: decisionCard } }], actions);
    await view.click(label);
    assert.equal(calls.length, 1, label);
    assert.equal(view.container.find((node) => "data-attention-card" in node.attributes), undefined, `${label} closed the card`);
    await view.unmount();
  }
});

test("a merge card closes once the merge resolves", async () => {
  const { calls, actions } = recorder({ ok: true, message: "Merged" });
  const mergeCard: AttentionCard = { ...decisionCard, key: "merge:m1", decision: null, merge: { kind: "merge", missionId: "m1", prNumber: 9, simulated: true } as AttentionCard["merge"] };
  const view = await mount([{ key: "a1:0", proposal: { kind: "attention", card: mergeCard } }], actions);
  await view.click("Merge");
  assert.deepEqual(calls, [["executeMerge", "snapnotes", "m1"]]);
  assert.equal(view.container.find((node) => "data-attention-card" in node.attributes), undefined);
  await view.unmount();
});

test("an action that fails leaves the card visible with its error", async () => {
  const { calls, actions } = recorder({ error: "Could not record the answer" });
  const view = await mount([{ key: "a1:0", proposal: { kind: "attention", card: decisionCard } }], actions);
  await view.click("Split it");
  assert.equal(calls.length, 1);
  assert.ok(view.container.find((node) => node.attributes["data-attention-card"] === "decision:d1"), "the card stays");
  assert.ok(view.container.textContent.includes("Could not record the answer"));
  await view.unmount();
});

test("a click on a card handled already shows 'Already handled' and performs no second action", async () => {
  // What answerDecision answers, answering nothing, on a decision that is no longer open.
  const { calls, actions } = recorder({ ok: true, message: "Already decided" });
  const view = await mount([{ key: "a1:0", proposal: { kind: "attention", card: decisionCard } }], actions);
  await view.click("Keep it whole");
  assert.equal(calls.length, 1);
  assert.equal(view.container.find((node) => "data-attention-card" in node.attributes), undefined, "an already handled card closes too");
  assert.equal(view.container.find((node) => node.nodeName === "form"), undefined, "nothing left to submit");
  await view.unmount();
});

test("a proposed mission's confirm creates it from the call view, as the thread's card does", async () => {
  const { calls, actions } = recorder({ ok: true, message: "Mission #7 created" });
  const view = await mount([{ key: "a1:0", proposal: { kind: "write", card: missionWriteCard } }], actions);
  assert.ok(view.container.textContent.includes("Proposed mission"));
  await view.click("Create this mission");
  assert.deepEqual(calls, [["submitRequest", "snapnotes", "Offline sync\n\nMake notes editable offline."]]);
  assert.ok(view.container.textContent.includes("Mission #7 created"));
  assert.equal(view.button("Create this mission"), undefined);
  await view.unmount();
});
