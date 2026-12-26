import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActionState } from "@/app/(app)/actions";
import { makeProject } from "@/lib/control-plane/testing";
import { ProjectForm } from "./ProjectForm";
import { categoryFromHash, SETTINGS_CATEGORIES, SettingsPanel, SettingsShell, type SettingsCategory } from "./settings-sidebar";

/** Mission #366: the Knowledge & settings category sidebar, and the General & Knowledge category. */

const action = async (): Promise<ActionState> => ({});
const PROJECT = makeProject({ brief: "Snapnotes turns screenshots into notes.", knowledge: "Use the App Router.", techStack: ["Next.js", "Postgres"], settings: { mergePolicy: "manual", maxParallelDevelopment: 2, maxCorrectionRounds: 3, designSystemPath: "docs/design/" } });

function page(initialCategory?: SettingsCategory): string {
  return renderToStaticMarkup(
    <SettingsShell initialCategory={initialCategory}>
      <SettingsPanel category="general">
        <p>General card</p>
      </SettingsPanel>
      <SettingsPanel category="integrations">
        <p>Integrations card</p>
      </SettingsPanel>
      <ProjectForm action={action} project={PROJECT} settingsFingerprint="abc123" submitLabel="Save" designSystemStatus="Found: 1,200 characters" />
    </SettingsShell>,
  );
}

/** The opening tag of the element carrying `attribute`. */
function tagWith(html: string, attribute: string): string {
  const tag = html.match(new RegExp(`<[a-z]+[^>]*${attribute}[^>]*>`))?.[0];
  assert.ok(tag, `an element with ${attribute}`);
  return tag;
}

test("the sidebar lists the five categories, General & Knowledge selected by default", () => {
  const html = page();
  assert.deepEqual(
    SETTINGS_CATEGORIES.map((category) => category.label),
    ["General & Knowledge", "Integrations", "SaaS & business", "Agent rules", "Deployment"],
  );
  assert.match(html, /<nav aria-label="Project settings sections"/);
  for (const category of SETTINGS_CATEGORIES) assert.match(html, new RegExp(`data-settings-category="${category.id}"`));
  const current = html.match(/<button[^>]*aria-current="page"[^>]*>/g) ?? [];
  assert.equal(current.length, 1);
  assert.match(current[0], /data-settings-category="general"/);
  assert.match(html, /<h2[^>]*>General &amp; Knowledge<\/h2>/);
});

test("only the selected category's cards and form sections show", () => {
  const general = page();
  assert.doesNotMatch(tagWith(general, 'data-settings-panel="general"'), /hidden/);
  assert.match(tagWith(general, 'data-settings-panel="integrations"'), /hidden=""/);
  assert.doesNotMatch(tagWith(general, 'data-settings-section="general"'), /hidden/);
  for (const other of ["integrations", "deployment", "saas", "agents"]) assert.match(tagWith(general, `data-settings-section="${other}"`), /hidden=""/);

  const integrations = page("integrations");
  assert.match(tagWith(integrations, 'data-settings-panel="general"'), /hidden=""/);
  assert.doesNotMatch(tagWith(integrations, 'data-settings-panel="integrations"'), /hidden/);
  assert.doesNotMatch(tagWith(integrations, 'data-settings-section="integrations"'), /hidden/);
  assert.match(tagWith(integrations, 'data-settings-section="general"'), /hidden=""/);
  assert.match(tagWith(integrations, 'data-settings-category="integrations"'), /aria-current="page"/);
});

