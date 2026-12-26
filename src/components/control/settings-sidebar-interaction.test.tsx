import assert from "node:assert/strict";
import test from "node:test";
import type { ActionState } from "@/app/(app)/actions";
import { makeProject } from "@/lib/control-plane/testing";

/**
 * Mission #366: mounts the settings shell with the project form on a minimal
 * fake DOM (the repo has no jsdom, as in archive-project-dialog.test.tsx),
 * then switches categories and drives the knowledge editor's Edit, Cancel and
 * Save, the save going through the form's action with its revision.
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
  hidden = false;
  selected = false;
  defaultSelected = false;
  private assigned?: string;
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
  // What React reads and writes on fields, and the options of a <select>.
  get value(): string {
    return this.assigned ?? this.attributes.value ?? "";
  }
  set value(value: string) {
    this.assigned = value;
  }
  get options(): FakeNode[] {
    const found: FakeNode[] = [];
    const walk = (node: FakeNode) => node.childNodes.forEach((child) => (child.nodeName === "option" ? found.push(child) : walk(child)));
    walk(this);
    return found;
  }
  set nodeValue(value: string) {
    this.text = value;
  }
  get nodeValue(): string {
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
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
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
  setSelectionRange() {}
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
  getElementById: () => null,
  documentElement: {},
  body: {},
  activeElement: null,
};

Object.assign(globalThis, { document: doc, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, "window", {
  value: { document: doc, addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {}, event: undefined, location: { href: "http://localhost/projects/snapnotes/settings", hash: "" } },
  configurable: true,
});
// React reads the submitted form with `new FormData(form)`; the fake form has nothing to read.
Object.defineProperty(globalThis, "FormData", { value: class {}, configurable: true });

const PROJECT = makeProject({ brief: "Snapnotes turns screenshots into notes.", revision: 7 });

async function mount(action: (state: ActionState, form: FormData) => Promise<ActionState>) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { SettingsPanel, SettingsShell } = await import("./settings-sidebar");
  const { ProjectForm } = await import("./ProjectForm");
  const container = new FakeNode("div", doc);
  const root = createRoot(container as unknown as Element);
  await React.act(async () => {
    root.render(
      <SettingsShell>
        <SettingsPanel category="general">
          <p>Design system card</p>
        </SettingsPanel>
        <SettingsPanel category="integrations">
          <p>Backoffice card</p>
        </SettingsPanel>
        <ProjectForm action={action} project={PROJECT} settingsFingerprint="fp" submitLabel="Save" designSystemStatus="Not read yet: press Refresh" />
      </SettingsShell>,
    );
  });
  const by = (predicate: (node: FakeNode) => boolean, what: string) => {
    const found = container.find(predicate);
    assert.ok(found, `${what} is rendered`);
    return found;
  };
  const hidden = (node: FakeNode) => node.hidden || "hidden" in node.attributes;
  const panel = (category: string) => by((node) => node.attributes["data-settings-panel"] === category, `the ${category} panel`);
  const section = (category: string) => by((node) => node.attributes["data-settings-section"] === category, `the ${category} section`);
  const button = (label: string) => by((node) => node.nodeName === "button" && node.textContent === label, `the "${label}" button`);
  const editor = () => by((node) => "data-knowledge-editor" in node.attributes, "the knowledge editor");
  const summary = () => container.find((node) => "data-knowledge-summary" in node.attributes);
  const dispatch = (type: string, target: FakeNode, extra: Record<string, unknown> = {}) =>
    React.act(async () => {
      const event = { type, target, currentTarget: target, defaultPrevented: false, composedPath: () => [target, container], stopPropagation() {}, preventDefault() { this.defaultPrevented = true; }, ...extra };
      for (const listener of container.listeners[type] ?? []) listener(event);
    });
  const click = (node: FakeNode) => dispatch("click", node);
  const submit = () => dispatch("submit", by((node) => node.nodeName === "form", "the form"), { submitter: button("Save") });
  return { container, hidden, panel, section, button, editor, summary, click, submit, unmount: () => React.act(async () => root.unmount()) };
}

test("selecting a category shows that category only, without leaving the page", async () => {
  const view = await mount(async () => ({}));
  assert.equal(view.hidden(view.panel("general")), false);
  assert.equal(view.hidden(view.panel("integrations")), true);
  assert.equal(view.hidden(view.section("integrations")), true);

  const integrations = view.button("Integrations");
  await view.click(integrations);
  assert.equal(integrations.attributes["aria-current"], "page");
  assert.equal(view.button("General & Knowledge").attributes["aria-current"], undefined);
  assert.equal(view.hidden(view.panel("general")), true);
  assert.equal(view.hidden(view.section("general")), true);
  assert.equal(view.hidden(view.panel("integrations")), false);
  assert.equal(view.hidden(view.section("integrations")), false);
  for (const other of ["saas", "agents", "deployment"]) assert.equal(view.hidden(view.section(other)), true, `${other} stays hidden`);

  await view.click(view.button("Agent rules"));
  assert.equal(view.hidden(view.section("agents")), false);
  assert.equal(view.hidden(view.section("integrations")), true);
  await view.unmount();
});

test("Edit knowledge opens the editor and Cancel closes it without saving", async () => {
  let calls = 0;
  const view = await mount(async () => {
    calls += 1;
    return { ok: true, message: "Saved" };
  });
  assert.ok(view.summary(), "the summary shows first");
  assert.equal(view.hidden(view.editor()), true);
  await view.click(view.button("Edit knowledge"));
  assert.equal(view.hidden(view.editor()), false);
  assert.equal(view.summary(), undefined);
  await view.click(view.button("Cancel"));
  assert.equal(view.hidden(view.editor()), true);
  assert.ok(view.summary(), "the summary is back");
  assert.equal(calls, 0, "Cancel saves nothing");
  await view.unmount();
});

test("Save goes through the form's action and, once saved, returns to the summary", async () => {
  let calls = 0;
  const view = await mount(async () => {
    calls += 1;
    return { ok: true, message: "Saved" };
  });
  await view.click(view.button("Edit knowledge"));
  await view.submit();
  assert.equal(calls, 1);
  assert.equal(view.hidden(view.editor()), true);
  assert.ok(view.summary());
  await view.unmount();
});

test("a save refused by the revision check keeps the editor open and says why", async () => {
  const conflict = "The project was changed elsewhere since this page was loaded: reload the page and save again";
  const view = await mount(async () => ({ error: conflict }));
  // React sets an input's name and value as properties.
  const revision = view.container.find((node) => node.nodeName === "input" && (node as unknown as { name?: string }).name === "revision");
  assert.equal(revision?.value, "7", "the form carries the revision it was loaded at");
  await view.click(view.button("Edit knowledge"));
  await view.submit();
  assert.equal(view.hidden(view.editor()), false, "what was typed stays in the editor");
  assert.ok(view.editor().textContent.includes(conflict), "the refusal shows beside the editor's buttons");
  await view.unmount();
});

test("Edit repository opens the repository editor, Save goes through the same action and returns to the summary", async () => {
  let calls = 0;
  const view = await mount(async () => {
    calls += 1;
    return { ok: true, message: "Saved" };
  });
  const repositoryEditor = () => view.container.find((node) => "data-repository-editor" in node.attributes)!;
  const repositorySummary = () => view.container.find((node) => "data-repository-summary" in node.attributes);
  assert.ok(repositorySummary(), "the summary shows first");
  assert.equal(view.hidden(repositoryEditor()), true);
  await view.click(view.button("Edit repository"));
  assert.equal(view.hidden(repositoryEditor()), false);
  assert.equal(repositorySummary(), undefined);
  assert.equal(view.hidden(view.editor()), true, "the knowledge editor stays closed");
  await view.submit();
  assert.equal(calls, 1);
  assert.equal(view.hidden(repositoryEditor()), true);
  assert.ok(repositorySummary());
  await view.unmount();
});

test("a refusal on the production branch opens the repository editor and says why", async () => {
  const view = await mount(async () => ({ error: "Not a branch name", field: "productionBranch" }));
  const repositoryEditor = () => view.container.find((node) => "data-repository-editor" in node.attributes)!;
  await view.submit();
  assert.equal(view.hidden(repositoryEditor()), false);
  assert.ok(repositoryEditor().textContent.includes("Not a branch name"));
  assert.equal(view.hidden(view.editor()), true, "the knowledge editor stays closed");
  await view.unmount();
});

test("a refusal on a knowledge field opens the editor, and Cancel puts it aside", async () => {
  const view = await mount(async () => ({ error: "The brief is too long", field: "brief" }));
  // Saved from the bar at the bottom, with the editor closed.
  await view.submit();
  assert.equal(view.hidden(view.editor()), false);
  assert.ok(view.editor().textContent.includes("The brief is too long"));
  await view.click(view.button("Cancel"));
  assert.equal(view.hidden(view.editor()), true);
  await view.unmount();
});
