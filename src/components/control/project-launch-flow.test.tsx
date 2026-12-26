import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { IdeaSessionLaunch } from "@/lib/control-plane/domain/types";
import type { ProjectBrief } from "@/lib/control-plane/project-brief";
import type { ActionState } from "./action-state";
import { LaunchedSessionStatus, launchStepViews, useProjectLaunch, type ProjectLaunchProps } from "./project-launch-flow";

/**
 * Mission #330: « Lancer le projet » in the Veqi session. Static markup for
 * what each state shows; a minimal fake DOM (the repo has no jsdom, as in
 * assistant-attention-card.test.tsx) to click through the recap and retry.
 */

const AT = "2026-10-16T09:00:00.000Z";

function brief(ready = true): ProjectBrief {
  const text = (value: string) => ({ text: value, updatedAt: AT });
  const list = (items: string[]) => ({ items, updatedAt: AT });
  return {
    sections: {
      vision: text("Students turn their screenshots into searchable notes."),
      target: text("University students"),
      mvpScope: list(["Upload a screenshot", "Search the notes"]),
      selectedScreens: list(["Accueil"]),
    },
    proposals: [],
    stack: {
      choices: [
        { category: "framework", name: "Next.js", justification: "Server rendering." },
        { category: "hosting", name: "Vercel", justification: "Previews." },
      ],
      validated: ready,
      updatedAt: AT,
    },
  };
}

function launch(changes: Partial<IdeaSessionLaunch>): IdeaSessionLaunch {
  return { status: "running", step: "create_project", repository: "acme/snapnotes", state: { completed: [] }, updatedAt: AT, ...changes };
}

function Flow(props: ProjectLaunchProps) {
  const { thread, bar } = useProjectLaunch(props);
  return (
    <div>
      {thread}
      {bar}
    </div>
  );
}

const noStart = async (): Promise<ActionState> => ({ ok: true });

function render(props: Partial<ProjectLaunchProps>): string {
  return renderToStaticMarkup(<Flow name="Snapnotes" brief={brief()} suggestedRepository="acme/snapnotes" start={noStart} {...props} />);
}

test("'Launch the project' is not rendered while 'Brief ready' is not green, and is once it is", () => {
  assert.doesNotMatch(render({ brief: brief(false) }), /Launch the project/);
  assert.doesNotMatch(render({ brief: undefined }), /Launch the project/);
  const html = render({});
  assert.match(html, /data-launch-bar=""/);
  assert.match(html, />Launch the project<\/button>/);
  // Nothing of the recap before the click.
  assert.doesNotMatch(html, /data-launch-recap/);
});

test("once a launch exists the button is gone and the recap shows as confirmed", () => {
  const html = render({ launch: launch({}) });
  assert.doesNotMatch(html, /Launch the project/);
  assert.match(html, /data-launch-recap="confirmed"/);
  assert.match(html, />Confirmed</);
  assert.doesNotMatch(html, />Confirm<\/button>/);
});

test("each step is a Veqi message reflecting its status: done steps, then the running one with its present-tense text, nothing after", () => {
  const html = render({ launch: launch({ step: "provision", state: { completed: ["create_project", "create_repo"], project: { id: "p-1", slug: "snapnotes" } } }) });
  assert.match(html, /data-launch-step="create_project" data-launch-status="done"/);
  assert.match(html, /data-launch-step="create_repo" data-launch-status="done"/);
  assert.match(html, /data-launch-step="provision" data-launch-status="running"/);
  assert.match(html, /Starting provisioning…/);
  assert.match(html, /aria-live="polite"/);
  assert.doesNotMatch(html, /data-launch-step="write_marathon_brief"/);
  assert.doesNotMatch(html, /data-launch-done/);
});

