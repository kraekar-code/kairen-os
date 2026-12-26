import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActionState } from "@/app/(app)/actions";
import { makeProject } from "@/lib/control-plane/testing";
import { ProjectForm } from "./ProjectForm";
import { DangerZone } from "./project-settings-sections";
import { categoryFromHash, SETTINGS_CATEGORIES, SettingsShell, type SettingsCategory } from "./settings-sidebar";

/** Mission #368: every setting of the pre-redesign page sits in exactly one category. */

const action = async (): Promise<ActionState> => ({});
const PROJECT = makeProject({ businessContext: { stage: "launched", targetCustomer: "Indie founders", plannedPrice: "$29/month", currentRevenue: "$1,200 MRR" } });

/** Every field of the project form before the redesign, and the category that now holds it. */
const FORM_FIELDS: Record<string, SettingsCategory> = {
  name: "general",
  slug: "general",
  description: "general",
  status: "general",
  brief: "general",
  knowledge: "general",
  techStack: "general",
  designSystemPath: "general",
  repository: "integrations",
  defaultBranch: "integrations",
  createRepository: "integrations",
  productionBranch: "integrations",
  businessStage: "saas",
  businessTargetCustomer: "saas",
  businessPlannedPrice: "saas",
  businessCurrentRevenue: "saas",
  mergePolicy: "agents",
  maxParallelDevelopment: "agents",
  maxCorrectionRounds: "agents",
  defaultTrack: "agents",
  releasePolicy: "agents",
  missionCostLimitUsd: "agents",
  developerBilling: "agents",
  previewUrl: "deployment",
  productionUrl: "deployment",
  currentVersion: "deployment",
  patchReleaseCadence: "deployment",
};

/** The cards of the settings page outside the form, and the category whose panel holds each. */
const PAGE_CARDS: Record<string, SettingsCategory> = {
  "<IntegrationsOverview": "integrations",
  "<GitHubConnectionCard": "integrations",
  "<ProvisioningSettings": "integrations",
  '<ExtensionSlot name="settings-integrations"': "integrations",
  "<CustomersConnectionSettings": "integrations",
  'id="design-system"': "general",
  "<ProjectImagesSettings": "general",
  "<ProjectSaasSettings": "saas",
  "<ArchivedProjectCard": "deployment",
  "<DangerZone": "deployment",
  "<DeleteProjectDialog": "deployment",
};

/** The form's field names by the category of the section holding them. */
function fieldsByCategory(selected: SettingsCategory): Map<string, SettingsCategory[]> {
  const html = renderToStaticMarkup(
    <SettingsShell initialCategory={selected}>
      <ProjectForm action={action} project={PROJECT} settingsFingerprint="abc123" submitLabel="Save" />
    </SettingsShell>,
  );
  const found = new Map<string, SettingsCategory[]>();
  for (const chunk of html.split("<section").slice(1)) {
    const category = chunk.match(/^[^>]*data-settings-section="([a-z]+)"/)?.[1] as SettingsCategory | undefined;
    if (!category) continue;
    for (const [, name] of chunk.matchAll(/ name="([A-Za-z]+)"/g)) found.set(name, [...(found.get(name) ?? []), category]);
  }
  return found;
}

test("every form setting of the pre-redesign page is in exactly one category", () => {
  const found = fieldsByCategory("general");
  for (const [field, category] of Object.entries(FORM_FIELDS)) assert.deepEqual(found.get(field), [category], field);
});

test("each category shows its own settings and hides the others'", () => {
  for (const { id } of SETTINGS_CATEGORIES) {
    const html = renderToStaticMarkup(
      <SettingsShell initialCategory={id}>
        <ProjectForm action={action} project={PROJECT} settingsFingerprint="abc123" submitLabel="Save" />
      </SettingsShell>,
    );
    for (const chunk of html.split("<section").slice(1)) {
      const tag = chunk.slice(0, chunk.indexOf(">"));
      const category = tag.match(/data-settings-section="([a-z]+)"/)?.[1];
      if (!category) continue;
      assert.equal(/hidden=""/.test(tag), category !== id, `${category} section while ${id} is selected`);
    }
  }
});

test("every card of the settings page sits in one category's panel", () => {
  const page = readFileSync(path.join(process.cwd(), "src/app/(app)/projects/[slug]/settings/page.tsx"), "utf8");
  const panels = page.split('<SettingsPanel category="').slice(1).map((chunk) => ({ category: chunk.slice(0, chunk.indexOf('"')), body: chunk.slice(0, chunk.indexOf("</SettingsPanel>")) }));
  for (const [card, category] of Object.entries(PAGE_CARDS)) {
    const holders = panels.filter((panel) => panel.body.includes(card)).map((panel) => panel.category);
    assert.deepEqual(holders, [category], card);
  }
});

test("SaaS & business shows stage, target customer, planned price and current revenue, saved with the form's revision", () => {
  const html = renderToStaticMarkup(
    <SettingsShell initialCategory="saas">
      <ProjectForm action={action} project={PROJECT} settingsFingerprint="abc123" submitLabel="Save" />
    </SettingsShell>,
  );
  assert.match(html, new RegExp(`<input type="hidden" name="revision" value="${PROJECT.revision}"/>`));
  assert.match(html, /<option value="launched" selected="">Launched<\/option>/);
  assert.match(html, /name="businessTargetCustomer"[^>]*value="Indie founders"/);
  assert.match(html, /name="businessPlannedPrice"[^>]*value="\$29\/month"/);
  assert.match(html, /name="businessCurrentRevenue"[^>]*value="\$1,200 MRR"/);
});

test("Deployment holds the patch release cadence with Every merge, Daily and Weekly", () => {
  const html = renderToStaticMarkup(
    <SettingsShell initialCategory="deployment">
      <ProjectForm action={action} project={PROJECT} settingsFingerprint="abc123" submitLabel="Save" />
    </SettingsShell>,
  );
  const section = html.split("<section").find((chunk) => chunk.includes('name="patchReleaseCadence"'));
  assert.ok(section);
  assert.match(section, /data-settings-section="deployment"/);
  assert.doesNotMatch(section.slice(0, section.indexOf(">")), /hidden/);
  for (const label of ["Every merge", "Daily", "Weekly"]) assert.match(section, new RegExp(`>${label}</option>`));
});

test("the project settings page has no per-project agent instructions or team section", () => {
  const page = readFileSync(path.join(process.cwd(), "src/app/(app)/projects/[slug]/settings/page.tsx"), "utf8");
  assert.doesNotMatch(page, /AgentInstructions|TeamEditor|saveTeam/);
  assert.equal(categoryFromHash("#agent-instructions"), undefined);
});

test("the Danger zone opens its category from a link", () => {
  assert.equal(categoryFromHash("#danger-zone"), "deployment");
  const html = renderToStaticMarkup(<DangerZone projectName="Snapnotes" archived={false} archiveAction={async () => undefined} deleteControl={<button type="button">Delete</button>} />);
  assert.match(html, /<section id="danger-zone"/);
});
