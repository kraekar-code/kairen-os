import assert from "node:assert/strict";
import test from "node:test";

/**
 * Mission #113: mounts JumpToLatest with react-dom/client on a minimal fake
 * DOM (the repo has no jsdom) to run its effects, the observer updates and the
 * click.
 */

type Listener = (event: unknown) => void;

class FakeNode {
  nodeType = 1;
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes: Record<string, string> = {};
  listeners: Record<string, Listener[]> = {};
  style: Record<string, string> = {};
  scrolls: ScrollIntoViewOptions[] = [];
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
  scrollIntoView(options: ScrollIntoViewOptions) {
    this.scrolls.push(options);
  }
  scrollTop = 0;
  scrollHeight = 1000;
  closest(selector: string): FakeNode | null {
    if (selector !== "[data-assistant-scroll]") return null;
    // The scroller is the test's outermost node.
    let node: FakeNode | null = this.parentNode;
    while (node?.parentNode) node = node.parentNode;
    return node;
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
  documentElement: { dataset: {}, removeAttribute() {} },
  activeElement: null,
};

const scrolled: { node: FakeNode; options: ScrollIntoViewOptions }[] = [];
const resizeListeners: Listener[] = [];
let reducedMotion = false;

type ObserverCallback = (entries: { isIntersecting: boolean }[]) => void;
const observers: { callback: ObserverCallback; options?: IntersectionObserverInit; target?: FakeNode; disconnected: boolean }[] = [];

class FakeObserver {
  record: (typeof observers)[number];
  constructor(callback: ObserverCallback, options?: IntersectionObserverInit) {
    this.record = { callback, options, disconnected: false };
    observers.push(this.record);
  }
  observe(target: FakeNode) {
    this.record.target = target;
  }
  disconnect() {
    this.record.disconnected = true;
  }
}

Object.assign(globalThis, {
  document: doc,
  IS_REACT_ACT_ENVIRONMENT: true,
  IntersectionObserver: FakeObserver,
});
const fakeWindow = {
  document: doc,
  innerHeight: 800,
  matchMedia: () => ({ matches: reducedMotion }),
  addEventListener: (type: string, listener: Listener) => {
    if (type === "resize") resizeListeners.push(listener);
  },
  removeEventListener: (type: string, listener: Listener) => {
    if (type === "resize") resizeListeners.splice(resizeListeners.indexOf(listener), 1);
  },
  HTMLIFrameElement: class {},
  event: undefined,
  location: { href: "http://localhost/" },
};
Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });

FakeNode.prototype.scrollIntoView = function scrollIntoView(this: FakeNode, options: ScrollIntoViewOptions) {
  scrolled.push({ node: this, options });
};

async function mount(hasMessages: boolean, extra: Record<string, unknown> = {}) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { JumpToLatest } = await import("./explore");
  const container = new FakeNode("div", doc);
  const root = createRoot(container as unknown as Element);
  await React.act(async () => {
    root.render(<JumpToLatest hasMessages={hasMessages} {...extra} />);
  });
  const update = (isIntersecting: boolean) =>
    React.act(async () => {
      observers.at(-1)?.callback([{ isIntersecting }]);
    });
  const click = () =>
    React.act(async () => {
      const button = container.find((node) => node.nodeName === "button");
      assert.ok(button, "the button is rendered");
      for (const listener of container.listeners.click ?? []) {
        listener({ type: "click", target: button, currentTarget: container, composedPath: () => [button, container], stopPropagation() {}, preventDefault() {} });
      }
    });
  const button = () => container.find((node) => node.nodeName === "button");
  return { container, button, update, click, unmount: () => React.act(async () => root.unmount()) };
}

test("a conversation with messages opens scrolled to its end, instantly", async () => {
  scrolled.length = 0;
  const view = await mount(true);
  assert.equal(scrolled.length, 1);
  assert.deepEqual(scrolled[0].options, { block: "end", behavior: "auto" });
  assert.equal(scrolled[0].node, view.container.find((node) => node.attributes["aria-hidden"] === "true"));
  await view.unmount();
});

test("an exploration with no messages stays at the top", async () => {
  scrolled.length = 0;
  const view = await mount(false);
  assert.equal(scrolled.length, 0);
  await view.unmount();
});

