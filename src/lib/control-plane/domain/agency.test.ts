import assert from "node:assert/strict";
import test from "node:test";
import {
  AgencyInputError,
  emptyAgencyProfile,
  MAX_PLANS,
  normalizeLegalEntity,
  normalizePlans,
  normalizeSaasSettings,
  normalizeStripeConnection,
  resolveSaasSettings,
  saasSettingsCompletion,
  saasSettingSummary,
  SAAS_SETTING_KEYS,
  withoutEntity,
  withoutStripeConnection,
  workspaceIdOf,
  type AgencyProfile,
} from "./agency";

const AT = "2026-10-01T00:00:00.000Z";

function profile(overrides: Partial<AgencyProfile> = {}): AgencyProfile {
  return {
    ...emptyAgencyProfile("google_owner", AT),
    entities: [
      { id: "e1", name: "Studio SAS", country: "FR" },
      { id: "e2", name: "Client SARL" },
    ],
    stripeConnections: [{ id: "s1", label: "Agency", accountId: "acct_1A2b3C4d", currency: "eur", automaticTax: true }],
    ...overrides,
  };
}

function rejectsOn(field: string, run: () => unknown) {
  assert.throws(run, (error: unknown) => error instanceof AgencyInputError && error.field === field);
}

test("an account is its own workspace until workspaces can be shared", () => {
  assert.equal(workspaceIdOf("google_123"), "google_123");
  assert.deepEqual(emptyAgencyProfile("google_123", AT), { workspaceId: "google_123", name: "", entities: [], stripeConnections: [], defaults: {}, updatedAt: AT, revision: 0 });
});

test("a legal entity is trimmed, keeps only the fields filled in and upper-cases its country", () => {
  assert.deepEqual(normalizeLegalEntity("e1", { name: "  Studio SAS ", country: "fr", vatNumber: " ", supportEmail: "help@studio.fr" }), { id: "e1", name: "Studio SAS", country: "FR", supportEmail: "help@studio.fr" });
  rejectsOn("entityName", () => normalizeLegalEntity("e1", { name: "  " }));
  rejectsOn("entityCountry", () => normalizeLegalEntity("e1", { name: "Studio", country: "F1" }));
  rejectsOn("entitySupportEmail", () => normalizeLegalEntity("e1", { name: "Studio", supportEmail: "not an email" }));
  rejectsOn("entityAddress", () => normalizeLegalEntity("e1", { name: "Studio", address: "x".repeat(501) }));
});

test("a Stripe account keeps its public ID and preferences, and refuses an API key instead of storing it", () => {
  assert.deepEqual(normalizeStripeConnection("s1", { label: "Agency", accountId: "acct_1A2b3C4d", currency: "USD", automaticTax: true, trialDays: "14" }), {
    id: "s1",
    label: "Agency",
    accountId: "acct_1A2b3C4d",
    currency: "usd",
    automaticTax: true,
    trialDays: 14,
  });
  // Defaults: euros, no tax collection, no trial; a trial of 0 days is none.
  assert.deepEqual(normalizeStripeConnection("s2", { label: "Client", trialDays: "0" }), { id: "s2", label: "Client", currency: "eur", automaticTax: false });
  for (const key of ["sk_live_abc123", "rk_test_abc123", "pk_live_abc123"]) rejectsOn("stripeAccountId", () => normalizeStripeConnection("s1", { label: "Agency", accountId: key }));
  rejectsOn("stripeAccountId", () => normalizeStripeConnection("s1", { label: "Agency", accountId: "1234" }));
  rejectsOn("stripeCurrency", () => normalizeStripeConnection("s1", { label: "Agency", currency: "euro" }));
  rejectsOn("stripeTrialDays", () => normalizeStripeConnection("s1", { label: "Agency", trialDays: "1.5" }));
  rejectsOn("stripeLabel", () => normalizeStripeConnection("s1", { label: "" }));
});

test("plans skip empty rows, round prices to cents, accept a comma and refuse a nameless or priceless row", () => {
  assert.deepEqual(
    normalizePlans([
      { name: "Free", monthlyPrice: "0", limits: "1 project" },
      {},
      { name: "Pro", monthlyPrice: "19,999", yearlyPrice: "190" },
    ]),
    [
      { name: "Free", monthlyPrice: 0, limits: "1 project" },
      { name: "Pro", monthlyPrice: 20, yearlyPrice: 190 },
    ],
  );
  rejectsOn("planName1", () => normalizePlans([{ name: "Free", monthlyPrice: "0" }, { monthlyPrice: "9" }]));
  rejectsOn("planMonthly0", () => normalizePlans([{ name: "Pro" }]));
  rejectsOn("planMonthly0", () => normalizePlans([{ name: "Pro", monthlyPrice: "-1" }]));
  rejectsOn("planName1", () => normalizePlans([{ name: "Pro", monthlyPrice: "9" }, { name: "pro", monthlyPrice: "19" }]));
  rejectsOn(`planName${MAX_PLANS}`, () => normalizePlans(Array.from({ length: MAX_PLANS + 1 }, (_, index) => ({ name: `Plan ${index}`, monthlyPrice: "1" }))));
});

