import assert from "node:assert/strict";
import test from "node:test";
import { createDesignSystemOffer } from "./design-system";
import { FakeGitHub } from "./github/fake";
import { BUSINESS_CONTEXT_FIELD_MAX_CHARS, patchReleaseCadenceOf, type Deliverable, type Project } from "./domain/types";
import { NotFoundError, parseProjectRevision, projectSettingsFingerprint, ValidationError, type ProjectSettingsInput } from "./service";
import { RevisionConflictError } from "./store/store";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import type { AgentProvider } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import { PostgresControlStore } from "./store/postgres-store";
import type { ControlStore } from "./store/store";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { makeMission } from "./testing";

/** Mission requests have no maximum length (Kairen Mission #77). */

test("a 20,000-character mission request creates the mission and is stored whole; an empty one is still refused", async () => {
  const harness = createHarness();
  const project = await harness.createProject({}, simulationTeam());
  const opening = "Users should be able to export notes as Markdown. ";
  // Leading and trailing whitespace are part of the submitted text and are kept too.
  const body = `${opening}${"Keep every heading, list and code block as written. ".repeat(400)}`.slice(0, 19_990).trimEnd();
  const request = `\n  ${body}\n\n`;
  assert.ok(request.length > 19_000 && request.length <= 20_000, `${request.length} characters`);

  const { result } = await harness.service.submitRequest(OWNER, project.slug, request);
  if (result.kind !== "mission") throw new Error(`Expected a mission, got: ${result.message}`);
  assert.equal(result.mission.title.trim(), result.mission.title);
  const mission = await harness.store.getMissionByNumber(project.id, result.mission.number);
  assert.equal(mission?.request, request);

  await assert.rejects(harness.service.submitRequest(OWNER, project.slug, "   "), /Describe what you want to work on/);
});

/** `ControlService.changesSinceLastVisit` (Kairen Mission #128). */

test("changesSinceLastVisit returns the changes, then records the visit so a second call returns only newer ones", async () => {
  let clock = Date.parse("2026-10-10T12:00:00.000Z");
  const harness = createHarness({ now: () => new Date(clock) });
  const project = await harness.createProject({}, simulationTeam());
  const merged = (number: number, minutes: number) =>
    makeMission(number, { status: "merged", history: [{ from: "ready_to_merge", to: "merged", at: new Date(clock + minutes * 60_000).toISOString(), reason: "merged" }] });

  // A new project already has its first planned release: that is the one change of a first visit.
  assert.deepEqual((await harness.service.changesSinceLastVisit(OWNER, project.slug)).map((change) => change.kind), ["release_progress"]);
  assert.equal((await harness.store.getProjectVisit(OWNER, project.id))?.lastViewedAt, "2026-10-10T12:00:00.000Z");

  clock += 60 * 60_000;
  await harness.store.createMission({ ...merged(1, -30), projectId: project.id });
  const second = await harness.service.changesSinceLastVisit(OWNER, project.slug);
  assert.deepEqual(second.map((change) => change.kind), ["mission_merged"]);
  assert.equal((await harness.store.getProjectVisit(OWNER, project.id))?.lastViewedAt, new Date(clock).toISOString());

  assert.deepEqual(await harness.service.changesSinceLastVisit(OWNER, project.slug), [], "nothing newer since the last call");
  clock += 60 * 60_000;
  await harness.store.createMission({ ...merged(2, -10), projectId: project.id });
  assert.deepEqual((await harness.service.changesSinceLastVisit(OWNER, project.slug)).map((change) => change.label), ["Mission #2 Mission 2 merged"]);

  await assert.rejects(harness.service.changesSinceLastVisit("someone-else", project.slug), NotFoundError);
});

/** `ControlService.deleteProject`: cascading, irreversible deletion (Kairen Mission #7). */

