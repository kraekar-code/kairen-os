import assert from "node:assert/strict";
import test from "node:test";
import { resolveSaasSettings } from "./domain/agency";
import { NotFoundError, parseAgencyRevision, saasOverridesFingerprint, ValidationError } from "./service";
import { RevisionConflictError } from "./store/store";
import { createHarness, OWNER, simulationTeam } from "./test-harness";

// Off by default in the public copy (`oss/overrides/feature-flags/`).
process.env.FEATURE_FLAG_SAAS_LAUNCH = "true";

const OTHER = "google_other";

test("the agency profile starts empty, saves optimistically, and is the owner's own", async () => {
  const { service } = createHarness();
  const empty = await service.agencyProfile(OWNER);
  assert.equal(empty.revision, 0);
  assert.deepEqual([empty.name, empty.entities, empty.stripeConnections, empty.defaults], ["", [], [], {}]);

  const withEntity = await service.saveLegalEntity(OWNER, undefined, { name: "Studio SAS", country: "fr" }, 0);
  assert.equal(withEntity.revision, 1);
  const entityId = withEntity.entities[0].id;
  const withStripe = await service.saveStripeConnection(OWNER, undefined, { label: "Agency", accountId: "acct_1A2b3C4d", currency: "eur", automaticTax: true }, 1);
  const stripeId = withStripe.stripeConnections[0].id;
  const saved = await service.updateAgencyDefaults(OWNER, { name: " Studio ", defaults: { legalEntityId: entityId, stripeConnectionId: stripeId, authProvider: "authjs", plans: [{ name: "Pro", monthlyPrice: "19" }] } }, 2);
  assert.equal(saved.name, "Studio");
  // Pricing plans are each app's own: the agency keeps none.
  assert.deepEqual(saved.defaults, { legalEntityId: entityId, stripeConnectionId: stripeId, authProvider: "authjs" });

  // A form loaded before the last save is refused rather than undoing it.
  await assert.rejects(service.updateAgencyDefaults(OWNER, { name: "Stale", defaults: {} }, 2), RevisionConflictError);
  // Another account sees none of it.
  assert.deepEqual((await service.agencyProfile(OTHER)).entities, []);
});

test("agency inputs Kairen cannot keep are refused as validation errors naming their field, and nothing is saved", async () => {
  const { service } = createHarness();
  await assert.rejects(service.saveStripeConnection(OWNER, undefined, { label: "Agency", accountId: "sk_live_secret" }, 0), (error: unknown) => error instanceof ValidationError && error.field === "stripeAccountId");
  await assert.rejects(service.updateAgencyDefaults(OWNER, { name: "Studio", defaults: { legalEntityId: "nope" } }, 0), (error: unknown) => error instanceof ValidationError && error.field === "legalEntityId");
  await assert.rejects(service.saveLegalEntity(OWNER, "missing", { name: "Studio" }, 0), NotFoundError);
  assert.equal((await service.agencyProfile(OWNER)).revision, 0);
  assert.throws(() => parseAgencyRevision("abc"), ValidationError);
  assert.equal(parseAgencyRevision("0"), 0);
});

test("editing an entity keeps its id; deleting it clears the agency default that named it", async () => {
  const { service } = createHarness();
  const first = await service.saveLegalEntity(OWNER, undefined, { name: "Studio SAS" }, 0);
  const id = first.entities[0].id;
  await service.updateAgencyDefaults(OWNER, { name: "", defaults: { legalEntityId: id } }, 1);
  const edited = await service.saveLegalEntity(OWNER, id, { name: "Studio SAS", vatNumber: "FR123" }, 2);
  assert.deepEqual(edited.entities, [{ id, name: "Studio SAS", vatNumber: "FR123" }]);
  const deleted = await service.deleteLegalEntity(OWNER, id, 3);
  assert.deepEqual(deleted.entities, []);
  assert.deepEqual(deleted.defaults, {});
});

