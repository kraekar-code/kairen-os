import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { IdeaLabPreference } from "@/lib/idea-lab/strategist";
import type { ActionState } from "./action-state";
import { IdeaLabSettings } from "./idea-lab-settings";

const noop = async (): Promise<ActionState> => ({ ok: true });
const NOW = Date.parse("2026-10-12T09:00:00.000Z");

function preference(id: string, kind: IdeaLabPreference["kind"], statement: string, derivedFromConceptId: string | null = null): IdeaLabPreference {
  return { id, kind, statement, derivedFromConceptId, updatedAt: "2026-10-12T08:00:00.000Z" };
}

test("/idea-lab/settings lists every preference with its kind, statement, Save, Delete and the concept it came from, then the theme list", () => {
  const preferences = [
    preference("p1", "dislikes", "Les marchés déjà très concurrentiels.", "c1"),
    preference("p2", "likes", "Les services pour le retail de luxe."),
    preference("p3", "constraint", "Pas plus de cinq heures par semaine.", "c2"),
  ];
  const html = renderToStaticMarkup(
    <IdeaLabSettings preferences={preferences} themes={["luxury", "salesforce"]} conceptTitles={{ c1: "Audit Salesforce" }} update={() => noop} remove={() => noop} saveThemes={noop} now={NOW} />,
  );
  for (const item of preferences) {
    assert.ok(html.includes(`data-preference="${item.id}"`), `missing ${item.id}`);
    assert.ok(html.includes(`value="${item.statement}"`), `missing ${item.statement}`);
  }
  assert.equal(html.match(/name="kind"/g)?.length, 3);
  assert.match(html, /<option value="dislikes" selected="">Dislikes<\/option>/);
  assert.match(html, /<option value="constraint" selected="">Constraint<\/option>/);
  assert.equal(html.match(/>Save</g)?.length, 3);
  assert.equal(html.match(/>Delete</g)?.length, 3);
  assert.match(html, /Learnt from “Audit Salesforce”/);
  assert.match(html, /name="themes"[^>]*>luxury\nsalesforce<\/textarea>/);
  assert.match(html, />Save themes</);
});

test("without a preference, the screen says so and still offers the theme list", () => {
  const html = renderToStaticMarkup(<IdeaLabSettings preferences={[]} themes={["luxury"]} conceptTitles={{}} update={() => noop} remove={() => noop} saveThemes={noop} now={NOW} />);
  assert.match(html, /No preference yet/);
  assert.match(html, /name="themes"/);
});

test("the Settings screen is reachable from /idea-lab and behind sign-in, and its actions authenticate first", () => {
  assert.ok(existsSync("src/app/(app)/idea-lab/settings/page.tsx"));
  assert.match(readFileSync("src/app/(app)/idea-lab/page.tsx", "utf8"), /href="\/idea-lab\/settings"/);
  assert.match(readFileSync("src/app/(app)/idea-lab/settings/page.tsx", "utf8"), /await currentUser\(\);/);
  // Under the (app) layout, which redirects a signed-out visitor to /login, and matched by the sign-in proxy.
  assert.match(readFileSync("src/app/(app)/layout.tsx", "utf8"), /if \(!user\) redirect\("\/login"\)/);
  const matcher = readFileSync("src/proxy.ts", "utf8").match(/matcher: \[([^\]]*)\]/)?.[1] ?? "";
  assert.match(matcher, /"\/idea-lab\/:path\*"/);
  const impl = readFileSync("src/app/(app)/actions-impl/ideas.ts", "utf8");
  for (const name of ["updatePreferenceAction", "deletePreferenceAction", "saveIdeaLabThemesAction"]) {
    assert.match(impl, new RegExp(`export async function ${name}\\([^)]*\\): Promise<ActionState> \\{\\n\\s+await ownerId\\(\\);`), name);
  }
});