test("deleteProject stops in-flight agent activity, closes its GitHub issue, and removes the project and everything under it", async () => {
  const github = new FakeGitHub();
  const deletedUrls: string[][] = [];
  const harness = createHarness({ github, deleteAttachments: async (urls) => void deletedUrls.push([...urls]) });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const attachment = { url: "https://abc123.public.blob.vercel-storage.com/missions/design.png", name: "design.png", contentType: "image/png", size: 1024 };
  const { result } = await harness.service.submitRequest(OWNER, project.slug, "Users should be able to export notes as Markdown", [attachment]);
  if (result.kind !== "mission") throw new Error(`Expected a mission, got: ${result.message}`);
  await harness.settle(project);

  const mission = await harness.store.getMissionByNumber(project.id, result.mission.number);
  assert.equal(mission?.status, "in_progress");
  assert.equal(mission?.issue?.number, 1);
  assert.equal(github.issues.get(1)?.state, "open");

  await harness.service.deleteProject(OWNER, project.slug);

  // The mission's GitHub issue was closed before the project's data disappeared.
  assert.equal(github.issues.get(1)?.state, "closed");

  // Everything under the project is gone.
  assert.equal(await harness.store.getProject(project.id), undefined);
  assert.deepEqual(await harness.store.listMissions(project.id), []);
  assert.equal(await harness.store.getMission(mission!.id), undefined);
  assert.deepEqual(await harness.store.listActivity([project.id]), []);
  assert.deepEqual(await harness.store.listDecisions([project.id]), []);
  assert.deepEqual(await harness.store.listReleases(project.id), []);
  assert.deepEqual(await harness.store.listRuns(project.id), []);

  // Its Vercel Blob attachments were cleaned up too.
  assert.deepEqual(deletedUrls, [[attachment.url]]);

  await assert.rejects(harness.service.project(OWNER, project.slug), NotFoundError);
});

test("deleteProject leaves other projects untouched", async () => {
  const harness = createHarness();
  const kept = await harness.createProject({ name: "Kept", slug: "kept" });
  const removed = await harness.createProject({ name: "Removed", slug: "removed" });
  await harness.request(kept, "Add a settings page");
  await harness.request(removed, "Add an export button");

  await harness.service.deleteProject(OWNER, removed.slug);

  assert.equal(await harness.store.getProject(removed.id), undefined);
  assert.ok(await harness.store.getProject(kept.id));
  assert.equal((await harness.store.listMissions(kept.id)).length, 1);
});

test("deleteProject on a project with no active missions still removes it, without touching the orchestrator's cancel path", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await harness.service.deleteProject(OWNER, project.slug);
  assert.equal(await harness.store.getProject(project.id), undefined);
});

test("deleteProject rejects a project the owner does not have", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await assert.rejects(harness.service.deleteProject("someone-else", project.slug), NotFoundError);
  assert.ok(await harness.store.getProject(project.id));
});

test("deleteProject deletes its explorations' images from Blob too, each file once, and leaves other projects' images alone", async () => {
  const deletedUrls: string[][] = [];
  const harness = createHarness({ deleteAttachments: async (urls) => void deletedUrls.push([...urls]) });
  const blob = "https://abc123.public.blob.vercel-storage.com/missions";
  const image = (name: string) => ({ url: `${blob}/${name}`, name, contentType: "image/png", size: 1024 });
  const kept = await harness.createProject({ name: "Kept", slug: "kept" });
  const project = await harness.createProject({ name: "Removed", slug: "removed" });
  await harness.service.startExploration(OWNER, kept.slug, "Elsewhere", [image("kept.png")]);

  // One exploration becomes a mission, carrying its image; another stays open with two.
  await harness.service.startExploration(OWNER, project.slug, "Like this?", [image("carried.png")]);
  await harness.service.answerExploration(OWNER, project.slug, 1);
  const { mission } = await harness.service.convertExploration(OWNER, project.slug, 1, { title: "Export", request: "Export notes as PDF.", acceptanceCriteria: [], impactedAreas: [], outOfScope: [] });
  assert.deepEqual(mission?.attachments?.map((attachment) => attachment.name), ["carried.png"]);
  await harness.service.startExploration(OWNER, project.slug, "And these?", [image("open-1.png"), image("open-2.png")]);

  await harness.service.deleteProject(OWNER, project.slug);

  assert.equal(deletedUrls.length, 1);
  assert.deepEqual([...deletedUrls[0]].sort(), [`${blob}/carried.png`, `${blob}/open-1.png`, `${blob}/open-2.png`]);
  assert.deepEqual(await harness.store.listExplorations(project.id), []);
  assert.equal((await harness.store.listExplorations(kept.id)).length, 1);
});

test("deleteProject keeps the project and its attachment references when Blob cleanup fails, so a retry can finish the job", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github, deleteAttachments: async () => { throw new Error("Blob store unavailable"); } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const attachment = { url: "https://abc123.public.blob.vercel-storage.com/missions/design.png", name: "design.png", contentType: "image/png", size: 1024 };
  const { result } = await harness.service.submitRequest(OWNER, project.slug, "Users should be able to export notes as Markdown", [attachment]);
  if (result.kind !== "mission") throw new Error(`Expected a mission, got: ${result.message}`);

  await assert.rejects(harness.service.deleteProject(OWNER, project.slug), /Blob store unavailable/);

  // The project and its mission's attachment reference both survive for a retry.
  assert.ok(await harness.store.getProject(project.id));
  const mission = await harness.store.getMissionByNumber(project.id, result.mission.number);
  assert.deepEqual(mission?.attachments?.map((a) => a.url), [attachment.url]);
});

