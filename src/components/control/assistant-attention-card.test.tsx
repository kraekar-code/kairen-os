import assert from "node:assert/strict";
import test from "node:test";
import type { AttentionCard } from "@/lib/control-plane/attention-card";
import type { InstructionsProposal } from "@/veqi/core/engine";
import type { WriteProposalCard } from "@/lib/control-plane/write-proposal-card";
import type { ActionState } from "./action-state";
import type { AttentionActionHandlers } from "./attention-buttons";

/**
 * Mounts Veqi's attention card with react-dom/client on a minimal fake DOM (the
 * repo has no jsdom, as in archive-project-dialog.test.tsx) and clicks its
 * buttons: the click calls the injected Server Action once, and an item
 * handled before shows "Already handled" with no button left to click again.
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
  // next/image (the avatar, imported with the chat) reads the deployment id here.
  documentElement: { dataset: {}, removeAttribute() {} },
  activeElement: null,
};

// next/link schedules its prefetch with `self.requestIdleCallback` or `self.setTimeout`.
Object.assign(globalThis, { document: doc, IS_REACT_ACT_ENVIRONMENT: true, self: globalThis });
Object.defineProperty(globalThis, "window", {
  value: { document: doc, addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {}, event: undefined, location: { href: "http://localhost/" }, confirm: () => true },
  configurable: true,
});
// React reads the submitted form with `new FormData(form)`; the fake form has nothing to read,
// so the form starts empty, and a write card's confirm still fills its own with `set`.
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

async function mount(card: AttentionCard | WriteProposalCard | InstructionsProposal, actions: AttentionActionHandlers) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AttentionCardActionsProvider, AttentionProposalCard, ProposalCard } = await import("./assistant-chat");
  const container = new FakeNode("div", doc);
  const root = createRoot(container as unknown as Element);
  await React.act(async () => {
    root.render(
      <AttentionCardActionsProvider value={actions}>
        {"basedOn" in card ? (
          <ProposalCard proposal={{ kind: "instructions", card }} action={async () => ({ error: "not this card's action" })} slug="snapnotes" />
        ) : "action" in card ? (
          <ProposalCard proposal={{ kind: "write", card }} action={async () => ({ error: "not this card's action" })} slug="snapnotes" />
        ) : (
          <AttentionProposalCard card={card} slug="snapnotes" />
        )}
      </AttentionCardActionsProvider>,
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
  /** Clicks a plain button (type="button"), as a pointer click does. */
  const press = (label: string) =>
    React.act(async () => {
      const target = button(label);
      assert.ok(target, `button "${label}" is rendered`);
      const event = { type: "click", target, currentTarget: target, composedPath: () => [target, container], stopPropagation() {}, preventDefault() {} };
      for (const listener of container.listeners.click ?? []) listener(event);
    });
  return { container, button, click, press, unmount: () => React.act(async () => root.unmount()) };
}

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

test("clicking a decision option calls the decision's answer action, and the card shows the result in place of the buttons", async () => {
  const { calls, actions } = recorder({ ok: true, message: "Answer recorded" });
  const view = await mount(decisionCard, actions);
  await view.click("Split it");
  assert.deepEqual(calls, [["answerDecision", "d1"]]);
  assert.ok(view.container.textContent.includes("Answer recorded"));
  assert.equal(view.button("Split it"), undefined, "no option left to click again");
  assert.ok(!view.container.textContent.includes("Already handled"));
  await view.unmount();
});

test("a click on a decision answered already shows 'Already handled' and leaves no button for a second answer", async () => {
  // What answerDecision answers, answering nothing, on a decision that is no longer open.
  const { calls, actions } = recorder({ ok: true, message: "Already decided" });
  const view = await mount(decisionCard, actions);
  await view.click("Keep it whole");
  assert.equal(calls.length, 1);
  assert.ok(view.container.textContent.includes("Already handled"));
  assert.equal(view.button("Split it"), undefined);
  assert.equal(view.button("Keep it whole"), undefined);
  assert.equal(view.container.find((node) => node.nodeName === "form"), undefined, "nothing left to submit");
  assert.equal(calls.length, 1);
  await view.unmount();
});

