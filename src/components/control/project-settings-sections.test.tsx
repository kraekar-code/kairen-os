import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PROVISIONING_STEPS } from "@/lib/control-plane/domain/types";
import type { ProvisioningStatusView } from "@/lib/control-plane/service";
import { makeProject } from "@/lib/control-plane/testing";
import { ProvisioningSettings } from "./ProjectForm";
import { ArchivedProjectCard, connectionStatus, DangerZone, GitHubConnectionCard, githubIntegrationStatus, IntegrationsOverview, PatchReleasesField, vercelIntegrationStatus } from "./project-settings-sections";

const noop = async () => ({});
const deleteControl = <button type="button">Delete project permanently</button>;

test("Knowledge & settings shows 'Patch releases' with Every merge, Daily and Weekly", () => {
  const html = renderToStaticMarkup(<PatchReleasesField project={makeProject()} selectClassName="input" />);
  assert.ok(html.includes("Patch releases"));
  assert.match(html, /<select id="patchReleaseCadence" name="patchReleaseCadence"/);
  assert.deepEqual([...html.matchAll(/<option value="([^"]+)"[^>]*>([^<]+)<\/option>/g)].map((match) => [match[1], match[2]]), [
    ["every-merge", "Every merge"],
    ["daily", "Daily"],
    ["weekly", "Weekly"],
  ]);
});

test("a project without a patch release cadence shows Every merge selected, and a saved one shows its own", () => {
  const legacy = makeProject();
  assert.equal(legacy.settings.patchReleaseCadence, undefined);
  assert.match(renderToStaticMarkup(<PatchReleasesField project={legacy} selectClassName="input" />), /<option value="every-merge" selected="">Every merge<\/option>/);
  const weekly = makeProject({ settings: { ...legacy.settings, patchReleaseCadence: "weekly" } });
  const html = renderToStaticMarkup(<PatchReleasesField project={weekly} selectClassName="input" />);
  assert.match(html, /<option value="weekly" selected="">Weekly<\/option>/);
  assert.doesNotMatch(html, /<option value="every-merge" selected/);
});

test("Knowledge & settings shows the GitHub sync button when GitHub is connected", () => {
  const html = renderToStaticMarkup(<GitHubConnectionCard description="Works on a/b" hasRepository connected testAction={noop} syncAction={noop} />);
  assert.ok(html.includes("Sync with GitHub"));
  assert.ok(html.includes("Test connection"));
});

test("the sync button is absent when GitHub is not connected", () => {
  const html = renderToStaticMarkup(<GitHubConnectionCard description="No token" hasRepository={false} connected={false} testAction={noop} syncAction={noop} />);
  assert.ok(!html.includes("Sync with GitHub"));
});

/** Mission #367: the Integrations category's statuses. */

const step = (status: "todo" | "done" | "failed", message?: string) => ({ status, message });
const provisioning = (statuses: ("todo" | "done" | "failed")[], configured = true): ProvisioningStatusView => ({
  configured,
  steps: Object.fromEntries(PROVISIONING_STEPS.map((name, index) => [name, step(statuses[index] ?? "todo", statuses[index] === "failed" ? "Vercel refused" : undefined)])) as ProvisioningStatusView["steps"],
});

test("the GitHub card shows its connection status beside its actions", () => {
  assert.match(renderToStaticMarkup(<GitHubConnectionCard description="Works on a/b" hasRepository connected testAction={noop} syncAction={noop} />), /data-tone="success"[^>]*>.*Connected/);
  assert.match(renderToStaticMarkup(<GitHubConnectionCard description="Bad token" hasRepository connected={false} testAction={noop} syncAction={noop} />), /data-tone="failed"[^>]*>.*Not connected/);
  assert.match(renderToStaticMarkup(<GitHubConnectionCard description="No repo" hasRepository={false} connected={false} testAction={noop} syncAction={noop} />), /No repository/);
});

test("Vercel's status reads not configured, failed, configured or not provisioned from the steps", () => {
  assert.deepEqual(vercelIntegrationStatus(provisioning([], false), true), { label: "Not configured", tone: "pending" });
  assert.deepEqual(vercelIntegrationStatus(provisioning(["done", "failed"]), true), { label: "Provisioning failed", tone: "failed" });
  assert.deepEqual(vercelIntegrationStatus(provisioning(["done", "done", "done", "done"]), true), { label: "Configured", tone: "success" });
  assert.deepEqual(vercelIntegrationStatus(provisioning([]), true), { label: "Not provisioned", tone: "warning" });
  assert.deepEqual(vercelIntegrationStatus(provisioning(["done"]), true), { label: "Partly provisioned", tone: "warning" });
  assert.deepEqual(vercelIntegrationStatus(provisioning([]), false), { label: "Needs a repository", tone: "pending" });
});