/** `ControlService.updateProject`: the project's business context (Kairen Mission #64). */

function settingsOf(project: Project): ProjectSettingsInput {
  return { name: project.name, description: project.description, brief: project.brief, knowledge: project.knowledge, techStack: project.techStack.join(", "), currentVersion: project.currentVersion };
}

test("updateProject saves the business context trimmed, and it is read back with the project", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  assert.equal(project.businessContext, undefined);

  const saved = await harness.service.updateProject(OWNER, project.slug, {
    ...settingsOf(project),
    businessContext: { stage: "pre_launch", targetCustomer: "  Freelance designers ", plannedPrice: "$9/month", currentRevenue: "$0" },
  });

  const expected = { stage: "pre_launch", targetCustomer: "Freelance designers", plannedPrice: "$9/month", currentRevenue: "$0" };
  assert.deepEqual(saved.businessContext, expected);
  assert.equal(saved.revision, project.revision + 1);
  assert.deepEqual((await harness.service.project(OWNER, project.slug)).businessContext, expected);
});

test("updateProject keeps the business context when the input leaves it out, drops empty fields, and removes a context left empty", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), businessContext: { stage: "launched", targetCustomer: "Students", plannedPrice: "$5", currentRevenue: "$300 MRR" } });

  const renamed = await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), name: "Snapnotes 2" });
  assert.deepEqual(renamed.businessContext, { stage: "launched", targetCustomer: "Students", plannedPrice: "$5", currentRevenue: "$300 MRR" });

  const partial = await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(renamed), businessContext: { stage: "none", targetCustomer: "Students", plannedPrice: " ", currentRevenue: "" } });
  assert.deepEqual(partial.businessContext, { targetCustomer: "Students" });

  const cleared = await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(partial), businessContext: { stage: "", targetCustomer: "", plannedPrice: "", currentRevenue: "" } });
  assert.equal(cleared.businessContext, undefined);
  assert.equal("businessContext" in (await harness.service.project(OWNER, project.slug)), false);
});

test("updateProject saves a project without a business context and leaves it without one", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const saved = await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), description: "Notes from screenshots" });
  assert.equal(saved.description, "Notes from screenshots");
  assert.equal(saved.businessContext, undefined);
});

test("updateProject rejects an unknown stage or an overlong field, and saves nothing", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await assert.rejects(harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), businessContext: { stage: "unicorn" } }), (error: unknown) => error instanceof ValidationError && error.field === "businessStage");
  await assert.rejects(
    harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), businessContext: { plannedPrice: "x".repeat(BUSINESS_CONTEXT_FIELD_MAX_CHARS + 1) } }),
    (error: unknown) => error instanceof ValidationError && error.field === "businessPlannedPrice",
  );
  const stored = await harness.service.project(OWNER, project.slug);
  assert.equal(stored.revision, project.revision);
  assert.equal(stored.businessContext, undefined);
});

/** The 'Patch releases' setting (Kairen Mission #199). */

test("a project without a patch release cadence reads as every merge, and the chosen cadence is saved and kept by later saves", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  assert.equal(project.settings.patchReleaseCadence, undefined);
  assert.equal(patchReleaseCadenceOf(project), "every-merge");

  const weekly = await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), patchReleaseCadence: "weekly", expectedRevision: project.revision });
  assert.equal(weekly.settings.patchReleaseCadence, "weekly");
  assert.equal(patchReleaseCadenceOf(await harness.service.project(OWNER, project.slug)), "weekly");

  // A save that does not post the field keeps the cadence; an unknown value keeps it too.
  const renamed = await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(weekly), name: "Snapnotes 2" });
  assert.equal(renamed.settings.patchReleaseCadence, "weekly");
  const unknown = await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(renamed), patchReleaseCadence: "hourly" as never });
  assert.equal(unknown.settings.patchReleaseCadence, "weekly");
});

test("updateProject at a stale revision is refused with a project revision conflict and changes nothing", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const saved = await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), patchReleaseCadence: "daily", expectedRevision: project.revision });

  await assert.rejects(
    harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), name: "Stale", patchReleaseCadence: "weekly", expectedRevision: project.revision }),
    (error: unknown) => error instanceof RevisionConflictError && error.entity === "project",
  );
  const stored = await harness.service.project(OWNER, project.slug);
  assert.equal(stored.revision, saved.revision);
  assert.equal(stored.name, saved.name);
  assert.equal(patchReleaseCadenceOf(stored), "daily");
});

