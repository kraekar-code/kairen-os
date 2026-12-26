import assert from "node:assert/strict";
import test from "node:test";
import { DARK_THEME, LIGHT_THEME, PRESET_THEMES, type ThemePreference } from "../../lib/themes";

/**
 * Mission #294: mounts the account menu's Settings entry with react-dom/client
 * on a minimal fake DOM (the repo has no jsdom) and drives the overlay: open
 * and close, the Light/Dark/System mode, the light and dark palettes, the
 * Current palette and "Save changes".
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
  hasAttribute(name: string) {
    return name in this.attributes;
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
  closest(selector: string): FakeNode | null {
    if (this.nodeName === selector) return this;
    return this.parentNode?.closest(selector) ?? null;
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

const cssVariables: Record<string, string> = {};
const html = { style: { setProperty: (name: string, value: string) => (cssVariables[name] = value) }, dataset: {} as Record<string, string | undefined>, removeAttribute() {} };
const doc: Record<string, unknown> = {
  nodeType: 9,
  createElement: (name: string) => new FakeNode(name, doc),
  createElementNS: (_ns: string, name: string) => new FakeNode(name, doc),
  createTextNode: (text: string) => new FakeNode("#text", doc, text),
  addEventListener() {},
  removeEventListener() {},
  documentElement: html,
  activeElement: null,
};
const body = new FakeNode("body", doc);
doc.body = body;

const stored = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
};

const requests: { url: string; init?: RequestInit }[] = [];
let saveOk = true;
async function fakeFetch(url: string, init?: RequestInit) {
  requests.push({ url, init });
  if (init?.method === "POST") return { ok: saveOk, json: async () => ({}) };
  return { ok: true, json: async () => ({ themeId: null }) };
}

Object.assign(globalThis, { document: doc, IS_REACT_ACT_ENVIRONMENT: true, localStorage, fetch: fakeFetch });
Object.defineProperty(globalThis, "window", {
  value: { document: doc, addEventListener() {}, removeEventListener() {}, HTMLIFrameElement: class {}, event: undefined, location: { href: "http://localhost/" } },
  configurable: true,
});

const LIGHT_MODE: ThemePreference = { mode: "light", lightThemeId: "light", darkThemeId: "dark" };
let deviceDark = false;
Object.assign(globalThis, { matchMedia: () => ({ matches: deviceDark }) });

function reset(preference: ThemePreference = LIGHT_MODE, dark = false) {
  stored.clear();
  stored.set("kairen.theme", JSON.stringify(preference));
  deviceDark = dark;
  requests.length = 0;
  saveOk = true;
}

const storedPreference = () => JSON.parse(stored.get("kairen.theme")!) as ThemePreference;

async function mount() {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { SettingsLauncher } = await import("./settings-panel");
  const container = new FakeNode("div", doc);
  const root = createRoot(container as unknown as Element);
  await React.act(async () => {
    root.render(
      <details>
        <SettingsLauncher />
      </details>,
    );
  });
  const details = container.find((node) => node.nodeName === "details")!;
  details.setAttribute("open", "");

  const dialog = () => body.find((node) => node.attributes.role === "dialog");
  const overlay = () => body.find((node) => "data-settings-overlay" in node.attributes);
  const inDialog = (predicate: (node: FakeNode) => boolean, what: string) => {
    const found = dialog()?.find(predicate);
    assert.ok(found, `${what} is rendered`);
    return found;
  };
  const button = (label: string) => inDialog((node) => node.nodeName === "button" && (node.textContent === label || node.attributes["aria-label"] === label), `button "${label}"`);
  const card = (id: string) => inDialog((node) => node.attributes["data-theme-card"] === id, `the ${id} card`);
  const mode = (id: string) => inDialog((node) => node.attributes["data-theme-mode"] === id, `the ${id} mode`);
  const slots = () => dialog()!.findAll((node) => "data-palette-slot" in node.attributes).map((node) => node.attributes["data-palette-slot"]);
  const tokens = () =>
    dialog()!
      .findAll((node) => "data-token" in node.attributes)
      .map((tile) => ({ token: tile.attributes["data-token"], swatch: tile.childNodes[0].style.background, label: tile.childNodes[1].textContent, value: tile.childNodes[2].textContent }));

  // React listens on the root container and on the portal's container (body).
  const click = (node: FakeNode) =>
    React.act(async () => {
      const event = { type: "click", target: node, currentTarget: node, composedPath: () => [node], stopPropagation() {}, preventDefault() {} };
      const root = node.closest("body") ?? container;
      for (const listener of root.listeners.click ?? []) listener(event);
    });
  const open = () => click(container.find((node) => node.nodeName === "button" && node.textContent === "Settings")!);

  return { details, dialog, overlay, button, card, mode, slots, tokens, click, open, unmount: () => React.act(async () => root.unmount()) };
}

test("the account menu's Settings entry opens the overlay; ✕ and a click outside the panel close it", async () => {
  reset();
  const view = await mount();
  assert.equal(view.dialog(), undefined, "closed at first");

  await view.open();
  const dialog = view.dialog();
  assert.ok(dialog, "the panel opens");
  assert.equal(view.details.hasAttribute("open"), false, "the account menu folds away");
  assert.ok(dialog.textContent.includes("Account") && dialog.textContent.includes("Settings"));
  const tabs = dialog.findAll((node) => node.attributes.role === "tab");
  assert.deepEqual(tabs.map((tab) => [tab.textContent, tab.attributes["aria-selected"]]), [["Appearance", "true"], ["Agency", "false"], ["AI connection", "false"]]);
  assert.ok(view.button("Cancel") && view.button("Save changes"));

  await view.click(view.button("Close settings"));
  assert.equal(view.dialog(), undefined, "✕ closes it");

  await view.open();
  await view.click(view.dialog()!);
  assert.ok(view.dialog(), "a click inside the panel keeps it open");
  await view.click(view.overlay()!);
  assert.equal(view.dialog(), undefined, "a click on the backdrop closes it");
  await view.unmount();
});

test("the panel is 460 px wide from lg, full-screen below, and only its body scrolls", async () => {
  reset();
  const view = await mount();
  await view.open();
  const overlay = view.overlay()!.attributes.class.split(" ");
  for (const cls of ["fixed", "inset-0", "z-50", "flex", "justify-end"]) assert.ok(overlay.includes(cls), cls);
  const panel = view.dialog()!.attributes.class.split(" ");
  for (const cls of ["w-full", "h-dvh", "lg:w-[460px]", "flex-col"]) assert.ok(panel.includes(cls), cls);
  const scrollers = view.dialog()!.findAll((node) => (node.attributes.class ?? "").split(" ").includes("overflow-y-auto"));
  assert.equal(scrollers.length, 1);
  assert.ok("data-settings-body" in scrollers[0].attributes);
  for (const cls of ["min-h-0", "flex-1"]) assert.ok(scrollers[0].attributes.class.split(" ").includes(cls), cls);
  await view.unmount();
});

test("the Mode control offers Light, Dark and System, and shows only the palette the mode uses", async () => {
  reset();
  const view = await mount();
  await view.open();
  assert.deepEqual(
    ["light", "dark", "system"].map((id) => [view.mode(id).textContent, view.mode(id).attributes["aria-pressed"]]),
    [["Light", "true"], ["Dark", "false"], ["System", "false"]],
  );
  assert.deepEqual(view.slots(), ["light"]);
  assert.equal(view.card("light").attributes["aria-pressed"], "true");
  assert.equal(view.card("champagne").attributes["aria-pressed"], "false");
  assert.ok(view.card("light").textContent.startsWith("Default"), "the built-in palette is named Default");

  await view.click(view.mode("dark"));
  assert.deepEqual(view.slots(), ["dark"]);
  await view.click(view.mode("system"));
  assert.deepEqual(view.slots(), ["light", "dark"]);
  assert.ok(view.dialog()!.textContent.includes("Follows your device"));
  await view.unmount();
});

test("Dark mode previews the dark palette live; Cancel puts the opening preference back", async () => {
  reset();
  const view = await mount();
  await view.open();
  await view.click(view.mode("dark"));
  assert.equal(view.mode("dark").attributes["aria-pressed"], "true");
  assert.equal(html.dataset.theme, "dark");
  assert.equal(cssVariables["--background"], DARK_THEME.colors.background);
  assert.equal(cssVariables["--surface"], DARK_THEME.colors.surface);
  assert.deepEqual(storedPreference(), { ...LIGHT_MODE, mode: "dark" });
  assert.ok(view.dialog(), "no other modal, the panel stays open");
  assert.equal(requests.filter((r) => r.init?.method === "POST").length, 0, "nothing saved yet");

  await view.click(view.button("Cancel"));
  assert.equal(view.dialog(), undefined);
  assert.equal(html.dataset.theme, "light");
  assert.equal(cssVariables["--background"], LIGHT_THEME.colors.background);
  assert.deepEqual(storedPreference(), LIGHT_MODE);
  await view.unmount();
});

test("System shows the dark palette on a dark device and marks it in use; picking a palette previews it and fills the Current palette", async () => {
  reset({ mode: "system", lightThemeId: "light", darkThemeId: "dark" }, true);
  const view = await mount();
  await view.open();
  assert.equal(html.dataset.theme, "dark");
  const darkSlot = view.dialog()!.find((node) => node.attributes["data-palette-slot"] === "dark")!;
  const lightSlot = view.dialog()!.find((node) => node.attributes["data-palette-slot"] === "light")!;
  assert.ok(darkSlot.textContent.includes("In use now"));
  assert.ok(!lightSlot.textContent.includes("In use now"));

  const jade = PRESET_THEMES.find((theme) => theme.id === "slate-jade")!;
  await view.click(view.card("slate-jade"));
  assert.equal(view.card("slate-jade").attributes["aria-pressed"], "true");
  assert.ok(view.card("slate-jade").textContent.includes("Selected"));
  assert.equal(view.card("dark").attributes["aria-pressed"], "false");
  assert.equal(html.dataset.theme, "slate-jade");
  assert.equal(cssVariables["--accent"], jade.colors.accent);
  assert.ok(view.dialog()!.textContent.includes("Current palette · Slate & Jade"));

  const keys = ["background", "surface", "accent", "glow", "success", "warning", "info", "danger"] as const;
  assert.deepEqual(
    view.tokens(),
    keys.map((key) => ({ token: key, swatch: jade.colors[key], label: key, value: jade.colors[key] })),
  );

  await view.click(view.card("champagne"));
  assert.equal(html.dataset.theme, "slate-jade", "a light palette picked on a dark device is kept for daytime, not shown");
  assert.deepEqual(storedPreference(), { mode: "system", lightThemeId: "champagne", darkThemeId: "slate-jade" });
  await view.unmount();
});

test("Save changes posts the mode and both palettes to /api/owner/theme and closes; a failed save keeps the panel open", async () => {
  reset();
  const view = await mount();
  await view.open();
  await view.click(view.mode("system"));
  await view.click(view.card("midnight-ink"));
  saveOk = false;
  await view.click(view.button("Save changes"));
  assert.ok(view.dialog(), "stays open after a failed save");
  assert.ok(view.dialog()!.textContent.includes("could not be saved"));

  saveOk = true;
  requests.length = 0;
  await view.click(view.button("Save changes"));
  assert.deepEqual(
    requests.map((r) => [r.url, r.init?.method, r.init?.body]),
    [["/api/owner/theme", "POST", JSON.stringify({ mode: "system", lightThemeId: "light", darkThemeId: "midnight-ink" })]],
  );
  assert.equal(view.dialog(), undefined, "closes once saved");
  assert.equal(html.dataset.theme, "light", "the saved preference stays applied: a light device shows the light palette");
  await view.unmount();
});
