import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectFlags, type ProjectFlagsActions } from "./project-flags";
import type { FeatureFlagRow, FeatureFlagsView } from "@/lib/control-plane/feature-flags-admin";

/** The Flags page (Kairen Mission #273), as a hierarchical registry (Kairen Mission #289). */

const done = async () => ({ ok: true, message: "" });
const actions: ProjectFlagsActions = { toggle: done, rename: done, ungroup: done, create: done, acceptProposal: done, dismissProposal: done, refresh: done, acceptAdditions: done, dismissAdditions: done };
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]);

const row = (name: string, fields: Partial<FeatureFlagRow> = {}): FeatureFlagRow => ({ name, qa: "off", pendingRelease: false, subOptions: [], ...fields });

const withProduction: FeatureFlagsView = {
  status: "ok",
  repository: "acme/storefront@main",
  defaultBranch: "main",
  productionBranch: "production",
  revision: 7,
  groups: [
    { id: "g2", name: "Veqi Assistant", order: 1, flags: ["ren-attention-cards"] },
    { id: "g1", name: "Billing & Invoicing", order: 0, flags: ["billing-invoicing", "gone-flag"] },
  ],
  rows: [
    row("billing-invoicing", {
      production: "off",
      plannedProduction: "on",
      qa: "on",
      pendingRelease: true,
      deliverable: "Invoicing",
      pendingActivation: true,
      subOptions: [
        { name: "auto-send-receipts", description: "e-mails a PDF receipt on payment", qa: "on", production: "off", plannedProduction: "on", pendingRelease: true },
        { name: "recurring-only", qa: "off", production: "absent", plannedProduction: "off", pendingRelease: true },
      ],
    }),
    row("cockpit-overview", { qa: "on", production: "on", plannedProduction: "on", description: "The overview cockpit" }),
    row("ren-attention-cards", { qa: "on", production: "on", plannedProduction: "on" }),
  ],
};

test("flags show in the owner's macro-feature groups, in order, then Ungrouped, each group a collapsible header with its count, release-flag pill, Rename and Ungroup", () => {
  const html = renderToStaticMarkup(<ProjectFlags slug="storefront" view={withProduction} actions={actions} />);
  const plain = text(html);
  assert.ok(plain.includes("Flags"));
  assert.ok(plain.indexOf("Billing &amp; Invoicing") < plain.indexOf("Veqi Assistant"), "groups follow their order");
  assert.ok(plain.indexOf("Veqi Assistant") < plain.indexOf("Ungrouped flags"), "Ungrouped comes last");
  assert.equal(html.match(/aria-expanded="true" aria-controls=/g)?.length, 2, "both groups open by default, each header a disclosure");
  // A flag a group names but the default branch does not declare is left out of the count.
  assert.ok(plain.includes("Billing &amp; Invoicing 1 flag "));
  assert.ok(!plain.includes("gone-flag"));
  assert.match(html, /data-release-flag="billing-invoicing"/);
  assert.equal(html.match(/data-release-flag=/g)?.length, 1, "only the group holding a release flag gets the pill");
  assert.equal(buttons(html).filter((label) => label === "Rename").length, 2);
  assert.equal(buttons(html).filter((label) => label === "Ungroup").length, 2);
  // The ungrouped flag sits in the Ungrouped section, with its description.
  const ungrouped = html.slice(html.indexOf('aria-label="Ungrouped flags"'));
  assert.ok(ungrouped.includes('data-flag="cockpit-overview"'));
  assert.ok(text(ungrouped).includes("The overview cockpit"));
  assert.ok(plain.includes("+ Create a macro-feature group"));
});

test("each row shows QA and Production chips, the deliverable linked to Releases, the next-release note and a Turn on/off button; sub-options nest under their flag", () => {
  const html = renderToStaticMarkup(<ProjectFlags slug="storefront" view={withProduction} actions={actions} />);
  const plain = text(html);
  assert.ok(plain.includes("QA (main)"));
  assert.ok(plain.includes("Production (production)"));
  assert.ok(html.includes('href="/projects/storefront/releases"'));
  assert.ok(plain.includes("Release flag of Invoicing"));
  assert.ok(plain.includes("Pending activation on the next release"));

  const billing = html.slice(html.indexOf('data-flag="billing-invoicing"'), html.indexOf("Veqi Assistant</span>"));
  // The flag, then its two sub-options, nested in their own list under it.
  assert.match(billing, /aria-label="Sub-options of billing-invoicing"/);
  assert.ok(billing.indexOf('data-sub-option="auto-send-receipts"') < billing.indexOf('data-sub-option="recurring-only"'));
  assert.match(billing, /data-sub-option="recurring-only"[^>]*before:border-l/, "a connector line ties the sub-option to its flag");
  assert.ok(text(billing).includes("Sub-option — e-mails a PDF receipt on payment"));
  assert.deepEqual([...billing.matchAll(/data-flag-state="(\w+)"[^>]*>([^<]*)</g)].map((match) => match[2]), ["QA On", "Prod Off", "QA On", "Prod Off", "QA Off", "Absent"]);
  assert.equal(text(billing).match(/Arrive en production à la prochaine release/g)?.length, 3);
  assert.deepEqual(buttons(billing), ["Turn off", "Turn off", "Turn on"]);

  // QA and production agree: no note.
  const veqi = html.slice(html.indexOf('data-flag="ren-attention-cards"'));
  assert.ok(!text(veqi).includes("Arrive en production"));
});