/** Saving settings while Kairen writes its own bookkeeping on the project. */

test("a settings save at a stale revision goes through when only Kairen's bookkeeping changed since the form was loaded, and keeps that bookkeeping", async () => {
  const harness = createHarness();
  const loaded = await harness.createProject();
  const fingerprint = projectSettingsFingerprint(loaded);
  // The GitHub sync claims its slot meanwhile: a newer revision, the same edited fields.
  const synced = await harness.store.updateProject({ ...(await harness.store.getProject(loaded.id))!, lastSyncedAt: "2026-10-06T00:00:00.000Z" });
  assert.equal(projectSettingsFingerprint(synced), fingerprint);

  const saved = await harness.service.updateProject(OWNER, loaded.slug, { ...settingsOf(loaded), name: "Snapnotes 2", expectedRevision: loaded.revision, expectedFingerprint: fingerprint });
  assert.equal(saved.name, "Snapnotes 2");
  assert.equal(saved.revision, synced.revision + 1);
  const stored = await harness.service.project(OWNER, loaded.slug);
  assert.equal(stored.name, "Snapnotes 2");
  assert.equal(stored.lastSyncedAt, "2026-10-06T00:00:00.000Z");
});

test("a settings save at a stale revision is refused when a field the form edits was changed since, and changes nothing", async () => {
  const harness = createHarness();
  const loaded = await harness.createProject();
  const fingerprint = projectSettingsFingerprint(loaded);
  // A release moves the current version meanwhile.
  const released = await harness.store.updateProject({ ...(await harness.store.getProject(loaded.id))!, currentVersion: "0.2.0" });

  await assert.rejects(
    harness.service.updateProject(OWNER, loaded.slug, { ...settingsOf(loaded), name: "Stale", expectedRevision: loaded.revision, expectedFingerprint: fingerprint }),
    (error: unknown) => error instanceof RevisionConflictError && error.entity === "project",
  );
  const stored = await harness.service.project(OWNER, loaded.slug);
  assert.equal(stored.revision, released.revision);
  assert.equal(stored.name, loaded.name);
  assert.equal(stored.currentVersion, "0.2.0");
});

test("a settings save is tried again on the latest revision when Kairen's bookkeeping is written while it is being saved", async () => {
  const harness = createHarness();
  const loaded = await harness.createProject();
  const update = harness.store.updateProject.bind(harness.store);
  let interleaved = false;
  harness.store.updateProject = async (project: Project) => {
    if (!interleaved) {
      interleaved = true;
      await update({ ...(await harness.store.getProject(loaded.id))!, lastSyncedAt: "2026-10-06T00:00:00.000Z" });
    }
    return update(project);
  };
  try {
    const saved = await harness.service.updateProject(OWNER, loaded.slug, { ...settingsOf(loaded), name: "Snapnotes 2", expectedRevision: loaded.revision, expectedFingerprint: projectSettingsFingerprint(loaded) });
    assert.equal(saved.revision, loaded.revision + 2);
  } finally {
    harness.store.updateProject = update;
  }
  const stored = await harness.service.project(OWNER, loaded.slug);
  assert.equal(stored.name, "Snapnotes 2");
  assert.equal(stored.lastSyncedAt, "2026-10-06T00:00:00.000Z");
});

test("projectSettingsFingerprint ignores Kairen's bookkeeping and the order settings were built in, and changes with an edited field", async () => {
  const project = await createHarness().createProject();
  const fingerprint = projectSettingsFingerprint(project);
  assert.equal(projectSettingsFingerprint({ ...project, lastSyncedAt: "2026-10-06T00:00:00.000Z", revision: project.revision + 5 }), fingerprint);
  const reordered = Object.fromEntries(Object.entries(project.settings).reverse()) as Project["settings"];
  assert.equal(projectSettingsFingerprint({ ...project, settings: reordered }), fingerprint);
  assert.notEqual(projectSettingsFingerprint({ ...project, brief: `${project.brief} more` }), fingerprint);
  assert.notEqual(projectSettingsFingerprint({ ...project, settings: { ...project.settings, mergePolicy: project.settings.mergePolicy === "auto" ? "manual" : "auto" } }), fingerprint);
});

test("parseProjectRevision reads a non-negative integer and refuses anything else", () => {
  assert.equal(parseProjectRevision(" 7 "), 7);
  for (const value of [null, "", "-1", "1.5", "abc"]) {
    assert.throws(() => parseProjectRevision(value), (error: unknown) => error instanceof ValidationError && error.field === "revision" && /project revision is missing or invalid/.test(error.message), String(value));
  }
});

