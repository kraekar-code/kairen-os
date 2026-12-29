import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NotificationCenter } from "./notification-center";
import { bindOutsideDismiss, type DismissDocument, type DismissibleElement } from "./outside-dismiss";
import { AccountMenu } from "./topbar";

/**
 * The notification panel and the account menu close on a click or focus
 * outside them (Mission #296), while presses inside them, their summary
 * included, are left to their own handlers and the native toggle.
 */

type Listener = (event: Event) => void;

class FakeDocument implements DismissDocument {
  listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, listener: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }
  count(type: string) {
    return this.listeners.get(type)?.size ?? 0;
  }
  fire(type: string, target: object) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type, target } as unknown as Event);
  }
}

/** A `<details>` whose descendants are the given nodes; toggling it fires "toggle" like the browser. */
class FakeDetails implements DismissibleElement {
  private isOpen = false;
  private toggles = new Set<() => void>();
  constructor(readonly inside: object[]) {}
  get open() {
    return this.isOpen;
  }
  set open(value: boolean) {
    if (value === this.isOpen) return;
    this.isOpen = value;
    for (const listener of [...this.toggles]) listener();
  }
  contains(node: Node | null) {
    return node === (this as object) || this.inside.includes(node as object);
  }
  addEventListener(_type: "toggle", listener: () => void) {
    this.toggles.add(listener);
  }
  removeEventListener(_type: "toggle", listener: () => void) {
    this.toggles.delete(listener);
  }
}

function panel() {
  const summary = {};
  const row = {};
  const details = new FakeDetails([summary, row]);
  const doc = new FakeDocument();
  const cleanup = bindOutsideDismiss(details, doc);
  return { summary, row, details, doc, cleanup };
}

test("a pointer press outside the open panel and its trigger closes it", () => {
  const { details, doc } = panel();
  details.open = true;
  doc.fire("pointerdown", {});
  assert.equal(details.open, false);
});

test("focus moving outside the open panel closes it", () => {
  const { details, doc } = panel();
  details.open = true;
  doc.fire("focusin", {});
  assert.equal(details.open, false);
});

test("a press on an inner row is not an outside click: the panel stays open and the row's own click handler runs", () => {
  const { row, details, doc } = panel();
  details.open = true;
  let clicked = 0;
  const onRowClick = () => {
    clicked += 1;
    details.open = false;
  };
  doc.fire("pointerdown", row);
  assert.equal(details.open, true, "pointerdown inside keeps the panel open");
  onRowClick();
  assert.equal(clicked, 1);
  assert.equal(details.open, false, "the row closes the panel itself, as before");
});

test("a press on the summary is left to the native toggle", () => {
  const { summary, details, doc } = panel();
  details.open = true;
  doc.fire("pointerdown", summary);
  assert.equal(details.open, true);
});

test("the document listeners exist only while the panel is open, and the cleanup removes them", () => {
  const { details, doc, cleanup } = panel();
  assert.equal(doc.count("pointerdown"), 0);
  details.open = true;
  assert.equal(doc.count("pointerdown"), 1);
  assert.equal(doc.count("focusin"), 1);
  details.open = false;
  assert.equal(doc.count("pointerdown"), 0);
  details.open = true;
  cleanup();
  assert.equal(doc.count("pointerdown"), 0);
  assert.equal(doc.count("focusin"), 0);
});

test("opening one panel closes the other: the press on its trigger is outside the open one", () => {
  const bell = panel();
  const account = panel();
  const doc = new FakeDocument();
  bell.cleanup();
  account.cleanup();
  bindOutsideDismiss(bell.details, doc);
  bindOutsideDismiss(account.details, doc);
  account.details.open = true;
  doc.fire("pointerdown", bell.summary);
  assert.equal(account.details.open, false);
  bell.details.open = true;
  doc.fire("pointerdown", account.summary);
  assert.equal(bell.details.open, false);
});

test("both the notification panel and the account menu still render as closed <details> with their summary", () => {
  const noop = async () => {};
  for (const html of [
    renderToStaticMarkup(<NotificationCenter notifications={[]} unread={0} markReadAction={noop} markAllReadAction={noop} />),
    renderToStaticMarkup(<AccountMenu initial="K" handle="kairen@example.com" signOutAction={noop} />),
  ]) {
    assert.match(html, /^<details class="group relative"><summary/);
  }
});
