import assert from "node:assert/strict";
import test from "node:test";
import React, { type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CLAUDE_CODE_HANDOFF_LABEL, ClaudeCodeHandoff } from "./claude-code-handoff";
import { bindOutsideDismiss, DismissibleDetails, type DismissDocument, type DismissibleElement } from "./outside-dismiss";

/**
 * The "Continue in Claude Code" menu shows the Claude logo as its trigger,
 * keeps its Terminal and Web links, and closes on a click outside it
 * (Mission #307).
 */

const links = { terminal: "claude-cli://open?repo=acme%2Fshop&q=hello", web: "https://claude.ai/code?repositories=acme%2Fshop&prompt=hello", prompt: "hello" };
const handoff = () => <ClaudeCodeHandoff links={links} repository="acme/shop" />;

test("the trigger is the Claude logo, named for assistive technology, with no visible text label", () => {
  const html = renderToStaticMarkup(handoff());
  const summary = html.match(/<summary[^>]*>([\s\S]*?)<\/summary>/);
  assert.ok(summary, "the menu has a summary");
  assert.match(summary[0], new RegExp(`aria-label="${CLAUDE_CODE_HANDOFF_LABEL}"`));
  assert.match(summary[1], /<img[^>]*src="\/brand\/claude.svg"/);
  assert.match(summary[1], /class="h-4 w-4 shrink-0"/);
  assert.doesNotMatch(summary[1].replace(/<[^>]*>/g, ""), /Continue in Claude/);
});

test("the menu still offers Terminal and Web, with the same links as before", () => {
  const html = renderToStaticMarkup(handoff());
  assert.match(html, /^<details class="group relative" data-claude-code-handoff="true"><summary/);
  assert.ok(html.includes(`href="${links.terminal.replace(/&/g, "&amp;")}"`));
  assert.match(html, /In the terminal/);
  assert.ok(html.includes(`href="${links.web.replace(/&/g, "&amp;")}" target="_blank" rel="noreferrer"`));
  assert.match(html, /On the web ↗/);
});

test("the menu is a details that dismisses itself on an outside click", () => {
  const element = ClaudeCodeHandoff({ links, repository: "acme/shop" }) as ReactElement;
  assert.equal(element.type, DismissibleDetails);
});

test("opening the menu and clicking outside it closes it without following either option", () => {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const doc: DismissDocument = {
    addEventListener: (type, listener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener: (type, listener) => listeners.get(type)?.delete(listener),
  };
  const fire = (type: string, target: object) => {
    for (const listener of [...(listeners.get(type) ?? [])]) listener({ type, target } as unknown as Event);
  };
  const summary = {};
  const terminal = {};
  const web = {};
  const toggles = new Set<() => void>();
  let open = false;
  const menu: DismissibleElement = {
    get open() {
      return open;
    },
    set open(value: boolean) {
      if (value === open) return;
      open = value;
      for (const listener of [...toggles]) listener();
    },
    contains: (node) => node === (menu as object) || [summary, terminal, web].includes(node as object),
    addEventListener: (_type, listener) => toggles.add(listener),
    removeEventListener: (_type, listener) => toggles.delete(listener),
  };
  bindOutsideDismiss(menu, doc);

  menu.open = true;
  fire("pointerdown", terminal);
  fire("pointerdown", web);
  fire("pointerdown", summary);
  assert.equal(menu.open, true, "presses on the options and the logo are left to them");

  fire("pointerdown", {});
  assert.equal(menu.open, false, "a press outside closes the menu");
  assert.equal(listeners.get("pointerdown")?.size ?? 0, 0, "the document listener goes once closed");
});