test("updateProject refuses a business context written over a newer revision of the project", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const stale = await harness.service.project(OWNER, project.slug);
  await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), businessContext: { stage: "idea" } });

  // The service reads the project at the revision it had before the other save.
  const read = harness.store.getProjectBySlug.bind(harness.store);
  harness.store.getProjectBySlug = async () => stale;
  try {
    await assert.rejects(harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), businessContext: { stage: "launched" } }), RevisionConflictError);
  } finally {
    harness.store.getProjectBySlug = read;
  }
  assert.deepEqual((await harness.service.project(OWNER, project.slug)).businessContext, { stage: "idea" });
});

/** The "Create design system" mission (Kairen Mission #91). */

test("createDesignSystemMission creates one Design mission with the templated request, then returns the open one, and creates a new one once it is closed", async () => {
  const harness = createHarness({ github: new FakeGitHub() });
  const project = await harness.createProject({}, simulationTeam());
  await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), repository: "acme/snapnotes", defaultBranch: "main", designSystemPath: "styleguide" });

  const first = await harness.service.createDesignSystemMission(OWNER, project.slug);
  assert.equal(first.created, true);
  assert.equal(first.mission.title, "Create the design system");
  assert.equal(first.mission.type, "design");
  for (const expected of ["styleguide/README.md", "styleguide/responsive.md", "styleguide/tokens.json", "never invent", "breakpoints", "navigation", "44 px"]) {
    assert.ok(first.mission.request.includes(expected), `request mentions ${expected}`);
  }

  const second = await harness.service.createDesignSystemMission(OWNER, project.slug);
  assert.equal(second.created, false);
  assert.equal(second.mission.id, first.mission.id);
  assert.equal((await harness.store.listMissions(project.id)).filter((mission) => mission.title === "Create the design system").length, 1);

  await harness.service.cancelMission(OWNER, project.slug, first.mission.number);
  const third = await harness.service.createDesignSystemMission(OWNER, project.slug);
  assert.equal(third.created, true);
  assert.notEqual(third.mission.id, first.mission.id);
});

test("concurrent createDesignSystemMission calls create exactly one mission and all return it", async () => {
  const harness = createHarness({ github: new FakeGitHub() });
  const project = await harness.createProject({}, simulationTeam());
  await harness.service.updateProject(OWNER, project.slug, { ...settingsOf(project), repository: "acme/snapnotes", defaultBranch: "main" });

  const results = await Promise.all(Array.from({ length: 5 }, () => harness.service.createDesignSystemMission(OWNER, project.slug)));
  assert.equal(results.filter((result) => result.created).length, 1);
  assert.equal(new Set(results.map((result) => result.mission.id)).size, 1);
  assert.equal((await harness.store.listMissions(project.id)).filter((mission) => mission.title === "Create the design system").length, 1);
});

test("createDesignSystemMission is refused without a repository", async () => {
  const harness = createHarness();
  const project = await harness.createProject({}, simulationTeam());
  await assert.rejects(harness.service.createDesignSystemMission(OWNER, project.slug), ValidationError);
});

test("the create offer shows only for an absent design system with a repository, as a link while its mission is open", () => {
  const repository = { owner: "acme", name: "snapnotes", defaultBranch: "main" } as Project["repository"];
  const snapshot = (status: "absent" | "found" | "truncated" | "no_repository") => ({ path: "design/", text: "", chars: 0, truncated: false, readAt: "2026-01-01T00:00:00Z", status });
  assert.deepEqual(createDesignSystemOffer({ repository, designSystem: snapshot("absent") }, []), { kind: "button" });
  assert.equal(createDesignSystemOffer({ repository: undefined, designSystem: snapshot("absent") }, []), undefined);
  assert.equal(createDesignSystemOffer({ repository, designSystem: snapshot("found") }, []), undefined);
  assert.equal(createDesignSystemOffer({ repository, designSystem: snapshot("truncated") }, []), undefined);
  assert.equal(createDesignSystemOffer({ repository, designSystem: undefined }, []), undefined);
  const mission = { number: 4, title: "Create the design system", status: "in_progress" as const };
  assert.deepEqual(createDesignSystemOffer({ repository, designSystem: snapshot("absent") }, [mission]), { kind: "open", number: 4 });
  assert.deepEqual(createDesignSystemOffer({ repository, designSystem: snapshot("absent") }, [{ ...mission, status: "released" }]), { kind: "button" });
  assert.deepEqual(createDesignSystemOffer({ repository, designSystem: snapshot("absent") }, [{ ...mission, status: "cancelled" }]), { kind: "button" });
});

