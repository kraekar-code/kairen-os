import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FlagAdditionProposalBanner } from "./flags/flag-addition-proposal";
import { RefreshFlagsView } from "./flags/refresh-flags";
import { ProjectFlags, type ProjectFlagsActions } from "./project-flags";
import type { FeatureFlagsView } from "@/lib/control-plane/feature-flags-admin";
import type { FlagAdditionProposal } from "@/lib/control-plane/domain/types";

/** "Refresh feature flags" and its proposal on the Flags page (Kairen Mission #332). */

const done = async () => ({ ok: true, message: "" });
const actions: ProjectFlagsActions = { toggle: done, rename: done, ungroup: done, create: done, acceptProposal: done, dismissProposal: done, refresh: done, acceptAdditions: done, dismissAdditions: done };
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]);

const proposal: FlagAdditionProposal = {
  changes: [
    { kind: "add", flag: "billing-export", file: "feature-flags/billing-export.json", description: "Exports invoices as CSV.", subOptions: [{ name: "csv", description: "CSV files" }], group: "Billing & Invoicing" },
    { kind: "modify", flag: "invoicing", file: "feature-flags/invoicing.json", description: "", subOptions: [{ name: "recurring", description: "Recurring invoices" }], group: "" },
  ],
  rationale: "CSV export ships ungated.",
  proposedAt: "2026-10-17T00:00:00.000Z",
};

const view = (fields: Partial<Extract<FeatureFlagsView, { status: "ok" }>> = {}): FeatureFlagsView => ({
  status: "ok",
  repository: "acme/storefront@main",
  defaultBranch: "main",
  revision: 3,
  groups: [],
  rows: [{ name: "invoicing", qa: "on", pendingRelease: false, subOptions: [] }],
  ...fields,
});

test("the Flags page shows a Refresh feature flags button above the flags table", () => {
  const html = renderToStaticMarkup(<ProjectFlags slug="storefront" view={view()} actions={actions} />);
  assert.ok(buttons(html).includes("Refresh feature flags"));
  assert.ok(html.indexOf("data-refresh-flags") < html.indexOf('aria-label="Ungrouped flags"'));
  assert.ok(!html.includes("data-flag-addition-proposal"), "no proposal pending, no banner");
});

test("no button without a repository or when GitHub could not be read", () => {
  assert.ok(!renderToStaticMarkup(<ProjectFlags slug="storefront" view={{ status: "no-repository" }} actions={actions} />).includes("Refresh feature flags"));
  assert.ok(!renderToStaticMarkup(<ProjectFlags slug="storefront" view={{ status: "error", message: "down" }} actions={actions} />).includes("Refresh feature flags"));
});

test("while the analysis runs, the button is disabled and a loading message shows", () => {
  const html = renderToStaticMarkup(<RefreshFlagsView pending state={{}} />);
  assert.deepEqual(buttons(html), ["Analyzing the code…"]);
  assert.match(html, /<button[^>]*disabled=""/);
  assert.match(html, /aria-busy="true"/);
  assert.ok(text(html).includes("The Release Manager is reading the flag files and the source structure."));
});

test("with no agent on the seat or a failed model call, the error shows as an alert", () => {
  const html = renderToStaticMarkup(<RefreshFlagsView pending={false} state={{ error: "No agent can analyze the flags: No Release Manager on the team" }} />);
  assert.deepEqual(buttons(html), ["Refresh feature flags"]);
  assert.match(html, /role="alert"[^>]*>No agent can analyze the flags: No Release Manager on the team</);
});

test("when nothing is missing, the answer says no missing flags were found", () => {
  const html = renderToStaticMarkup(<RefreshFlagsView pending={false} state={{ ok: true, message: "No missing flags were found: the flag plan covers the features in the code." }} />);
  assert.match(html, /role="status"[^>]*>No missing flags were found/);
});

test("a pending proposal lists each flag to add or extend, with Dismiss and Accept", () => {
  const page = renderToStaticMarkup(<ProjectFlags slug="storefront" view={view({ additionProposal: proposal })} actions={actions} />);
  assert.ok(page.includes("data-flag-addition-proposal"));
  const html = renderToStaticMarkup(<FlagAdditionProposalBanner slug="storefront" proposal={proposal} revision={3} actions={actions} />);
  const plain = text(html);
  assert.ok(plain.includes("The Release Manager found features missing from the flag plan. CSV export ships ungated. 2 changes proposed."));
  assert.ok(plain.includes("Add billing-export ( feature-flags/billing-export.json ): Exports invoices as CSV. In Billing &amp; Invoicing."));
  assert.ok(plain.includes("billing-export/csv : CSV files"));
  assert.ok(plain.includes("Extend invoicing ( feature-flags/invoicing.json ) with sub-options:"));
  assert.ok(plain.includes("invoicing/recurring : Recurring invoices"));
  assert.deepEqual(buttons(html), ["Dismiss", "Accept"]);
});
