"use strict";
// CSS selector for the element the owner clicked in Comment mode. The
// developer reading the mission must find the element again, so the selector
// prefers what survives a rebuild: a unique id or test attribute on the
// element or its nearest such ancestor, then a tag/:nth-of-type path down to
// it. Class names are left out on purpose: CSS modules and Tailwind make them
// hashed or shared.
Object.defineProperty(exports, "__esModule", { value: true });
exports.STABLE_ATTRIBUTES = void 0;
exports.idSelector = idSelector;
exports.cssSelector = cssSelector;
exports.STABLE_ATTRIBUTES = ["data-testid", "data-test", "data-cy", "data-qa"];
const IDENT_RE = /^-?[A-Za-z_][\w-]*$/;
function quote(value) {
    return `"${value.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\a ")}"`;
}
/** `#id` when the id is a plain identifier, else the attribute form, which needs no escaping rules. */
function idSelector(id) {
    return IDENT_RE.test(id) ? `#${id}` : `[id=${quote(id)}]`;
}
/** The selector that anchors the path at `node`, when one of its stable attributes is unique on the page. */
function anchor(node, isUnique) {
    const tag = node.tagName.toLowerCase();
    if (node.id) {
        const selector = idSelector(node.id);
        if (isUnique(selector))
            return selector;
    }
    for (const name of exports.STABLE_ATTRIBUTES) {
        const value = node.getAttribute(name);
        if (value) {
            const selector = `${tag}[${name}=${quote(value)}]`;
            if (isUnique(selector))
                return selector;
        }
    }
    return undefined;
}
/** `tag`, with `:nth-of-type(n)` when a sibling shares the tag. */
function step(node) {
    const tag = node.tagName.toLowerCase();
    const parent = node.parentElement;
    if (!parent)
        return tag;
    const same = Array.from(parent.children).filter((child) => child.tagName === node.tagName);
    if (same.length === 1)
        return tag;
    return `${tag}:nth-of-type(${same.indexOf(node) + 1})`;
}
/** A selector that matches `element`, and only it, on the page `isUnique` checks against. */
function cssSelector(element, isUnique) {
    const parts = [];
    for (let node = element; node; node = node.parentElement) {
        const anchored = anchor(node, isUnique);
        if (anchored) {
            parts.unshift(anchored);
            return parts.join(" > ");
        }
        parts.unshift(step(node));
        if (node.tagName.toLowerCase() === "html")
            break;
    }
    return parts.join(" > ");
}