/** Accepting and dismissing the Release Manager's release flag proposals on the Releases page (Kairen Mission #213, `patch-release-cadence`). */

const STORES: Array<{ name: string; open(): Promise<{ store?: ControlStore; close(): Promise<void> }> }> = [
  { name: "memory", open: async () => ({ close: async () => {} }) },
  {
    name: "postgres",
    async open() {
      const handle = await createPgliteSqlClient();
      return { store: new PostgresControlStore({ client: handle.client }), close: () => handle.close() };
    },
  },
];

/**
 * A language-model Release Manager that splits the offered missions in two
 * deliverables, `notes-search` for the first two and `notes-tags` for the
 * rest, with a summary worded anew on every call (as a model does). `during`
 * runs while the call is in flight; `offered` records the mission numbers
 * offered on the last call.
 */
function twoProposals(state: { calls: number; during?: () => Promise<void>; offered?: number[] }): AgentProvider {
  return {
    ...createSimulationProvider({ delayMs: 0 }),
    async proposeDeliverables(_context, input) {
      state.calls += 1;
      state.offered = input.deliverables.flatMap((deliverable) => deliverable.missions.map((mission) => mission.number));
      const during = state.during;
      state.during = undefined;
      await during?.();
      const numbers = input.deliverables.flatMap((deliverable) => deliverable.missions.map((mission) => mission.number)).sort((a, b) => a - b);
      return {
        deliverables: [
          { name: "Notes search", summary: `Find your notes (take ${state.calls}).`, missionNumbers: numbers.slice(0, 2), proposeReleaseFlag: "notes-search" },
          { name: "Notes tags", summary: `Label your notes (take ${state.calls}).`, missionNumbers: numbers.slice(2), proposeReleaseFlag: "notes-tags" },
        ],
      };
    },
  };
}

async function withFlag(value: "true" | "false", run: () => Promise<void>): Promise<void> {
  const previous = process.env.FEATURE_FLAG_PATCH_RELEASE_CADENCE;
  process.env.FEATURE_FLAG_PATCH_RELEASE_CADENCE = value;
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env.FEATURE_FLAG_PATCH_RELEASE_CADENCE;
    else process.env.FEATURE_FLAG_PATCH_RELEASE_CADENCE = previous;
  }
}

async function proposalSetup(store: ControlStore | undefined, state: { calls: number; during?: () => Promise<void>; offered?: number[] }) {
  // A clock that moves on every read, so a change right after the page load never shares its revision.
  let tick = Date.parse("2026-10-04T15:00:00.000Z");
  const harness = createHarness({ store, now: () => new Date((tick += 1000)), providers: { simulation: twoProposals(state) } });
  const project = await harness.createProject({}, simulationTeam({ release_manager: "simulation" }));
  for (const text of ["Add search to the notes", "Add search filters to the notes", "Add tags to the notes", "Add tag colours to the notes"]) await harness.request(project, text);
  await harness.orchestrator.advanceProject(project.id);
  const page = await harness.service.deliverables(OWNER, project.slug);
  assert.deepEqual(page.map((deliverable) => [deliverable.proposedReleaseFlag, deliverable.releaseFlag]), [["notes-search", undefined], ["notes-tags", undefined]]);
  /** Moves the clock on, past the Release Manager's cooldown for instance. */
  const later = (ms: number) => {
    tick += ms;
  };
  return { harness, project, page, later };
}

/** What the Releases page sends with Accept: the proposal it shows and the deliverable's missions. */
const shown = (deliverable: Deliverable) => ({ proposedReleaseFlag: deliverable.proposedReleaseFlag ?? "", missionNumbers: deliverable.missionNumbers });