test("a failed provisioning shows its status, the failure and Retry in the Vercel card", () => {
  const html = renderToStaticMarkup(<ProvisioningSettings status={provisioning(["done", "failed"])} hasRepository provisionAction={async () => ({})} />);
  assert.match(html, /id="provisioning"/);
  assert.match(html, /data-tone="failed"[^>]*>.*Provisioning failed/);
  assert.match(html, /Vercel refused/);
  assert.match(html, /Réessayer/);
});

test("the overview lists each connection with its status, linking to its card", () => {
  const html = renderToStaticMarkup(
    <IntegrationsOverview
      items={[
        { id: "github", name: "GitHub", hint: "Repository", status: githubIntegrationStatus({ connected: true, hasRepository: true }) },
        { id: "provisioning", name: "Vercel & Neon", hint: "Hosting", status: vercelIntegrationStatus(provisioning(["failed"]), true) },
        { id: "backoffice", name: "Backoffice", hint: "Diagrams", status: connectionStatus(false) },
      ]}
    />,
  );
  assert.match(html, /Active connections/);
  for (const id of ["github", "provisioning", "backoffice"]) assert.match(html, new RegExp(`href="#${id}"`));
  assert.match(html, /GitHub.*Connected/);
  assert.match(html, /Vercel &amp; Neon.*Provisioning failed/);
  assert.match(html, /Backoffice.*Not configured/);
  assert.doesNotMatch(html, /#[0-9a-f]{3,6}\b|rgb\(|hsl\(/i, "no hardcoded colors");
});

test("the Danger zone holds the Archive button next to permanent deletion, in danger tokens", () => {
  const html = renderToStaticMarkup(<DangerZone projectName="Kairen" archived={false} archiveAction={noop} deleteControl={deleteControl} />);
  assert.ok(html.includes("Danger zone"));
  assert.ok(html.indexOf("Archive project") < html.indexOf("Delete project permanently"), "archive sits beside delete");
  assert.match(html, /<button[^>]*class="[^"]*text-danger-strong[^"]*"[^>]*>Archive project<\/button>/);
  assert.match(html, /border-danger-border/);
  assert.doesNotMatch(html, /#[0-9a-f]{3,6}\b|rgb\(|hsl\(/i, "no hardcoded colors");
});

test("Archive opens a confirmation dialog naming the project, with a Cancel that archives nothing", () => {
  const html = renderToStaticMarkup(<DangerZone projectName="Kairen" archived={false} archiveAction={noop} deleteControl={deleteControl} />);
  assert.match(html, /<dialog[^>]*role="alertdialog"/);
  assert.ok(html.includes("<strong>Kairen</strong>"), "the dialog names the project");
  // Cancel is a plain button (it only closes the dialog); only the confirm button submits the archive form.
  assert.match(html, /<button type="button"[^>]*>Cancel<\/button>/);
  assert.match(html, /<button type="submit"[^>]*>Archive project<\/button>/);
  assert.equal(html.match(/type="submit"/g)?.length, 1, "one way to archive: confirming");
  assert.match(html, /<button type="button"[^>]*>Archive project<\/button>/, "the trigger itself does not submit");
});

test("an archived project offers Unarchive plainly, with no Archive button, danger styling or confirmation", () => {
  const card = renderToStaticMarkup(<ArchivedProjectCard unarchiveAction={noop} />);
  assert.ok(card.includes("Unarchive"));
  assert.ok(!card.includes("danger"), "no danger styling");
  assert.ok(!card.includes("<dialog"), "no confirmation dialog");
  const zone = renderToStaticMarkup(<DangerZone projectName="Kairen" archived archiveAction={noop} deleteControl={deleteControl} />);
  assert.ok(!zone.includes("Archive project"), "no Archive button once archived");
  assert.ok(!zone.includes("<dialog"));
  assert.ok(zone.includes("Delete project permanently"), "deletion stays");
});