test("settings keep only what is filled in, and an entity or Stripe account must be one of the profile's", () => {
  assert.deepEqual(normalizeSaasSettings({ legalEntityId: "e1", stripeConnectionId: "", authProvider: "clerk", emailProvider: "", senderEmail: " ", plans: [{}], termsTemplate: "# Terms" }, profile()), {
    legalEntityId: "e1",
    authProvider: "clerk",
    termsTemplate: "# Terms",
  });
  rejectsOn("legalEntityId", () => normalizeSaasSettings({ legalEntityId: "e9" }, profile()));
  rejectsOn("stripeConnectionId", () => normalizeSaasSettings({ stripeConnectionId: "s9" }, profile()));
  rejectsOn("authProvider", () => normalizeSaasSettings({ authProvider: "firebase" }, profile()));
  rejectsOn("emailProvider", () => normalizeSaasSettings({ emailProvider: "mailchimp" }, profile()));
  rejectsOn("senderEmail", () => normalizeSaasSettings({ senderEmail: "hello" }, profile()));
});

test("each setting resolves to the project's own value, else the agency's, else none, and says where it comes from", () => {
  const agency = profile({ defaults: { legalEntityId: "e1", stripeConnectionId: "s1", authProvider: "authjs", plans: [{ name: "Pro", monthlyPrice: 19 }] } });
  const resolved = resolveSaasSettings(agency, { legalEntityId: "e2", emailProvider: "resend" });
  assert.deepEqual(resolved.legalEntityId, { key: "legalEntityId", value: "e2", source: "project", agencyValue: "e1" });
  assert.deepEqual(resolved.authProvider, { key: "authProvider", value: "authjs", source: "agency", agencyValue: "authjs" });
  assert.deepEqual(resolved.emailProvider, { key: "emailProvider", value: "resend", source: "project", agencyValue: undefined });
  assert.deepEqual(resolved.senderEmail, { key: "senderEmail", value: undefined, source: "unset", agencyValue: undefined });
  // Pricing plans are each app's own: plans an agency profile still held are not inherited.
  assert.deepEqual(resolved.plans, { key: "plans", value: undefined, source: "unset", agencyValue: undefined });
  assert.deepEqual(resolveSaasSettings(agency, { plans: [{ name: "Team", monthlyPrice: 49 }] }).plans.source, "project");
  assert.deepEqual(saasSettingsCompletion(resolved), { set: 4, total: SAAS_SETTING_KEYS.length });

  // Without a profile or overrides, nothing is set.
  assert.ok(SAAS_SETTING_KEYS.every((key) => resolveSaasSettings(undefined, undefined)[key].source === "unset"));
});

test("a project that chose an entity or Stripe account since deleted sees it as missing, not as set", () => {
  const agency = withoutStripeConnection(withoutEntity(profile({ defaults: { legalEntityId: "e1", stripeConnectionId: "s1" } }), "e2"), "s1");
  // Deleting clears the agency default that named it, and leaves the other default alone.
  assert.deepEqual(agency.defaults, { legalEntityId: "e1" });
  assert.deepEqual(agency.stripeConnections, []);
  const resolved = resolveSaasSettings(agency, { legalEntityId: "e2", stripeConnectionId: "s1" });
  assert.equal(resolved.legalEntityId.missing, true);
  assert.equal(resolved.stripeConnectionId.missing, true);
  assert.equal(saasSettingsCompletion(resolved).set, 0);
  assert.equal(saasSettingSummary("legalEntityId", "e2", agency), "Deleted entity");
});

test("summaries name entities and accounts, and list plans", () => {
  const agency = profile();
  assert.equal(saasSettingSummary("legalEntityId", "e1", agency), "Studio SAS");
  assert.equal(saasSettingSummary("stripeConnectionId", "s1", agency), "Agency · EUR");
  assert.equal(saasSettingSummary("authProvider", "neon_auth", agency), "Neon Auth");
  assert.equal(saasSettingSummary("plans", [{ name: "Free", monthlyPrice: 0 }, { name: "Pro", monthlyPrice: 19 }], agency), "Free 0/mo · Pro 19/mo");
  assert.equal(saasSettingSummary("termsTemplate", "x".repeat(1200), agency), "1,200 characters");
  assert.equal(saasSettingSummary("senderEmail", undefined, agency), "Not set");
});