test("the observer margin is the viewport height in pixels, renewed on resize", async () => {
  observers.length = 0;
  const view = await mount(true);
  assert.equal(observers.at(-1)?.options?.rootMargin, "0px 0px 800px 0px");
  fakeWindow.innerHeight = 500;
  const React = await import("react");
  await React.act(async () => {
    for (const listener of [...resizeListeners]) listener({});
  });
  assert.equal(observers.at(0)?.disconnected, true);
  assert.equal(observers.at(-1)?.options?.rootMargin, "0px 0px 500px 0px");
  await view.unmount();
  assert.equal(observers.at(-1)?.disconnected, true);
  assert.equal(resizeListeners.length, 0);
  fakeWindow.innerHeight = 800;
});

test("the button shows when the end is far, hides when near, and a click scrolls smoothly", async () => {
  observers.length = 0;
  scrolled.length = 0;
  const view = await mount(true);
  assert.equal(view.button(), undefined);
  await view.update(false);
  const button = view.button();
  assert.ok(button);
  assert.equal(button.getAttribute("aria-label"), "Jump to latest");
  scrolled.length = 0;
  await view.click();
  assert.equal(scrolled.length, 1);
  assert.deepEqual(scrolled[0].options, { block: "end", behavior: "smooth" });
  await view.update(true);
  assert.equal(view.button(), undefined);
  await view.unmount();
});

test("a click scrolls instantly under prefers-reduced-motion", async () => {
  observers.length = 0;
  reducedMotion = true;
  const view = await mount(true);
  await view.update(false);
  scrolled.length = 0;
  await view.click();
  assert.deepEqual(scrolled[0].options, { block: "end", behavior: "auto" });
  reducedMotion = false;
  await view.unmount();
});

test("in a scrolling container: watches it at the threshold, does not scroll on arrival, reports near and jump", async () => {
  observers.length = 0;
  scrolled.length = 0;
  const scroller = new FakeNode("div", doc);
  const nears: boolean[] = [];
  let jumps = 0;
  const view = await mount(true, { scrollRoot: scroller, threshold: 100, onNearChange: (n: boolean) => nears.push(n), onJump: () => jumps++ });
  assert.equal(scrolled.length, 0);
  assert.equal(observers.at(-1)?.options?.root, scroller);
  assert.equal(observers.at(-1)?.options?.rootMargin, "0px 0px 100px 0px");
  await view.update(false);
  const button = view.button();
  assert.ok(button);
  assert.match(button.getAttribute("class") ?? "", /min-h-11 min-w-11/);
  assert.doesNotMatch(button.getAttribute("class") ?? "", /fixed/);
  scrolled.length = 0;
  await view.click();
  assert.equal(scrolled.length, 1);
  assert.equal(jumps, 1);
  await view.update(true);
  assert.deepEqual(nears, [false, true]);
  assert.equal(view.button(), undefined);
  await view.unmount();
});

test("the Assistant thread follows the stream near the bottom, freezes when far, and resumes near the bottom", async () => {
  observers.length = 0;
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AssistantThreadPane } = await import("./assistant-chat");
  const scroller = new FakeNode("div", doc);
  const container = new FakeNode("div", doc);
  scroller.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const message = (content: string) => ({ id: "a", role: "assistant" as const, content, proposals: [], status: "streaming" as const });
  const render = (content: string) =>
    React.act(async () => {
      root.render(<AssistantThreadPane messages={[message(content)]} confirm={async (s) => s} />);
    });
  await render("a");
  assert.equal(scroller.scrollTop, 1000, "arrives at the bottom");
  scroller.scrollHeight = 1200;
  await render("ab");
  assert.equal(scroller.scrollTop, 1200, "near the bottom: follows");
  // The owner scrolls up: the observer reports the end is far.
  await React.act(async () => {
    observers.at(-1)?.callback([{ isIntersecting: false }]);
  });
  scroller.scrollTop = 300;
  scroller.scrollHeight = 1400;
  await render("abc");
  assert.equal(scroller.scrollTop, 300, "far from the bottom: the position stays");
  assert.ok(container.find((node) => node.getAttribute("aria-label") === "Jump to latest"));
  // Scrolling back near the bottom resumes following.
  await React.act(async () => {
    observers.at(-1)?.callback([{ isIntersecting: true }]);
  });
  scroller.scrollHeight = 1600;
  await render("abcd");
  assert.equal(scroller.scrollTop, 1600);
  await React.act(async () => root.unmount());
});
