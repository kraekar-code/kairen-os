import assert from "node:assert/strict";
import { test } from "node:test";
import { cssSelector, idSelector, type SelectorNode } from "./selector.js";

type FakeNode = SelectorNode & { children: FakeNode[]; parentElement: FakeNode | null };

function el(tagName: string, attributes: Record<string, string> = {}, children: FakeNode[] = []): FakeNode {
  const node: FakeNode = {
    tagName: tagName.toUpperCase(),
    id: attributes.id ?? "",
    parentElement: null,
    children,
    getAttribute: (name) => attributes[name] ?? null,
  };
  for (const child of children) child.parentElement = node;
  return node;
}

function all(root: FakeNode): FakeNode[] {
  return [root, ...root.children.flatMap(all)];
}

/** Uniqueness of the anchor forms the generator asks about: `#id`, `[id="…"]` and `tag[attr="…"]`. */
function uniqueIn(root: FakeNode) {
  return (selector: string): boolean => {
    const id = /^#(.+)$/.exec(selector)?.[1] ?? /^\[id="(.+)"\]$/.exec(selector)?.[1];
    if (id !== undefined) return all(root).filter((n) => n.id === id).length === 1;
    const attr = /^([a-z0-9]+)\[([a-z-]+)="(.+)"\]$/.exec(selector);
    assert.ok(attr, `unexpected anchor ${selector}`);
    const [, tag, name, value] = attr;
    return all(root).filter((n) => n.tagName.toLowerCase() === tag && n.getAttribute(name) === value).length === 1;
  };
}

test("an element with a unique id is selected by it", () => {
  const button = el("button", { id: "save" });
  const root = el("html", {}, [el("body", {}, [el("div", {}, [button])])]);
  assert.equal(cssSelector(button, uniqueIn(root)), "#save");
});

test("the path is anchored at the nearest ancestor with a unique id, with nth-of-type among same-tag siblings", () => {
  const target = el("li");
  const root = el("html", {}, [el("body", {}, [el("ul", { id: "menu" }, [el("li"), target, el("li")])])]);
  assert.equal(cssSelector(target, uniqueIn(root)), "#menu > li:nth-of-type(2)");
});

test("a duplicated id is not trusted and a test attribute anchors instead", () => {
  const span = el("span", { id: "dup" });
  const card = el("section", { "data-testid": "pricing-card" }, [el("h2"), span]);
  const root = el("html", {}, [el("body", {}, [el("div", { id: "dup" }), card])]);
  assert.equal(cssSelector(span, uniqueIn(root)), 'section[data-testid="pricing-card"] > span');
});

test("without any anchor the path runs from html, and only class-free tags are used", () => {
  const second = el("p", { class: "text-sm css-1x2y" });
  const root = el("html", {}, [el("head"), el("body", {}, [el("main", {}, [el("p"), second])])]);
  assert.equal(cssSelector(second, uniqueIn(root)), "html > body > main > p:nth-of-type(2)");
});

test("an id that is not a plain identifier is quoted rather than escaped", () => {
  assert.equal(idSelector("main"), "#main");
  assert.equal(idSelector("1st"), '[id="1st"]');
  assert.equal(idSelector('a"b c'), '[id="a\\"b c"]');
  const target = el("div", { id: "1st" });
  const root = el("html", {}, [el("body", {}, [target])]);
  assert.equal(cssSelector(target, uniqueIn(root)), '[id="1st"]');
});
