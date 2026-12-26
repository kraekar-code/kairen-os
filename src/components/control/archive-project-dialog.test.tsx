import assert from "node:assert/strict";
import test from "node:test";

/**
 * Mounts ArchiveProjectDialog with react-dom/client on a minimal fake DOM (the
 * repo has no jsdom) and drives the trigger, confirm and cancel interactions.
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
  reset() {}
  showModal() {
    this.open = true;
  }
  close() {
    if (!this.open) return;
    this.open = false;
    for (const listener of this.listeners.close ?? []) listener({ type: "close" });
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
// React reads the submitted form with `new FormData(form)`; the fake form has nothing to read.
Object.defineProperty(globalThis, "FormData", { value: class {}, configurable: true });

async function mount(action: () => Promise<{ ok?: boolean; error?: string } | void>) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ArchiveProjectDialog } = await import("./ArchiveProjectDialog");
  const container = new FakeNode("div", doc);
  const root = createRoot(container as unknown as Element);
  await React.act(async () => {
    root.render(<ArchiveProjectDialog action={action} projectName="Kairen" />);
  });
  const button = (label: string, type: string) => {
    const found = container.find((node) => node.nodeName === "button" && node.attributes.type === type && node.textContent === label);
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
  const submit = () =>
    React.act(async () => {
      const form = container.find((node) => node.nodeName === "form");
      assert.ok(form, "the form is rendered");
      const event = { type: "submit", target: form, currentTarget: form, submitter: button("Archive project", "submit"), composedPath: () => [form, container], stopPropagation() {}, preventDefault() {} };
      for (const listener of container.listeners.submit ?? []) listener(event);
    });
  return { container, button, dialog, click, submit, unmount: () => React.act(async () => root.unmount()) };
}

test("the trigger opens the alertdialog naming the project", async () => {
  const view = await mount(async () => ({ ok: true }));
  const dialog = view.dialog();
  assert.equal(dialog.attributes.role, "alertdialog");
  assert.equal(dialog.open, false);
  await view.click(view.button("Archive project", "button"));
  assert.equal(dialog.open, true);
  assert.ok(dialog.textContent.includes("Kairen"), "the dialog names the project");
  await view.unmount();
});

test("confirming calls the archive action and closes the dialog", async () => {
  let calls = 0;
  const view = await mount(async () => {
    calls += 1;
    return { ok: true };
  });
  await view.click(view.button("Archive project", "button"));
  assert.equal(calls, 0, "opening the dialog archives nothing");
  await view.submit();
  assert.equal(calls, 1);
  assert.equal(view.dialog().open, false);
  await view.unmount();
});

test("cancelling closes the dialog without calling the archive action", async () => {
  let calls = 0;
  const view = await mount(async () => {
    calls += 1;
    return { ok: true };
  });
  await view.click(view.button("Archive project", "button"));
  assert.equal(view.dialog().open, true);
  await view.click(view.button("Cancel", "button"));
  assert.equal(view.dialog().open, false);
  assert.equal(calls, 0);
  await view.unmount();
});