test("a project inherits the agency defaults, sets its own values, and follows the agency again once they are emptied", async () => {
  const harness = createHarness();
  const { service } = harness;
  const project = await harness.createProject({}, simulationTeam());
  const a = await service.saveLegalEntity(OWNER, undefined, { name: "Studio SAS" }, 0);
  const b = await service.saveLegalEntity(OWNER, undefined, { name: "Client SARL" }, 1);
  const [studio, client] = b.entities.map((entity) => entity.id);
  assert.ok(a.entities.length === 1 && studio && client);
  await service.updateAgencyDefaults(OWNER, { name: "Studio", defaults: { legalEntityId: studio, authProvider: "authjs", plans: [{ name: "Pro", monthlyPrice: "19" }] } }, 2);

  const inherited = await service.projectSaasSettings(OWNER, project.slug);
  assert.equal(inherited.resolved.legalEntityId.value, studio);
  assert.equal(inherited.resolved.legalEntityId.source, "agency");

  const own = await service.updateProjectSaasOverrides(OWNER, project.slug, { legalEntityId: client, plans: [{ name: "Team", monthlyPrice: "49" }] }, saasOverridesFingerprint(inherited.project));
  assert.deepEqual(own.saasOverrides, { legalEntityId: client, plans: [{ name: "Team", monthlyPrice: 49 }] });
  const resolved = (await service.projectSaasSettings(OWNER, project.slug)).resolved;
  assert.deepEqual([resolved.legalEntityId.value, resolved.legalEntityId.source], [client, "project"]);
  assert.deepEqual([resolved.authProvider.value, resolved.authProvider.source], ["authjs", "agency"]);
  assert.deepEqual(resolved.plans.value, [{ name: "Team", monthlyPrice: 49 }]);

  // An agency change reaches every setting the project inherits, and none it sets itself.
  const profile = await service.agencyProfile(OWNER);
  await service.updateAgencyDefaults(OWNER, { name: "Studio", defaults: { legalEntityId: studio, authProvider: "clerk" } }, profile.revision);
  const after = (await service.projectSaasSettings(OWNER, project.slug)).resolved;
  assert.equal(after.authProvider.value, "clerk");
  assert.equal(after.legalEntityId.value, client);

  // Emptying every field drops the project's own values altogether.
  const cleared = await service.updateProjectSaasOverrides(OWNER, project.slug, {}, saasOverridesFingerprint(own));
  assert.equal(cleared.saasOverrides, undefined);
  assert.equal(resolveSaasSettings(await service.agencyProfile(OWNER), cleared.saasOverrides).legalEntityId.value, studio);
});

test("a project's SaaS save goes through after Kairen's own bookkeeping, and is refused after someone changed its values", async () => {
  const harness = createHarness();
  const { service, store } = harness;
  const project = await harness.createProject({}, simulationTeam());
  const loaded = await store.getProject(project.id);
  const fingerprint = saasOverridesFingerprint(loaded!);

  // Bookkeeping moves the revision without touching the SaaS values: the form loaded before still saves.
  await store.updateProject({ ...loaded!, knowledge: "synced" });
  const saved = await service.updateProjectSaasOverrides(OWNER, project.slug, { authProvider: "clerk" }, fingerprint);
  assert.deepEqual(saved.saasOverrides, { authProvider: "clerk" });
  assert.equal(saved.knowledge, "synced");

  // The same stale form, now that the SaaS values changed: refused.
  await assert.rejects(service.updateProjectSaasOverrides(OWNER, project.slug, { authProvider: "supabase" }, fingerprint), RevisionConflictError);

  // An entity the agency does not hold cannot be chosen, and another owner cannot reach the project.
  await assert.rejects(service.updateProjectSaasOverrides(OWNER, project.slug, { legalEntityId: "nope" }, saasOverridesFingerprint(saved)), ValidationError);
  await assert.rejects(service.updateProjectSaasOverrides(OTHER, project.slug, {}, saasOverridesFingerprint(saved)), NotFoundError);
});

test("saving the project's other settings keeps its SaaS values", async () => {
  const harness = createHarness();
  const { service } = harness;
  const project = await harness.createProject({}, simulationTeam());
  const own = await service.updateProjectSaasOverrides(OWNER, project.slug, { emailProvider: "resend" }, saasOverridesFingerprint(project));
  const updated = await service.updateProject(OWNER, project.slug, { name: "Renamed", description: own.description, brief: own.brief, expectedRevision: own.revision });
  assert.equal(updated.name, "Renamed");
  assert.deepEqual(updated.saasOverrides, { emailProvider: "resend" });
});

/** An agency with every default a launch needs, and the project's own pricing plans. */
async function readyAgency(service: ReturnType<typeof createHarness>["service"], slug = "flip") {
  const withEntity = await service.saveLegalEntity(OWNER, undefined, { name: "Studio SAS", country: "FR" }, 0);
  const withStripe = await service.saveStripeConnection(OWNER, undefined, { label: "Agency", currency: "eur", automaticTax: true }, withEntity.revision);
  await service.updateAgencyDefaults(
    OWNER,
    { name: "Studio", defaults: { legalEntityId: withStripe.entities[0].id, stripeConnectionId: withStripe.stripeConnections[0].id, authProvider: "authjs", emailProvider: "resend" } },
    withStripe.revision,
  );
  const { project } = await service.projectSaasSettings(OWNER, slug);
  await service.updateProjectSaasOverrides(OWNER, slug, { plans: [{ name: "Pro", monthlyPrice: "19" }] }, saasOverridesFingerprint(project));
  return service.agencyProfile(OWNER);
}