test("a release flag whose production value differs from QA says it arrives at the next release, naming the planned value when it is not QA's", () => {
  const view: FeatureFlagsView = {
    ...withProduction,
    groups: [],
    rows: [row("footage-edit", { qa: "off", production: "on", plannedProduction: "off", deliverable: "Footage editor", pendingRelease: true }), row("qa-only", { qa: "on", production: "on", plannedProduction: "off", pendingRelease: true })],
  };
  const plain = text(renderToStaticMarkup(<ProjectFlags slug="storefront" view={view} actions={actions} />));
  assert.ok(plain.includes("Release flag of Footage editor"));
  assert.ok(plain.includes("Arrive en production à la prochaine release "));
  assert.ok(plain.includes("Arrive en production à la prochaine release (Off)"));
});

test("without a production branch, no Production column and a note says production follows the default branch", () => {
  const html = renderToStaticMarkup(<ProjectFlags slug="storefront" actions={actions} view={{ status: "ok", repository: "acme/storefront@main", defaultBranch: "main", revision: 1, groups: [], rows: [row("footage-edit", { pendingRelease: false })] }} />);
  const plain = text(html);
  assert.ok(!plain.includes("Production ("));
  assert.ok(!plain.includes("Prod "));
  assert.ok(plain.includes("Production follows the default branch (main)"));
  assert.ok(!plain.includes("Arrive en production"));
  assert.ok(buttons(html).includes("Turn on"));
});

test("a pending Release Manager proposal shows as a banner with its groups, the flags it moves, and Dismiss and Accept, above the groups", () => {
  const proposal = {
    groups: [
      { name: "Billing & Invoicing", flags: ["billing-invoicing", "cockpit-overview"] },
      { name: "Veqi Assistant", flags: ["ren-attention-cards"] },
    ],
    rationale: "Both gate the same deliverable and ship together.",
    proposedAt: "2026-10-14T00:00:00.000Z",
  };
  const html = renderToStaticMarkup(<ProjectFlags slug="storefront" view={{ ...withProduction, proposal }} actions={actions} />);
  const plain = text(html);
  assert.match(html, /data-flag-group-proposal/);
  assert.ok(plain.includes("The Release Manager suggests a regrouping. Both gate the same deliverable and ship together. 1 flag affected."), plain);
  assert.ok(plain.includes("Billing &amp; Invoicing : billing-invoicing, cockpit-overview"));
  assert.deepEqual(buttons(html).filter((label) => label === "Dismiss" || label === "Accept"), ["Dismiss", "Accept"]);
  assert.ok(html.indexOf("data-flag-group-proposal") < html.indexOf('aria-label="Ungrouped flags"'));

  const without = renderToStaticMarkup(<ProjectFlags slug="storefront" view={withProduction} actions={actions} />);
  assert.ok(!without.includes("data-flag-group-proposal"), "no proposal, no banner");
  assert.ok(!buttons(without).includes("Accept"));
});

test("without a repository, or when GitHub fails, an explanatory message and no control at all", () => {
  const none = renderToStaticMarkup(<ProjectFlags slug="storefront" actions={actions} view={{ status: "no-repository" }} />);
  assert.ok(text(none).includes("Connectez un dépôt pour gérer ses feature flags."));
  assert.ok(!none.includes("<button"));

  const failed = renderToStaticMarkup(<ProjectFlags slug="storefront" actions={actions} view={{ status: "error", message: "Could not read feature-flags.json on main: 500" }} />);
  assert.ok(text(failed).includes("Could not read feature-flags.json on main"));
  assert.ok(!failed.includes("<button"));
  assert.ok(!text(failed).includes("Create a macro-feature group"));
});