test("a failed step shows Veqi's explanation and 'Retry this step', and no step after it", () => {
  const html = render({ launch: launch({ status: "failed", step: "create_repo", message: "GitHub refused to create acme/snapnotes.", state: { completed: ["create_project"], project: { id: "p-1", slug: "snapnotes" } } }) });
  assert.match(html, /data-launch-step="create_repo" data-launch-status="failed"/);
  assert.match(html, />Failed</);
  assert.match(html, /I couldn&#x27;t create the GitHub repository: GitHub refused to create acme\/snapnotes\. I stopped there/);
  assert.match(html, />Retry this step<\/button>/);
  assert.doesNotMatch(html, /data-launch-step="provision"/);
});

test("a launched session shows every step done, Veqi's closing message and the header's 'Launched' pill, both linking to /projects/<slug>", () => {
  const html = render({ launch: launch({ status: "launched", step: undefined, state: { completed: ["create_project", "create_repo", "provision", "write_marathon_brief", "launch_marathon", "add_ideas"], project: { id: "p-1", slug: "snapnotes" } } }) });
  assert.equal(html.match(/data-launch-status="done"/g)?.length, 6);
  assert.match(html, /data-launch-done=""/);
  assert.match(html, /Snapnotes is live/);
  assert.match(html, /href="\/projects\/snapnotes"/);
  const header = renderToStaticMarkup(<LaunchedSessionStatus slug="snapnotes" />);
  assert.match(header, />Launched</);
  assert.match(header, /bg-success-soft text-success-strong/);
  assert.match(header, /href="\/projects\/snapnotes"/);
});

test("launchStepViews: the first step pending while the confirmation is sent, and a retried step running again in place", () => {
  assert.deepEqual(launchStepViews(undefined), []);
  assert.deepEqual(launchStepViews(undefined, { confirming: true }), [{ step: "create_project", status: "pending" }]);
  const failed = launch({ status: "failed", step: "create_repo", message: "No", state: { completed: ["create_project"] } });
  assert.deepEqual(launchStepViews(failed, { retrying: true }), [
    { step: "create_project", status: "done" },
    { step: "create_repo", status: "running" },
  ]);
});

// ----- clicks, on a minimal fake DOM -------------------------------------------------

type Listener = (event: unknown) => void;

class FakeNode {
  nodeType = 1;
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes: Record<string, string> = {};
  listeners: Record<string, Listener[]> = {};
  style: Record<string, string> = {};
  disabled = false;
  value = "";
  focused = false;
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
  focus() {
    this.focused = true;
  }
  find(predicate: (node: FakeNode) => boolean): FakeNode | undefined {
    if (predicate(this)) return this;
    for (const child of this.childNodes) {
      const found = child.find(predicate);
      if (found) return found;
    }
    return undefined;
  }
  findAll(predicate: (node: FakeNode) => boolean): FakeNode[] {
    return [...(predicate(this) ? [this] : []), ...this.childNodes.flatMap((child) => child.findAll(predicate))];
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

function installFakeDom() {
  Object.assign(globalThis, { document: doc, IS_REACT_ACT_ENVIRONMENT: true, self: globalThis });
  Object.defineProperty(globalThis, "window", {
    value: { document: doc, addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {}, event: undefined, location: { href: "http://localhost/" } },
    configurable: true,
  });
}

async function mount(props: ProjectLaunchProps) {
  installFakeDom();
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const container = new FakeNode("div", doc);
  const root = createRoot(container as unknown as Element);
  const render = (next: ProjectLaunchProps) => React.act(async () => root.render(<Flow {...next} />));
  await render(props);
  const button = (label: string) => container.find((node) => node.nodeName === "button" && node.textContent === label);
  const click = (label: string) =>
    React.act(async () => {
      const target = button(label);
      assert.ok(target, `button "${label}" is rendered`);
      const path: FakeNode[] = [];
      for (let node: FakeNode | null = target; node; node = node.parentNode) path.push(node);
      const event = { type: "click", button: 0, target, currentTarget: container, composedPath: () => path, stopPropagation() {}, preventDefault() {} };
      for (const listener of container.listeners.click ?? []) listener(event);
    });
  const steps = () => container.findAll((node) => node.getAttribute("data-launch-step") !== null).map((node) => [node.getAttribute("data-launch-step"), node.getAttribute("data-launch-status")]);
  return { container, button, click, render, steps, unmount: () => React.act(async () => root.unmount()) };
}

test("clicking 'Launch the project' shows Veqi's recap (name, target, MVP scope, stack) with Confirm focused, and runs nothing; Cancel brings the button back", async () => {
  const calls: string[] = [];
  const props: ProjectLaunchProps = { name: "Snapnotes", brief: brief(), suggestedRepository: "acme/snapnotes", start: async (repository) => (calls.push(repository), { ok: true }) };
  const view = await mount(props);
  await view.click("Launch the project");
  const text = view.container.textContent;
  for (const expected of ["Name", "Snapnotes", "Target", "University students", "MVP scope", "Upload a screenshot", "Search the notes", "Stack", "Next.js", "Vercel"]) assert.ok(text.includes(expected), `the recap names ${expected}`);
  assert.equal(view.button("Launch the project"), undefined, "no primary action competes with Confirm");
  assert.ok(view.button("Confirm")?.focused, "focus moves to Confirm");
  assert.deepEqual(calls, [], "nothing runs before the confirmation");

  await view.click("Cancel");
  assert.ok(view.container.textContent.includes("Cancelled"));
  assert.equal(view.button("Confirm"), undefined);
  assert.ok(view.button("Launch the project"), "the button is back");
  assert.deepEqual(calls, []);
  await view.unmount();
});

test("Confirm calls the launch with the repository; a failed step's 'Retry this step' calls it again and the same step message runs again, never a second one", async () => {
  const calls: string[] = [];
  const props: ProjectLaunchProps = { name: "Snapnotes", brief: brief(), suggestedRepository: "acme/snapnotes", start: async (repository) => (calls.push(repository), { ok: true }) };
  const view = await mount(props);
  await view.click("Launch the project");
  await view.click("Confirm");
  assert.deepEqual(calls, ["acme/snapnotes"]);

  // The server saved the failure; the page re-renders with it.
  const failed = launch({ status: "failed", step: "create_repo", message: "GitHub refused", state: { completed: ["create_project"], project: { id: "p-1", slug: "snapnotes" } } });
  await view.render({ ...props, launch: failed });
  assert.deepEqual(view.steps(), [
    ["create_project", "done"],
    ["create_repo", "failed"],
  ]);
  assert.ok(view.container.textContent.includes("I couldn't create the GitHub repository: GitHub refused."));

  await view.click("Retry this step");
  assert.deepEqual(calls, ["acme/snapnotes", "acme/snapnotes"], "the retry resumes the same launch");
  // The server resumes at the failed step: the project is not created again.
  await view.render({ ...props, launch: { ...failed, status: "running", message: undefined } });
  assert.deepEqual(view.steps(), [
    ["create_project", "done"],
    ["create_repo", "running"],
  ]);
  assert.equal(view.button("Retry this step"), undefined);
  await view.unmount();
});

test("a refused confirmation shows its error under the recap, which stays open", async () => {
  const props: ProjectLaunchProps = { name: "Snapnotes", brief: brief(), suggestedRepository: "", start: async () => ({ error: "Use owner/name or a github.com URL", field: "repository" }) };
  const view = await mount(props);
  await view.click("Launch the project");
  await view.click("Confirm");
  assert.ok(view.container.textContent.includes("Use owner/name or a github.com URL"));
  assert.ok(view.button("Confirm"));
  await view.unmount();
});