test("a click on a merge done already shows 'Already handled' and leaves no merge button", async () => {
  const mergeCard: AttentionCard = { ...decisionCard, key: "merge:m1", category: "merge_approval", title: "Merge PR #12: Export", decision: null, merge: { missionId: "m1", prNumber: 12, kind: "merge", simulated: true }, href: "/projects/snapnotes/merge-queue" };
  // What executeMergeStep answers, merging nothing, once the mission left the queue.
  const { calls, actions } = recorder({ error: "This mission is not in the merge queue" });
  const view = await mount(mergeCard, actions);
  await view.click("Merge");
  assert.deepEqual(calls, [["executeMerge", "snapnotes", "m1"]]);
  assert.ok(view.container.textContent.includes("Already handled"));
  assert.equal(view.button("Merge"), undefined);
  assert.ok(!view.container.textContent.includes("not in the merge queue"), "no error shown for a handled item");
  await view.unmount();
});

test("a propose_answer_decision card's option calls the decision's answer action, as the mission page's button does", async () => {
  const costCard: AttentionCard = {
    ...decisionCard,
    key: "decision:c1",
    category: "blocked_mission",
    title: "The mission reached its cost ceiling",
    decision: { id: "c1", kind: "cost_limit", options: [{ id: "raise", label: "Raise the ceiling" }, { id: "stop", label: "Stop here" }], allowFreeText: false },
  };
  const { calls, actions } = recorder({ ok: true, message: "Ceiling raised" });
  const view = await mount(costCard, actions);
  await view.click("Raise the ceiling");
  assert.deepEqual(calls, [["answerDecision", "c1"]]);
  assert.ok(view.container.textContent.includes("Ceiling raised"));
  await view.unmount();
});

test("a clarification card from propose_answer_decision takes a written answer, as the mission page's form does", async () => {
  const clarificationCard: AttentionCard = { ...decisionCard, key: "decision:q1", category: "clarification", decision: { id: "q1", kind: "clarification", options: [], allowFreeText: true } };
  const view = await mount(clarificationCard, recorder({ ok: true }).actions);
  assert.ok(view.container.find((node) => node.attributes["aria-label"] === "Your answer"), "a field for the answer");
  assert.ok(view.container.find((node) => node.nodeName === "form"), "the answer is sent from the card");
  await view.unmount();
  // Without allowFreeText (a show_attention_item card), the card links to the mission instead.
  const linked = await mount({ ...clarificationCard, decision: { id: "q1", kind: "clarification", options: [] } }, recorder({ ok: true }).actions);
  assert.equal(linked.container.find((node) => node.attributes["aria-label"] === "Your answer"), undefined);
  await linked.unmount();
});

test("an action's error that is not 'handled before' stays shown with the buttons", async () => {
  const { calls, actions } = recorder({ error: "Choose one of the options" });
  const view = await mount(decisionCard, actions);
  await view.click("Split it");
  assert.equal(calls.length, 1);
  assert.ok(view.container.textContent.includes("Choose one of the options"));
  assert.ok(!view.container.textContent.includes("Already handled"));
  assert.ok(view.button("Split it"), "the options stay");
  await view.unmount();
});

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

const explorationWriteCard: WriteProposalCard = {
  ...missionWriteCard,
  action: "create_exploration",
  title: "Why do users churn?",
  summary: "Look at the last month's cancellations.",
  confirmLabel: "Start this exploration",
  pendingLabel: "Starting…",
  fields: { question: "Why do users churn?" },
};

/** The write handlers, recording the slug and the form each receives, answering `result`. */
function writeRecorder(result: ActionState) {
  const calls: unknown[][] = [];
  const actions: AttentionActionHandlers = {
    ...recorder(result).actions,
    submitRequest: async (slug, _state, form) => {
      calls.push(["submitRequest", slug, [...form.entries()]]);
      return result;
    },
    startExploration: async (slug, _state, form) => {
      calls.push(["startExploration", slug, [...form.entries()]]);
      return result;
    },
  };
  return { calls, actions };
}

test("confirming a create_mission card calls the '+ New mission' action on the card's project with its fields, and shows that action's success in place of the button", async () => {
  const { calls, actions } = writeRecorder({ ok: true, message: "Mission created", href: "/projects/snapnotes/missions/12" });
  const view = await mount(missionWriteCard, actions);
  await view.click("Create this mission");
  assert.deepEqual(calls, [["submitRequest", "snapnotes", [["request", "Offline sync\n\nMake notes editable offline."]]]]);
  assert.ok(view.container.textContent.includes("Mission created"));
  assert.ok(view.container.find((node) => node.getAttribute("role") === "status"), "the success is shown as the UI shows it");
  assert.equal(view.button("Create this mission"), undefined, "no button left to create it twice");
  await view.unmount();
});

