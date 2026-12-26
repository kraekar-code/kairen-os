import assert from "node:assert/strict";
import test from "node:test";
import { emptyAgencyProfile, resolveSaasSettings, type AgencyProfile } from "./agency";
import {
  newSaasLaunch,
  releaseSaasLaunchClaim,
  SAAS_LAUNCH_CLAIM_MS,
  SAAS_LAUNCH_STEPS,
  saasLaunchBlockers,
  saasLaunchClaimable,
  saasLaunchComplete,
  saasLaunchConfig,
  saasLaunchDrift,
  saasLaunchRequest,
} from "./saas-launch";

const AT = "2026-10-01T00:00:00.000Z";

function profile(): AgencyProfile {
  return {
    ...emptyAgencyProfile("google_owner", AT),
    entities: [{ id: "e1", name: "Studio SAS", legalForm: "SAS", registrationNumber: "123 456 789", country: "FR", supportEmail: "help@studio.fr" }],
    stripeConnections: [{ id: "s1", label: "Agency", accountId: "acct_1A2b3C4d", currency: "eur", automaticTax: true, trialDays: 14 }],
    defaults: { legalEntityId: "e1", stripeConnectionId: "s1", authProvider: "authjs", emailProvider: "resend" },
    revision: 3,
  };
}

/** The project's own plans: an agency has none. */
const PLANS = { plans: [{ name: "Free", monthlyPrice: 0 }, { name: "Pro", monthlyPrice: 19, yearlyPrice: 190, limits: "Unlimited notes" }] };

test("every step depends only on earlier steps, and the step keys are unique", () => {
  const seen = new Set<string>();
  for (const step of SAAS_LAUNCH_STEPS) {
    for (const dependency of step.dependsOn) assert.ok(seen.has(dependency), `${step.key} depends on ${dependency}, which comes later`);
    assert.ok(!seen.has(step.key));
    seen.add(step.key);
  }
  assert.equal(SAAS_LAUNCH_STEPS.length, 8);
});

test("a launch is blocked by each required setting not set, or set to something deleted since", () => {
  const agency = profile();
  assert.deepEqual(saasLaunchBlockers(resolveSaasSettings(agency, PLANS)), []);
  const empty = saasLaunchBlockers(resolveSaasSettings(undefined, undefined)).map((blocker) => blocker.key);
  assert.deepEqual(empty, ["legalEntityId", "stripeConnectionId", "authProvider", "emailProvider", "plans"]);
  // Plans an agency profile still held do not count: the app needs its own.
  assert.deepEqual(saasLaunchBlockers(resolveSaasSettings({ ...agency, defaults: { ...agency.defaults, ...PLANS } }, undefined)), [{ key: "plans", message: "Set this app's pricing plans" }]);
  // A project that chose an entity deleted since must choose again.
  const deleted = saasLaunchBlockers(resolveSaasSettings(agency, { ...PLANS, legalEntityId: "gone" }));
  assert.deepEqual(deleted, [{ key: "legalEntityId", message: "Legal entity was deleted: choose another" }]);
  // Sender address and templates are optional.
  assert.ok(saasLaunchConfig(resolveSaasSettings(agency, PLANS), agency));
  assert.equal(saasLaunchConfig(resolveSaasSettings(agency, { ...PLANS, legalEntityId: "gone" }), agency), undefined);
});

test("the launch config writes out the entity and Stripe account the project resolves to", () => {
  const agency = profile();
  const config = saasLaunchConfig(resolveSaasSettings(agency, { ...PLANS, authProvider: "clerk", senderEmail: "hello@snapnotes.app" }), agency)!;
  assert.equal(config.entity.name, "Studio SAS");
  assert.equal(config.stripe.accountId, "acct_1A2b3C4d");
  assert.equal(config.authProvider, "clerk");
  assert.equal(config.senderEmail, "hello@snapnotes.app");
  assert.equal(config.termsTemplate, undefined);
});

test("each mission's request names its step, its brief and the frozen settings; only the legal step carries the templates", () => {
  const agency = profile();
  agency.defaults.termsTemplate = "# Our terms";
  const config = saasLaunchConfig(resolveSaasSettings(agency, PLANS), agency)!;
  const billing = saasLaunchRequest("billing", config, "Snapnotes");
  assert.match(billing, /^Step 5 of 8 of "Get SaaS ready": Snapnotes goes from a prototype/);
  assert.match(billing, /npm run stripe:sync/);
  assert.match(billing, /Seller: Studio SAS, SAS, registration 123 456 789, FR/);
  assert.match(billing, /Stripe account "Agency" \(acct_1A2b3C4d\), currency EUR, Stripe Tax on, 14-day free trial/);
  assert.match(billing, /- Pro: 19 EUR a month, 190 EUR a year — Unlimited notes/);
  assert.match(billing, /- Free: 0 EUR a month\n/);
  assert.doesNotMatch(billing, /Our terms/);
  assert.match(saasLaunchRequest("legal", config, "Snapnotes"), /Terms of service template:\n\n# Our terms/);
});

test("a launch is claimed by one click at a time, resumable once the claim is stale, and done once every step has its mission", () => {
  const agency = profile();
  const config = saasLaunchConfig(resolveSaasSettings(agency, PLANS), agency)!;
  const launch = newSaasLaunch(config, agency.revision, "claim-1", AT);
  assert.deepEqual(launch.steps.map((step) => step.key), SAAS_LAUNCH_STEPS.map((step) => step.key));
  assert.equal(saasLaunchClaimable(launch, AT), false);
  assert.equal(saasLaunchClaimable(launch, new Date(Date.parse(AT) + SAAS_LAUNCH_CLAIM_MS).toISOString()), true);
  assert.equal(saasLaunchClaimable(releaseSaasLaunchClaim(launch), AT), true);
  const done = { ...launch, steps: launch.steps.map((step, index) => ({ ...step, mission: { id: `m${index}`, number: index + 1 } })) };
  assert.equal(saasLaunchComplete(done), true);
  assert.equal(saasLaunchClaimable(releaseSaasLaunchClaim(done), AT), false);
});

test("drift lists the settings that read differently today than at launch", () => {
  const agency = profile();
  const launch = newSaasLaunch(saasLaunchConfig(resolveSaasSettings(agency, PLANS), agency)!, agency.revision, "claim", AT);
  assert.deepEqual(saasLaunchDrift(launch, resolveSaasSettings(agency, PLANS), agency), []);
  const changed: AgencyProfile = { ...agency, entities: [{ ...agency.entities[0], vatNumber: "FR99" }], defaults: { ...agency.defaults, emailProvider: "postmark" } };
  assert.deepEqual(saasLaunchDrift(launch, resolveSaasSettings(changed, PLANS), changed), ["legalEntityId", "emailProvider"]);
});