test("Get SaaS ready is refused while a required setting is missing or the project has no repository, and creates nothing", async () => {
  const harness = createHarness();
  const { service, store } = harness;
  const bare = await harness.createProject({}, simulationTeam());
  await assert.rejects(service.launchSaas(OWNER, bare.slug), (error: unknown) => error instanceof ValidationError && /Connect a repository/.test(error.message));
  const project = await harness.createProject({ name: "Flip", slug: "flip", repository: "acme/flip" }, simulationTeam());
  await assert.rejects(service.launchSaas(OWNER, project.slug), (error: unknown) => error instanceof ValidationError && /^Before launching: choose the legal entity/.test(error.message));
  assert.equal((await store.listMissions(project.id)).length, 0);
  assert.equal((await store.getProject(project.id))?.saasLaunch, undefined);
});

test("Get SaaS ready freezes the settings and creates the eight missions with their dependencies, once", async () => {
  const harness = createHarness();
  const { service, store } = harness;
  const project = await harness.createProject({ name: "Flip", slug: "flip", repository: "acme/flip" }, simulationTeam());
  const agency = await readyAgency(service);

  const { created } = await service.launchSaas(OWNER, project.slug);
  assert.deepEqual(created.map((mission) => mission.title), ["Make the app multi-user", "Publish the legal pages", "Send transactional emails", "Complete sign-up and sign-in", "Bill subscriptions with Stripe", "Add an admin back office", "Add the pricing page and onboarding", "Harden the app for public sign-ups"]);
  const byTitle = new Map(created.map((mission) => [mission.title, mission]));
  const auth = byTitle.get("Complete sign-up and sign-in")!;
  assert.deepEqual(new Set(auth.dependsOn), new Set(["Make the app multi-user", "Publish the legal pages", "Send transactional emails"].map((title) => byTitle.get(title)!.id)));
  assert.deepEqual(byTitle.get("Make the app multi-user")!.dependsOn, []);
  assert.match(byTitle.get("Bill subscriptions with Stripe")!.request, /Seller: Studio SAS, FR/);

  const stored = (await store.getProject(project.id))!.saasLaunch!;
  assert.equal(stored.agencyRevision, agency.revision);
  assert.equal(stored.claim, undefined);
  assert.ok(stored.steps.every((step) => step.mission));

  // A second click creates nothing more.
  assert.deepEqual((await service.launchSaas(OWNER, project.slug)).created, []);
  assert.equal((await store.listMissions(project.id)).length, 8);

  // The agency changes afterwards: the launch keeps its values and the view says what changed.
  const latest = await service.agencyProfile(OWNER);
  await service.updateAgencyDefaults(OWNER, { name: "Studio", defaults: { ...latest.defaults, emailProvider: "postmark", plans: undefined } }, latest.revision);
  const view = await service.projectSaasSettings(OWNER, project.slug);
  assert.deepEqual(view.launch?.drift, ["emailProvider"]);
  assert.equal(view.launch?.launch.config.emailProvider, "resend");
  assert.deepEqual(view.launch?.steps.map((step) => step.number), created.map((mission) => mission.number));
});

test("a launch whose creation stopped half-way is completed by the next click, with the settings frozen the first time", async () => {
  const harness = createHarness();
  const { service, store } = harness;
  const project = await harness.createProject({ name: "Flip", slug: "flip", repository: "acme/flip" }, simulationTeam());
  await readyAgency(service);
  await service.launchSaas(OWNER, project.slug);
  // As if the creation stopped after the third mission: the rest have none, and no click holds the claim.
  const stored = (await store.getProject(project.id))!;
  const missions = await store.listMissions(project.id);
  for (const mission of missions.slice(3)) await store.updateMission({ ...mission, status: "cancelled" });
  await store.updateProject({ ...stored, saasLaunch: { ...stored.saasLaunch!, steps: stored.saasLaunch!.steps.map((step, index) => (index < 3 ? step : { key: step.key })) } });

  const { created } = await service.launchSaas(OWNER, project.slug);
  assert.equal(created.length, 5);
  const auth = created.find((mission) => mission.title === "Complete sign-up and sign-in")!;
  assert.deepEqual(new Set(auth.dependsOn), new Set(missions.slice(0, 3).map((mission) => mission.id)));
});

test("a click while another is creating the missions is refused", async () => {
  const harness = createHarness();
  const { service, store } = harness;
  const project = await harness.createProject({ name: "Flip", slug: "flip", repository: "acme/flip" }, simulationTeam());
  await readyAgency(service);
  await service.launchSaas(OWNER, project.slug);
  const stored = (await store.getProject(project.id))!;
  await store.updateProject({ ...stored, saasLaunch: { ...stored.saasLaunch!, steps: stored.saasLaunch!.steps.map((step) => ({ key: step.key })), claim: { id: "other", at: new Date().toISOString() } } });
  await assert.rejects(service.launchSaas(OWNER, project.slug), (error: unknown) => error instanceof ValidationError && /already creating its missions/.test(error.message));
});