for (const { name, open } of STORES) {
  test(`${name}: two proposals accepted one after the other from the same page both persist, through a project pass and later proposals`, async () => {
    const { store, close } = await open();
    try {
      await withFlag("true", async () => {
        const state = { calls: 0 };
        const { harness, project, page } = await proposalSetup(store, state);
        const [first, second] = page;
        await harness.service.acceptReleaseFlagProposal(OWNER, project.slug, first.id, shown(first));
        // The second Accept still carries the page's proposal of its own deliverable.
        await harness.service.acceptReleaseFlagProposal(OWNER, project.slug, second.id, shown(second));

        const calls = state.calls;
        await harness.orchestrator.advanceProject(project.id);
        // Both deliverables are flagged: nothing is left to offer the Release Manager, so it is not asked again.
        assert.equal(state.calls, calls);
        const reloaded = await harness.service.deliverables(OWNER, project.slug);
        assert.deepEqual(reloaded.map((deliverable) => [deliverable.id, deliverable.releaseFlag, deliverable.proposedReleaseFlag]), [
          [first.id, "notes-search", undefined],
          [second.id, "notes-tags", undefined],
        ]);
      });
    } finally {
      await close();
    }
  });

  test(`${name}: a deliverable with an accepted flag is never offered to a later Release Manager proposal`, async () => {
    const { store, close } = await open();
    try {
      await withFlag("true", async () => {
        const state: { calls: number; offered?: number[] } = { calls: 0 };
        const { harness, project, page } = await proposalSetup(store, state);
        const [first, second] = page;
        await harness.service.acceptReleaseFlagProposal(OWNER, project.slug, first.id, shown(first));
        const calls = state.calls;
        // Two more missions give the Release Manager something to regroup besides the second deliverable.
        for (const text of ["Add an archive to the notes", "Add archive search to the notes"]) await harness.request(project, text);
        await harness.orchestrator.advanceProject(project.id);
        assert.ok(state.calls > calls, "the Release Manager proposed again");
        assert.ok(!first.missionNumbers.some((number) => state.offered?.includes(number)), `the flagged deliverable was offered: ${state.offered?.join(", ")}`);
        assert.ok(second.missionNumbers.every((number) => state.offered?.includes(number)));
        const reloaded = await harness.service.deliverables(OWNER, project.slug);
        const flagged = reloaded.find((deliverable) => deliverable.id === first.id);
        assert.deepEqual([flagged?.releaseFlag, flagged?.proposedReleaseFlag, flagged?.missionNumbers, flagged?.summary], ["notes-search", undefined, first.missionNumbers, first.summary]);
        assert.equal(reloaded.filter((deliverable) => deliverable.releaseFlag === "notes-search" || deliverable.proposedReleaseFlag === "notes-search").length, 1);
      });
    } finally {
      await close();
    }
  });

  test(`${name}: an Accept made while a project pass waits on the Release Manager is not overwritten by that pass`, async () => {
    const { store, close } = await open();
    try {
      await withFlag("true", async () => {
        const state: { calls: number; during?: () => Promise<void> } = { calls: 0 };
        const { harness, project, page } = await proposalSetup(store, state);
        const [first] = page;
        state.during = () => harness.service.acceptReleaseFlagProposal(OWNER, project.slug, first.id, shown(first)).then(() => undefined);
        // A new mission changes what the Release Manager is offered, so the pass asks it again.
        await harness.request(project, "Add an archive to the notes");
        assert.equal(state.during, undefined, "the Accept ran during the pass");
        const [accepted] = await harness.service.deliverables(OWNER, project.slug);
        assert.deepEqual([accepted.releaseFlag, accepted.proposedReleaseFlag], ["notes-search", undefined]);
      });
    } finally {
      await close();
    }
  });

  test(`${name}: Dismiss clears the proposal for good and sets no flag; an Accept from the page before it is a visible conflict that changes nothing`, async () => {
    const { store, close } = await open();
    try {
      await withFlag("true", async () => {
        const { harness, project, page } = await proposalSetup(store, { calls: 0 });
        const [first] = page;
        await harness.service.dismissReleaseFlagProposal(OWNER, project.slug, first.id, first.proposedReleaseFlag);
        await harness.orchestrator.advanceProject(project.id);
        const [dismissed] = await harness.service.deliverables(OWNER, project.slug);
        assert.deepEqual([dismissed.releaseFlag, dismissed.proposedReleaseFlag], [undefined, undefined]);

        // The page still showing the dismissed proposal: a visible conflict, nothing changes.
        const before = await harness.service.deliverables(OWNER, project.slug);
        await assert.rejects(harness.service.acceptReleaseFlagProposal(OWNER, project.slug, first.id, shown(first)), /notes-search was already accepted or dismissed/);
        await assert.rejects(harness.service.dismissReleaseFlagProposal(OWNER, project.slug, first.id, first.proposedReleaseFlag), /notes-search was already accepted or dismissed/);
        assert.deepEqual(await harness.service.deliverables(OWNER, project.slug), before);

        // Without the shown proposal (a form built by hand), Accept on a settled deliverable is refused too, without a crash.
        await assert.rejects(harness.service.acceptReleaseFlagProposal(OWNER, project.slug, first.id), /no proposed release flag/);
        assert.deepEqual(await harness.service.deliverables(OWNER, project.slug), before);
      });
    } finally {
      await close();
    }
  });

  test(`${name}: a rename or a reworded summary since the page load does not stop Accept or Dismiss of the same proposal`, async () => {
    const { store, close } = await open();
    try {
      await withFlag("true", async () => {
        const { harness, project, page, later } = await proposalSetup(store, { calls: 0 });
        const [first, second] = page;
        // The owner renames the first deliverable; a mission's title changes, and once the
        // Release Manager's cooldown is over, a project pass rewords both summaries.
        await harness.service.renameDeliverable(OWNER, project.slug, first.id, "Search everywhere");
        const retitled = await harness.store.getMissionByNumber(project.id, first.missionNumbers[0]);
        assert.ok(retitled);
        await harness.store.updateMission({ ...retitled, title: `${retitled.title} (renamed)` });
        later(31 * 60_000);
        await harness.orchestrator.advanceProject(project.id);
        const [renamed, reworded] = await harness.service.deliverables(OWNER, project.slug);
        assert.deepEqual([renamed.id, renamed.name, renamed.proposedReleaseFlag, renamed.missionNumbers], [first.id, "Search everywhere", first.proposedReleaseFlag, first.missionNumbers]);
        assert.deepEqual([reworded.id, reworded.proposedReleaseFlag, reworded.missionNumbers], [second.id, second.proposedReleaseFlag, second.missionNumbers]);
        assert.notEqual(renamed.updatedAt, first.updatedAt);
        assert.notEqual(reworded.summary, second.summary);
        assert.notEqual(reworded.updatedAt, second.updatedAt);

        // Accept and Dismiss from the page loaded before both changes go through.
        await harness.service.acceptReleaseFlagProposal(OWNER, project.slug, first.id, shown(first));
        const [accepted] = await harness.service.deliverables(OWNER, project.slug);
        assert.deepEqual([accepted.name, accepted.releaseFlag, accepted.proposedReleaseFlag], ["Search everywhere", "notes-search", undefined]);
        await harness.service.dismissReleaseFlagProposal(OWNER, project.slug, second.id, second.proposedReleaseFlag);
        const [, dismissed] = await harness.service.deliverables(OWNER, project.slug);
        assert.deepEqual([dismissed.releaseFlag, dismissed.proposedReleaseFlag], [undefined, undefined]);
      });
    } finally {
      await close();
    }
  });

  test(`${name}: Accept is a visible conflict that changes nothing once the deliverable's missions changed, though Dismiss of the same proposal is not`, async () => {
    const { store, close } = await open();
    try {
      await withFlag("true", async () => {
        const { harness, project, page } = await proposalSetup(store, { calls: 0 });
        const [, second] = page;
        // A new mission joins the second deliverable on the next pass.
        await harness.request(project, "Add tag export to the notes");
        await harness.orchestrator.advanceProject(project.id);
        const before = await harness.service.deliverables(OWNER, project.slug);
        assert.equal(before[1].proposedReleaseFlag, second.proposedReleaseFlag);
        assert.notDeepEqual(before[1].missionNumbers, second.missionNumbers);
        await assert.rejects(harness.service.acceptReleaseFlagProposal(OWNER, project.slug, second.id, shown(second)), /missions of this deliverable changed/);
        assert.deepEqual(await harness.service.deliverables(OWNER, project.slug), before);
        // The page as refreshed: Accept goes through.
        await harness.service.acceptReleaseFlagProposal(OWNER, project.slug, second.id, shown(before[1]));
        assert.equal((await harness.service.deliverables(OWNER, project.slug))[1].releaseFlag, "notes-tags");
      });
    } finally {
      await close();
    }
  });
}

