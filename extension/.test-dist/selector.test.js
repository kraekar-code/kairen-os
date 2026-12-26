"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const selector_js_1 = require("./selector.js");
function el(tagName, attributes = {}, children = []) {
    const node = {
        tagName: tagName.toUpperCase(),
        id: attributes.id ?? "",
        parentElement: null,
        children,
        getAttribute: (name) => attributes[name] ?? null,
    };
    for (const child of children)
        child.parentElement = node;
    return node;
}
function all(root) {
    return [root, ...root.children.flatMap(all)];
}
/** Uniqueness of the anchor forms the generator asks about: `#id`, `[id="…"]` and `tag[attr="…"]`. */
function uniqueIn(root) {
    return (selector) => {
        const id = /^#(.+)$/.exec(selector)?.[1] ?? /^\[id="(.+)"\]$/.exec(selector)?.[1];
        if (id !== undefined)
            return all(root).filter((n) => n.id === id).length === 1;
        const attr = /^([a-z0-9]+)\[([a-z-]+)="(.+)"\]$/.exec(selector);
        strict_1.default.ok(attr, `unexpected anchor ${selector}`);
        const [, tag, name, value] = attr;
        return all(root).filter((n) => n.tagName.toLowerCase() === tag && n.getAttribute(name) === value).length === 1;
    };
}
(0, node_test_1.test)("an element with a unique id is selected by it", () => {
    const button = el("button", { id: "save" });
    const root = el("html", {}, [el("body", {}, [el("div", {}, [button])])]);
    strict_1.default.equal((0, selector_js_1.cssSelector)(button, uniqueIn(root)), "#save");
});
(0, node_test_1.test)("the path is anchored at the nearest ancestor with a unique id, with nth-of-type among same-tag siblings", () => {
    const target = el("li");
    const root = el("html", {}, [el("body", {}, [el("ul", { id: "menu" }, [el("li"), target, el("li")])])]);
    strict_1.default.equal((0, selector_js_1.cssSelector)(target, uniqueIn(root)), "#menu > li:nth-of-type(2)");
});
(0, node_test_1.test)("a duplicated id is not trusted and a test attribute anchors instead", () => {
    const span = el("span", { id: "dup" });
    const card = el("section", { "data-testid": "pricing-card" }, [el("h2"), span]);
    const root = el("html", {}, [el("body", {}, [el("div", { id: "dup" }), card])]);
    strict_1.default.equal((0, selector_js_1.cssSelector)(span, uniqueIn(root)), 'section[data-testid="pricing-card"] > span');
});
(0, node_test_1.test)("without any anchor the path runs from html, and only class-free tags are used", () => {
    const second = el("p", { class: "text-sm css-1x2y" });
    const root = el("html", {}, [el("head"), el("body", {}, [el("main", {}, [el("p"), second])])]);
    strict_1.default.equal((0, selector_js_1.cssSelector)(second, uniqueIn(root)), "html > body > main > p:nth-of-type(2)");
});
(0, node_test_1.test)("an id that is not a plain identifier is quoted rather than escaped", () => {
    strict_1.default.equal((0, selector_js_1.idSelector)("main"), "#main");
    strict_1.default.equal((0, selector_js_1.idSelector)("1st"), '[id="1st"]');
    strict_1.default.equal((0, selector_js_1.idSelector)('a"b c'), '[id="a\\"b c"]');
    const target = el("div", { id: "1st" });
    const root = el("html", {}, [el("body", {}, [target])]);
    strict_1.default.equal((0, selector_js_1.cssSelector)(target, uniqueIn(root)), '[id="1st"]');
});
