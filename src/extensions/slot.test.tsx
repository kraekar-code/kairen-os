import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { integrationsDescription } from "@/components/control/settings-sidebar";
import { SlotOf, extensionIntegrationRows, opensIntegrations, type ScreenExtension } from "./slot";

const PROPS = { userId: "owner", slug: "shop" };
const extension = (id: string, slots: ScreenExtension["slots"], more: Partial<ScreenExtension> = {}): ScreenExtension => ({ id, slots, ...more });

test("a slot shows each extension's part, in their order, with the page's props", () => {
  const list = [extension("a", { "release-sync": ({ slug }) => <p>a:{slug}</p> }), extension("b", {}), extension("c", { "release-sync": () => <p>c</p> })];
  assert.equal(renderToStaticMarkup(<SlotOf name="release-sync" extensions={list} {...PROPS} />), "<p>a:shop</p><p>c</p>");
});

test("without an extension a slot shows nothing, the integrations have no row, and no query opens them", async () => {
  assert.equal(renderToStaticMarkup(<SlotOf name="project-overview" extensions={[]} {...PROPS} />), "");
  assert.deepEqual(await extensionIntegrationRows(PROPS, []), []);
  assert.equal(opensIntegrations({ a: "connected" }, []), false);
});

test("the Integrations category names the services it holds", () => {
  assert.equal(integrationsDescription([]), "GitHub, Vercel & Neon and Customers: the services this project is connected to.");
  assert.equal(integrationsDescription(["Acme"]), "GitHub, Vercel & Neon, Acme and Customers: the services this project is connected to.");
});
