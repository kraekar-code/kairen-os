import assert from "node:assert/strict";
import test from "node:test";

/**
 * Mounts DeleteConversationDialog with react-dom/client on a minimal fake DOM
 * (the repo has no jsdom) and drives the confirm and cancel interactions.
 */

type Listener = (event: unknown) => void;

class FakeNode {
  nodeType = 1;
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes: Record<string, string> = {};
  listeners: Record<string, Listener[]> = {};
  style: Record<string, string> = {};
  open = false;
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
  addEventListener(type: string, listener: Listener) {
    (this.listeners[type] ??= []).push(listener);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((l) => l !== listener);
  }
  focus() {}
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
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
  documentElement: {},
  activeElement: null,
};

Object.assign(globalThis, { document: doc, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, "window", {
  value: { document: doc, addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {}, event: undefined, location: { href: "http://localhost/" } },
  configurable: true,
});

async function mount(onConfirm: () => Promise<boolean>) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { DeleteConversationDialog } = await import("./DeleteConversationDialog");
  const calls = { cancel: 0 };
  const container = new FakeNode("div", doc);
  const root = createRoot(container as unknown as Element);
  await React.act(async () => {
    root.render(<DeleteConversationDialog title="Plan the batch" onConfirm={onConfirm} onCancel={() => (calls.cancel += 1)} />);
  });
  const button = (label: string) => {
    const found = container.find((node) => node.nodeName === "button" && node.textContent === label);
    assert.ok(found, `button "${label}" is rendered`);
    return found;
  };
  const dialog = () => {
    const found = container.find((node) => node.nodeName === "dialog");
    assert.ok(found, "the dialog is rendered");
    return found;
  };
  const click = (node: FakeNode) =>
    React.act(async () => {
      const event = { type: "click", target: node, currentTarget: node, composedPath: () => [node, container], stopPropagation() {}, preventDefault() {} };
      for (const listener of container.listeners.click ?? []) listener(event);
    });
  return { calls, button, dialog, click, unmount: () => React.act(async () => root.unmount()) };
}

test("the dialog opens naming the conversation and deletes nothing until confirmed", async () => {
  let deletions = 0;
  const view = await mount(async () => {
    deletions += 1;
    return true;
  });
  const dialog = view.dialog();
  assert.equal(dialog.attributes.role, "alertdialog");
  assert.equal(dialog.open, true);
  assert.ok(dialog.textContent.includes("Plan the batch"), "the dialog names the conversation");
  assert.equal(deletions, 0, "opening the dialog deletes nothing");
  await view.click(view.button("Delete conversation"));
  assert.equal(deletions, 1);
  await view.unmount();
});

test("cancelling leaves the conversation alone", async () => {
  let deletions = 0;
  const view = await mount(async () => {
    deletions += 1;
    return true;
  });
  await view.click(view.button("Cancel"));
  assert.equal(view.calls.cancel, 1);
  assert.equal(deletions, 0);
  await view.unmount();
});

test("a failed deletion keeps the dialog open with an error and offers a retry", async () => {
  const view = await mount(async () => false);
  await view.click(view.button("Delete conversation"));
  assert.ok(view.dialog().textContent.includes("could not be deleted"));
  assert.equal(view.calls.cancel, 0);
  view.button("Try again");
  await view.unmount();
});