test("General & Knowledge summarizes the brief, the design system path and status, with an Edit action", () => {
  const html = page();
  assert.match(html, /data-knowledge-summary=""/);
  assert.match(html, /Snapnotes turns screenshots into notes\./);
  assert.match(html, /docs\/design\//);
  assert.match(html, /Found: 1,200 characters/);
  assert.match(html, /<dd[^>]*font-normal[^>]*><span[^>]*>Use the App Router\.<\/span><\/dd>/, "the persistent context itself, in regular weight");
  assert.doesNotMatch(html, /19 characters/, "not its size");
  assert.doesNotMatch(html, /<dd[^>]*font-medium/, "summary values are not bold");
  assert.match(html, /Next\.js, Postgres/);
  assert.match(html, /<button type="button"[^>]*>Edit knowledge<\/button>/);
  // The editor is hidden, but its fields stay in the form so every save sends them unchanged.
  assert.match(tagWith(html, "data-knowledge-editor"), /hidden=""/);
  assert.match(html, /<textarea[^>]*name="brief"/);
  assert.match(html, /<textarea[^>]*name="knowledge"/);
  assert.match(html, /name="designSystemPath" value="docs\/design\/"/);
  assert.match(html, /<input type="hidden" name="revision" value="1"\/>/);
  assert.match(html, /<input type="hidden" name="settingsFingerprint" value="abc123"\/>/);
});

/** Mission #367: the repository settings in the Integrations category. */

const LINKED = makeProject({
  repository: { owner: "acme", name: "snapnotes", defaultBranch: "main" },
  settings: { mergePolicy: "manual", maxParallelDevelopment: 2, maxCorrectionRounds: 3, productionBranch: "production" },
});

function integrations(project = LINKED, githubConnected?: boolean): string {
  return renderToStaticMarkup(
    <SettingsShell initialCategory="integrations">
      <ProjectForm action={action} project={project} settingsFingerprint="abc123" submitLabel="Save" githubConnected={githubConnected} />
    </SettingsShell>,
  );
}

test("Integrations summarizes the repository, the main branch and the production branch, with an Edit action", () => {
  const html = integrations(LINKED, true);
  assert.match(html, /data-repository-summary=""/);
  assert.match(html, /acme\/snapnotes/);
  assert.match(html, />main</);
  assert.match(html, />production</);
  assert.match(html, /data-tone="success"[^>]*>.*Connected/);
  assert.match(html, /<button type="button"[^>]*>Edit repository<\/button>/);
  // The editor is hidden, with every repository field still in the one form, saved at the loaded revision.
  assert.match(tagWith(html, "data-repository-editor"), /hidden=""/);
  assert.match(html, /name="repository" value="acme\/snapnotes"/);
  assert.match(html, /name="defaultBranch" value="main"/);
  assert.match(html, /name="productionBranch" value="production"/);
  assert.match(html, /<input type="hidden" name="revision" value="1"\/>/);
  // The production branch moved here from the Deployment category.
  assert.equal(html.match(/name="productionBranch"/g)?.length, 1);
  assert.ok(html.indexOf('name="productionBranch"') < html.indexOf('data-settings-section="deployment"'));
});

test("a project without repository or production branch says so in the summary", () => {
  const html = integrations(makeProject(), false);
  assert.match(html, /No repository/);
  assert.match(html, /Not set/);
  assert.match(html, /None: production on every merge/);
});

test("outside the shell the project form shows every section and the knowledge fields directly", () => {
  for (const project of [undefined, PROJECT]) {
    const html = renderToStaticMarkup(<ProjectForm action={action} project={project} submitLabel="Save" />);
    assert.doesNotMatch(html, /hidden=""/);
    assert.doesNotMatch(html, /data-knowledge-summary|Edit knowledge|data-repository-summary|Edit repository/);
    assert.match(html, /name="repository"/);
    assert.match(html, /name="brief"/);
  }
});

test("a hash naming a category or one of its cards opens that category", () => {
  assert.equal(categoryFromHash("#saas"), "saas");
  assert.equal(categoryFromHash("#agents"), "agents");
  assert.equal(categoryFromHash("#customers"), "integrations");
  assert.equal(categoryFromHash("#customers"), "integrations");
  assert.equal(categoryFromHash("#github"), "integrations");
  assert.equal(categoryFromHash("#provisioning"), "integrations");
  assert.equal(categoryFromHash("#design-system"), "general");
  assert.equal(categoryFromHash(""), undefined);
  assert.equal(categoryFromHash("#nowhere"), undefined);
});

test("in the shell each category's Save sits inside the card of its fields, never in a block of its own", () => {
  const html = renderToStaticMarkup(
    <SettingsShell initialCategory="agents">
      <ProjectForm action={action} project={PROJECT} settingsFingerprint="abc123" submitLabel="Save" />
    </SettingsShell>,
  );
  const sections = html
    .split("<section")
    .slice(1)
    .map((part) => part.split("</section>")[0]);
  const withSave = sections.filter((section) => section.includes('type="submit"'));
  // One Save per category, each in a card that also holds fields.
  assert.equal(withSave.length, 5);
  for (const section of withSave) {
    assert.match(section, /<(input|select|textarea)\b/);
    assert.match(section, /data-settings-save=""/);
  }
  const rules = sections.find((section) => section.includes("Rules"));
  assert.ok(rules?.includes('name="mergePolicy"') && rules.includes('type="submit"'));
  // No Save after the last card: no standalone bar.
  assert.ok(!html.slice(html.lastIndexOf("</section>")).includes('type="submit"'));
});