test("confirming a create_exploration card calls the Exploration action with its question, and shows that action's success", async () => {
  const { calls, actions } = writeRecorder({ ok: true, message: "Exploration started" });
  const view = await mount(explorationWriteCard, actions);
  await view.click("Start this exploration");
  assert.deepEqual(calls, [["startExploration", "snapnotes", [["question", "Why do users churn?"]]]]);
  assert.ok(view.container.textContent.includes("Exploration started"));
  assert.equal(view.button("Start this exploration"), undefined);
  await view.unmount();
});

test("confirming an approve_release card calls the Releases page's approve action on its project and release, and shows its result", async () => {
  const calls: unknown[][] = [];
  const actions: AttentionActionHandlers = {
    ...recorder({ ok: true }).actions,
    approveRelease: async (slug, releaseId) => {
      calls.push(["approveRelease", slug, releaseId]);
      return { ok: true, message: "Release v0.3.0 approved" };
    },
  };
  const card: WriteProposalCard = { ...missionWriteCard, action: "approve_release", releaseId: "rel-1", title: "Release v0.3.0", summary: "Approves v0.3.0", confirmLabel: "Approve v0.3.0", pendingLabel: "Approving…", fields: {} };
  const view = await mount(card, actions);
  await view.click("Approve v0.3.0");
  assert.deepEqual(calls, [["approveRelease", "snapnotes", "rel-1"]]);
  assert.ok(view.container.textContent.includes("Release v0.3.0 approved"));
  assert.equal(view.button("Approve v0.3.0"), undefined);
  await view.unmount();
});

test("a write card's confirm rejected by the action's validation shows its error and keeps the button", async () => {
  const { calls, actions } = writeRecorder({ error: "Describe the request" });
  const view = await mount(missionWriteCard, actions);
  await view.click("Create this mission");
  assert.equal(calls.length, 1);
  assert.ok(view.container.textContent.includes("Describe the request"));
  assert.ok(view.button("Create this mission"), "the owner can try again");
  await view.unmount();
});

const instructionsCard: InstructionsProposal = { instructions: "Be brief.\nUse emoji sparingly.", current: "Be brief.", basedOn: "2026-10-19T10:00:00.000Z" };

/** The instructions handler, recording the text and the profile version it receives, answering `result`. */
function instructionsRecorder(result: ActionState) {
  const calls: unknown[][] = [];
  const actions: AttentionActionHandlers = {
    ...recorder(result).actions,
    acceptVeqiInstructions: async (instructions, basedOn) => {
      calls.push(["acceptVeqiInstructions", instructions, basedOn]);
      return result;
    },
  };
  return { calls, actions };
}

test("an instructions card shows the proposed text; Accept saves it against the profile it was proposed on and shows the result", async () => {
  const { calls, actions } = instructionsRecorder({ ok: true, message: "Instructions saved: they apply from Veqi's next message" });
  const view = await mount(instructionsCard, actions);
  assert.ok(view.container.find((node) => node.getAttribute("data-write-card") === "update_own_instructions"));
  assert.ok(view.container.textContent.includes("Be brief.\nUse emoji sparingly."));
  await view.click("Accept");
  assert.deepEqual(calls, [["acceptVeqiInstructions", "Be brief.\nUse emoji sparingly.", "2026-10-19T10:00:00.000Z"]]);
  assert.ok(view.container.textContent.includes("Instructions saved"));
  assert.equal(view.button("Accept"), undefined, "no button left to save twice");
  assert.equal(view.button("Dismiss"), undefined);
  await view.unmount();
});

test("dismissing an instructions card calls no action and leaves no button to accept it", async () => {
  const { calls, actions } = instructionsRecorder({ ok: true });
  const view = await mount(instructionsCard, actions);
  await view.press("Dismiss");
  assert.deepEqual(calls, []);
  assert.ok(view.container.textContent.includes("Dismissed"));
  assert.equal(view.button("Accept"), undefined);
  await view.unmount();
});

test("an instructions card accepted over a profile saved since shows the conflict and keeps its buttons", async () => {
  const conflict = "Veqi's instructions were changed since this proposal, so nothing was saved: ask Veqi to propose the change again";
  const { calls, actions } = instructionsRecorder({ error: conflict, conflict: true });
  const view = await mount(instructionsCard, actions);
  await view.click("Accept");
  assert.equal(calls.length, 1);
  assert.ok(view.container.textContent.includes(conflict));
  assert.ok(view.button("Dismiss"), "the owner can still dismiss it");
  await view.unmount();
});
