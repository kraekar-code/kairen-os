// CSS selector for the element the owner clicked in Comment mode. The
// developer reading the mission must find the element again, so the selector
// prefers what survives a rebuild: a unique id or test attribute on the
// element or its nearest such ancestor, then a tag/:nth-of-type path down to
// it. Class names are left out on purpose: CSS modules and Tailwind make them
// hashed or shared.

/** The part of a DOM Element the generator reads, so it runs on a fake tree in tests. */
export type SelectorNode = {
  readonly tagName: string;
  readonly id: string;
  readonly parentElement: SelectorNode | null;
  readonly children: ArrayLike<SelectorNode>;
  getAttribute(name: string): string | null;
};

/** Whether `selector` matches exactly one element of the page. */
export type UniqueCheck = (selector: string) => boolean;

export const STABLE_ATTRIBUTES = ["data-testid", "data-test", "data-cy", "data-qa"] as const;

const IDENT_RE = /^-?[A-Za-z_][\w-]*$/;

function quote(value: string): string {
  return `"${value.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\a ")}"`;
}

/** `#id` when the id is a plain identifier, else the attribute form, which needs no escaping rules. */
export function idSelector(id: string): string {
  return IDENT_RE.test(id) ? `#${id}` : `[id=${quote(id)}]`;
}

/** The selector that anchors the path at `node`, when one of its stable attributes is unique on the page. */
function anchor(node: SelectorNode, isUnique: UniqueCheck): string | undefined {
  const tag = node.tagName.toLowerCase();
  if (node.id) {
    const selector = idSelector(node.id);
    if (isUnique(selector)) return selector;
  }
  for (const name of STABLE_ATTRIBUTES) {
    const value = node.getAttribute(name);
    if (value) {
      const selector = `${tag}[${name}=${quote(value)}]`;
      if (isUnique(selector)) return selector;
    }
  }
  return undefined;
}

/** `tag`, with `:nth-of-type(n)` when a sibling shares the tag. */
function step(node: SelectorNode): string {
  const tag = node.tagName.toLowerCase();
  const parent = node.parentElement;
  if (!parent) return tag;
  const same = Array.from(parent.children).filter((child) => child.tagName === node.tagName);
  if (same.length === 1) return tag;
  return `${tag}:nth-of-type(${same.indexOf(node) + 1})`;
}

/** A selector that matches `element`, and only it, on the page `isUnique` checks against. */
export function cssSelector(element: SelectorNode, isUnique: UniqueCheck): string {
  const parts: string[] = [];
  for (let node: SelectorNode | null = element; node; node = node.parentElement) {
    const anchored = anchor(node, isUnique);
    if (anchored) {
      parts.unshift(anchored);
      return parts.join(" > ");
    }
    parts.unshift(step(node));
    if (node.tagName.toLowerCase() === "html") break;
  }
  return parts.join(" > ");
}