test("a replaced proposal refuses Accept and Dismiss from the page that showed the old one, and a set flag refuses Accept", async () => {
  await withFlag("true", async () => {
    const { harness, project, page } = await proposalSetup(undefined, { calls: 0 });
    const [first, second] = page;
    const stored = await harness.store.listDeliverables(project.id);
    await harness.store.replaceDeliverables(
      project.id,
      stored.map((deliverable) =>
        deliverable.id === first.id ? { ...deliverable, proposedReleaseFlag: "notes-find" } : deliverable.id === second.id ? { ...deliverable, releaseFlag: "notes-labels" } : deliverable,
      ),
    );
    const before = await harness.service.deliverables(OWNER, project.slug);
    await assert.rejects(harness.service.acceptReleaseFlagProposal(OWNER, project.slug, first.id, shown(first)), /now proposes notes-find instead of notes-search/);
    await assert.rejects(harness.service.dismissReleaseFlagProposal(OWNER, project.slug, first.id, first.proposedReleaseFlag), /now proposes notes-find instead of notes-search/);
    await assert.rejects(harness.service.acceptReleaseFlagProposal(OWNER, project.slug, second.id, shown(second)), /already has the release flag notes-labels/);
    assert.deepEqual(await harness.service.deliverables(OWNER, project.slug), before);
  });
});
