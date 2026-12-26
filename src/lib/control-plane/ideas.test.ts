import assert from "node:assert/strict";
import test from "node:test";
import type { AgentProvider } from "./agents/contracts";
import { createSimulationProvider, simulateIdeaSummary } from "./agents/simulation";
import { ideaMissionDraft } from "./explorations";
import { IdeaConvertedError, NotFoundError, ValidationError } from "./service";
import { createHarness, OWNER } from "./test-harness";

/** Mission #21: an exploration can be kept for later as an idea instead of becoming a mission. */

function explorerProvider(overrides: Partial<AgentProvider>): AgentProvider {
  return { ...createSimulationProvider(), ...overrides };
}

test("saving an idea: the Explorer summarizes the conversation, the idea points back to it, and no mission is created", async () => {
  const seen: string[][] = [];
  const harness = createHarness({
    providers: {
      simulation: explorerProvider({
        async summarizeIdea(_context, input) {
          seen.push(input.messages.map((message) => message.author));
          return { title: "  Export notes as PDF  ", summary: "  Export a note as a PDF from its screen, rendered on the server. Batch export is still open.  " };
        },
      }),
    },
  });
  const project = await harness.createProject();
  await harness.service.startExploration(OWNER, project.slug, "Could we export notes to PDF?");
  await assert.rejects(harness.service.saveIdea(OWNER, project.slug, 1), ValidationError, "nothing to keep before the first answer");
  await harness.service.answerExploration(OWNER, project.slug, 1);

  const { idea } = await harness.service.saveIdea(OWNER, project.slug, 1);
  const { exploration } = await harness.service.exploration(OWNER, project.slug, 1);
  assert.deepEqual(seen, [["human", "explorer"]], "the summary is written from the persisted conversation");
  assert.equal(idea.title, "Export notes as PDF");
  assert.equal(idea.summary, "Export a note as a PDF from its screen, rendered on the server. Batch export is still open.");
  assert.equal(idea.status, "saved");
  assert.deepEqual(idea.exploration, { id: exploration.id, number: 1 });
  assert.equal(idea.projectId, project.id);
  assert.equal(idea.createdBy, OWNER);
  assert.equal(exploration.status, "open", "the conversation stays as it was");
  assert.equal(exploration.messages.length, 2);

  const run = (await harness.store.listRuns(project.id)).find((item) => item.activity.includes("as an idea"));
  assert.equal(run?.status, "succeeded");

  // Ideas are not missions: nothing schedules, orders or dispatches them.
  await harness.settle(project);
  assert.deepEqual(await harness.store.listMissions(project.id), []);
  const workspace = await harness.service.workspace(OWNER, project.slug);
  assert.deepEqual(workspace.missions, []);
  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => entry.explorationNumber === 1 && /saved as an idea/.test(entry.message) && !entry.missionId));
});

test("the Ideas list shows every project's ideas, newest first, only to their owner", async () => {
  let minute = 0;
  const harness = createHarness({ now: () => new Date(Date.UTC(2026, 8, 1, 10, minute++)) });
  const first = await harness.createProject();
  const second = await harness.createProject({ name: "Flip", slug: "flip" });
  for (const project of [first, second]) {
    await harness.service.startExploration(OWNER, project.slug, `Could ${project.name} export notes?`);
    await harness.service.answerExploration(OWNER, project.slug, 1);
  }
  await harness.service.saveIdea(OWNER, first.slug, 1);
  await harness.service.saveIdea(OWNER, second.slug, 1);
  await harness.service.saveIdea(OWNER, first.slug, 1);

  const ideas = await harness.service.ideas(OWNER);
  assert.deepEqual(
    ideas.map((idea) => idea.projectSlug),
    [first.slug, "flip", first.slug],
  );
  assert.ok(ideas[0].createdAt > ideas[1].createdAt && ideas[1].createdAt > ideas[2].createdAt);
  assert.equal(ideas[1].projectName, "Flip");
  assert.match(ideas[0].summary, /^Simulated summary: Could/);
  assert.deepEqual(await harness.service.ideas("someone-else"), []);
  await assert.rejects(harness.service.saveIdea("someone-else", first.slug, 1), NotFoundError);
  await assert.rejects(harness.service.saveIdea(OWNER, first.slug, 9), NotFoundError);
});

test("a summary that fails saves nothing and leaves the exploration intact for a retry", async () => {
  let fail = true;
  const harness = createHarness({
    providers: {
      simulation: explorerProvider({
        async summarizeIdea() {
          if (fail) throw new Error("model overloaded");
          return { title: "", summary: "Tags on notes." };
        },
      }),
    },
  });
  const project = await harness.createProject();
  await harness.service.startExploration(OWNER, project.slug, "Can we add tags?");
  const { exploration: before } = await harness.service.answerExploration(OWNER, project.slug, 1);

  await assert.rejects(harness.service.saveIdea(OWNER, project.slug, 1), (error: unknown) => error instanceof ValidationError && /model overloaded/.test(error.message));
  assert.deepEqual(await harness.service.ideas(OWNER), []);
  const { exploration: after } = await harness.service.exploration(OWNER, project.slug, 1);
  assert.deepEqual(after, before);

  fail = false;
  const { idea } = await harness.service.saveIdea(OWNER, project.slug, 1);
  assert.equal(idea.title, before.title, "without a title from the Explorer, the exploration's is kept");
  assert.equal((await harness.service.ideas(OWNER)).length, 1);
});

test("an exploration that became a mission is not saved as an idea", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await harness.service.startExploration(OWNER, project.slug, "Could we export notes to PDF?");
  await harness.service.answerExploration(OWNER, project.slug, 1);
  await harness.service.convertExploration(OWNER, project.slug, 1, { title: "Export", request: "Export notes as PDF.", acceptanceCriteria: [], impactedAreas: [], outOfScope: [] });
  await assert.rejects(harness.service.saveIdea(OWNER, project.slug, 1), ValidationError);
});

// ----- Mission #22: viewing an idea, launching a mission from it, deleting it -----

async function withIdea(options: Parameters<typeof createHarness>[0] = {}) {
  const harness = createHarness(options);
  const project = await harness.createProject();
  await harness.service.startExploration(OWNER, project.slug, "Could we export notes to PDF?");
  await harness.service.answerExploration(OWNER, project.slug, 1);
  const { idea } = await harness.service.saveIdea(OWNER, project.slug, 1);
  return { harness, project, idea };
}

const EDITED = { title: "Export notes as PDF", request: "Export a note as a PDF from its screen.", acceptanceCriteria: ["A PDF downloads"], impactedAreas: [], outOfScope: [] };

test("an idea is read with its exploration and a mission draft prefilled from both, only by its owner", async () => {
  const { harness, project, idea } = await withIdea();
  const detail = await harness.service.idea(OWNER, idea.id);
  assert.equal(detail.idea.id, idea.id);
  assert.equal(detail.idea.projectSlug, project.slug);
  assert.equal(detail.exploration?.number, 1);
  assert.equal(detail.draft.title, idea.title);
  assert.ok(detail.draft.request.startsWith(idea.summary), "the clean summary comes first");
  assert.match(detail.draft.request, /From Exploration #1:\n\nQuestion: Could we export notes to PDF\?\n\nExplorer: /);

  await assert.rejects(harness.service.idea("someone-else", idea.id), NotFoundError);
  await assert.rejects(harness.service.idea(OWNER, "missing"), NotFoundError);
});

test("the prefilled draft takes the Explorer's draft when there is one, and keeps the whole conversation", () => {
  const draft = ideaMissionDraft(
    { title: "Idea title", summary: "The summary." },
    {
      number: 3,
      messages: [{ id: "m1", author: "human", content: "x".repeat(8000), at: "2026-09-01T10:00:00.000Z" }],
      draft: { title: "Drafted title", request: "Drafted request.", acceptanceCriteria: ["Works"], impactedAreas: ["src/app"], outOfScope: ["Batch"], at: "2026-09-01T10:00:00.000Z" },
    },
  );
  assert.equal(draft.title, "Drafted title");
  assert.ok(draft.request.startsWith("The summary.\n\nDrafted request.\n\nFrom Exploration #3:"));
  assert.ok(draft.request.endsWith(`Question: ${"x".repeat(8000)}`));
  assert.deepEqual([draft.acceptanceCriteria, draft.impactedAreas, draft.outOfScope], [["Works"], ["src/app"], ["Batch"]]);
  assert.deepEqual(ideaMissionDraft({ title: "Only", summary: "Kept." }), { title: "Only", request: "Kept.", acceptanceCriteria: [], impactedAreas: [], outOfScope: [] });
});

test("launching an idea creates the mission as edited, converts the idea and takes it off the active list; a second launch is refused", async () => {
  const { harness, project, idea } = await withIdea();
  const { idea: launched, mission } = await harness.service.launchIdea(OWNER, idea.id, EDITED);
  assert.equal(mission.title, "Export notes as PDF");
  assert.match(mission.request, /^Export a note as a PDF from its screen\./);
  assert.match(mission.request, /A PDF downloads/);
  assert.deepEqual(mission.exploration, idea.exploration);
  assert.equal(launched.status, "converted");
  assert.deepEqual(launched.mission, { id: mission.id, number: mission.number });
  assert.deepEqual(await harness.store.getIdea(idea.id), launched);
  assert.deepEqual(await harness.service.ideas(OWNER), [], "a converted idea leaves the active list");
  assert.equal((await harness.service.idea(OWNER, idea.id)).idea.status, "converted", "but can still be opened");

  await assert.rejects(harness.service.launchIdea(OWNER, idea.id, EDITED), (error: unknown) => error instanceof IdeaConvertedError && error.idea.mission?.number === mission.number);
  assert.equal((await harness.store.listMissions(project.id)).length, 1, "never two missions from one idea");
  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => entry.missionId === mission.id && /Idea “.*” became Mission #1/.test(entry.message)));
});

test("launching without a draft uses the prefilled one; two launches at once create one mission", async () => {
  const { harness, project, idea } = await withIdea();
  const results = await Promise.allSettled([harness.service.launchIdea(OWNER, idea.id), harness.service.launchIdea(OWNER, idea.id)]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const refused = results.find((result) => result.status === "rejected");
  assert.ok(refused && refused.reason instanceof IdeaConvertedError);
  const missions = await harness.store.listMissions(project.id);
  assert.equal(missions.length, 1);
  assert.ok(missions[0].request.startsWith(idea.summary));
});

test("a launch that fails leaves the idea active and unchanged; a refused draft or an inactive project converts nothing", async () => {
  const { harness, project, idea } = await withIdea();
  const createMission = harness.store.createMission.bind(harness.store);
  harness.store.createMission = async () => Promise.reject(new Error("database down"));
  await assert.rejects(harness.service.launchIdea(OWNER, idea.id, EDITED), /database down/);
  const released = await harness.store.getIdea(idea.id);
  assert.deepEqual({ ...released, launch: undefined, mission: undefined, updatedAt: idea.updatedAt }, { ...idea, launch: undefined, mission: undefined });
  assert.deepEqual((await harness.service.ideas(OWNER)).map((item) => item.id), [idea.id]);

  harness.store.createMission = createMission;
  await assert.rejects(harness.service.launchIdea(OWNER, idea.id, { ...EDITED, request: "   " }), ValidationError);
  await assert.rejects(harness.service.launchIdea("someone-else", idea.id, EDITED), NotFoundError);
  await harness.service.archiveProject(OWNER, project.slug);
  await assert.rejects(harness.service.launchIdea(OWNER, idea.id, EDITED), ValidationError);
  assert.deepEqual(await harness.store.getIdea(idea.id), released);
  assert.deepEqual(await harness.store.listMissions(project.id), []);
});

test("a launch cut short after creating its mission is finished on the next read, and a retry never creates a second one", async () => {
  const { harness, project, idea } = await withIdea();
  // The process dies right after the mission is created: the idea is never marked converted.
  const updateIdea = harness.store.updateIdea.bind(harness.store);
  harness.store.updateIdea = async (next, expected, launch) => {
    if (next.status === "converted") throw new Error("process terminated");
    return updateIdea(next, expected, launch);
  };
  await assert.rejects(harness.service.launchIdea(OWNER, idea.id, EDITED), /process terminated/);
  const [mission] = await harness.store.listMissions(project.id);
  assert.equal(mission.idea?.id, idea.id, "the mission remembers the launch that created it");
  const stuck = await harness.store.getIdea(idea.id);
  assert.equal(stuck?.status, "launching");
  assert.equal(stuck?.launch?.id, mission.idea?.launch);

  harness.store.updateIdea = updateIdea;
  await assert.rejects(harness.service.launchIdea(OWNER, idea.id, EDITED), (error: unknown) => error instanceof IdeaConvertedError && error.idea.mission?.id === mission.id);
  assert.equal((await harness.store.listMissions(project.id)).length, 1, "the retry finds the mission instead of creating another");
  const settled = await harness.store.getIdea(idea.id);
  assert.equal(settled?.status, "converted");
  assert.deepEqual(settled?.mission, { id: mission.id, number: mission.number });
  assert.equal(settled?.launch, undefined);
  assert.deepEqual(await harness.service.ideas(OWNER), []);
});

test("a launch cut short before creating its mission holds the idea only for the lease, then it returns to the list", async () => {
  let at = Date.UTC(2026, 8, 1, 10);
  const { harness, project, idea } = await withIdea({ now: () => new Date(at), leaseMs: 60_000 });
  // The claim is written, then the process dies before the intake runs.
  const stuck = { ...idea, status: "launching" as const, launch: { id: "lost", at: new Date(at).toISOString() } };
  assert.equal(await harness.store.updateIdea(stuck, "saved"), true);

  assert.deepEqual(await harness.service.ideas(OWNER), [], "a launch in flight keeps the idea off the list");
  await assert.rejects(harness.service.launchIdea(OWNER, idea.id, EDITED), (error: unknown) => error instanceof IdeaConvertedError && !error.idea.mission);
  assert.equal((await harness.service.idea(OWNER, idea.id)).idea.status, "launching");

  at += 60_000;
  assert.deepEqual((await harness.service.ideas(OWNER)).map((item) => item.id), [idea.id], "an abandoned claim is released");
  assert.equal((await harness.store.getIdea(idea.id))?.launch, undefined);
  const { mission } = await harness.service.launchIdea(OWNER, idea.id, EDITED);
  assert.equal((await harness.store.getIdea(idea.id))?.mission?.id, mission.id);
  assert.equal((await harness.store.listMissions(project.id)).length, 1);
});

test("a launch still running when its claim expires cannot let a retry create a second mission", async () => {
  let at = Date.UTC(2026, 8, 1, 10);
  const { harness, project, idea } = await withIdea({ now: () => new Date(at), leaseMs: 60_000 });
  const createMission = harness.store.createMission.bind(harness.store);
  const gates: Array<() => void> = [];
  const reached: Array<() => void> = [];
  const arrived = (count: number) => new Promise<void>((resolve) => (gates.length >= count ? resolve() : reached.push(resolve)));
  harness.store.createMission = async (mission) => {
    await new Promise<void>((resolve) => {
      gates.push(resolve);
      reached.splice(0).forEach((notify) => notify());
    });
    await createMission(mission);
  };

  const first = harness.service.launchIdea(OWNER, idea.id, EDITED);
  await arrived(1);
  // The first launch stalls past the lease: a retry releases its claim and launches again.
  at += 60_000;
  const second = harness.service.launchIdea(OWNER, idea.id, EDITED);
  await arrived(2);
  const reclaimed = await harness.store.getIdea(idea.id);
  assert.equal(reclaimed?.status, "launching");

  // The stalled launch persists its mission first, then the retry reaches the store.
  gates[0]();
  const { mission } = await first;
  gates[1]();
  await assert.rejects(second, (error: unknown) => error instanceof IdeaConvertedError && error.idea.mission?.id === mission.id);

  assert.deepEqual((await harness.store.listMissions(project.id)).map((item) => item.id), [mission.id], "one idea, one mission");
  const settled = await harness.store.getIdea(idea.id);
  assert.equal(settled?.status, "converted");
  assert.deepEqual(settled?.mission, { id: mission.id, number: mission.number });
  assert.equal(settled?.launch, undefined);
});

test("a launch whose claim was released meanwhile still records its mission on the idea", async () => {
  const { harness, project, idea } = await withIdea();
  const createMission = harness.store.createMission.bind(harness.store);
  harness.store.createMission = async (mission) => {
    await createMission(mission);
    // Someone released the claim while the intake ran.
    const current = await harness.store.getIdea(idea.id);
    await harness.store.updateIdea({ ...current!, status: "saved", launch: undefined }, "launching");
  };
  const { idea: launched, mission } = await harness.service.launchIdea(OWNER, idea.id, EDITED);
  assert.deepEqual(launched.mission, { id: mission.id, number: mission.number });
  assert.deepEqual(await harness.store.getIdea(idea.id), launched, "the final write is checked, not assumed");
  assert.equal((await harness.store.listMissions(project.id)).length, 1);
});

test("deleting an idea removes it for good and leaves a mission launched from it untouched", async () => {
  const { harness, project, idea } = await withIdea();
  await assert.rejects(harness.service.deleteIdea("someone-else", idea.id), NotFoundError);
  const { mission } = await harness.service.launchIdea(OWNER, idea.id, EDITED);
  await harness.service.deleteIdea(OWNER, idea.id);
  assert.equal(await harness.store.getIdea(idea.id), undefined);
  await assert.rejects(harness.service.idea(OWNER, idea.id), NotFoundError);
  await assert.rejects(harness.service.deleteIdea(OWNER, idea.id), NotFoundError);
  assert.equal((await harness.store.getMission(mission.id))?.title, "Export notes as PDF");
  assert.equal((await harness.service.exploration(OWNER, project.slug, 1)).exploration.status, "open", "nor the exploration");
});

test("the simulated summary is short, plain and says it is simulated", () => {
  const output = simulateIdeaSummary({
    messages: [
      { author: "human", content: `Could we   export notes\nto PDF? ${"and more ".repeat(60)}` },
      { author: "explorer", content: "A long **markdown** answer the list never shows." },
    ],
  });
  assert.ok(output.title);
  assert.match(output.summary, /^Simulated summary: Could we export notes to PDF\?/);
  assert.ok(output.summary.length < 280);
  assert.ok(!output.summary.includes("markdown"));
});

// ----- Mission #160: creating a mission directly from an idea -----

test("creating a mission from an idea uses the composer path, links it on the idea and keeps the idea listed", async () => {
  const { harness, project, idea } = await withIdea();
  const request = `  ${idea.title}\n\n${idea.summary}\n\nExtra detail.  `;
  const { mission, created, idea: linked } = await harness.service.createMissionFromIdea(OWNER, idea.id, { request, mode: "autopilot" });
  assert.equal(created, true);
  assert.equal(mission.request, request, "stored exactly as submitted");
  assert.equal(mission.status, "inbox");
  assert.equal(mission.projectId, project.id);
  assert.equal(mission.track, "autopilot");
  assert.equal(mission.idea?.id, idea.id, "the mission records its idea, which stays saved (not converted)");
  assert.equal(linked.status, "saved");
  assert.equal(linked.missionNumber, mission.number);
  assert.equal((await harness.store.getIdea(idea.id))?.missionNumber, mission.number);
  const listed = await harness.service.ideas(OWNER);
  assert.deepEqual(
    listed.map((item) => [item.id, item.status, item.missionNumber]),
    [[idea.id, "saved", mission.number]],
  );

  const composer = (await harness.service.submitRequest(OWNER, project.slug, request, [], "autopilot")).result;
  assert.equal(composer.kind, "mission");
  if (composer.kind === "mission") {
    const blank = (value: typeof mission) => ({ ...value, id: "", number: 0, createdAt: "", updatedAt: "", history: [], idea: undefined });
    assert.deepEqual(blank(composer.mission), blank(mission));
  }
});

test("a second creation from the same idea returns the existing mission, even when requested at once", async () => {
  const { harness, project, idea } = await withIdea();
  const settled = await Promise.allSettled([harness.service.createMissionFromIdea(OWNER, idea.id, { request: "Build it." }), harness.service.createMissionFromIdea(OWNER, idea.id, { request: "Build it." })]);
  const won = settled.filter((outcome) => outcome.status === "fulfilled" && outcome.value.created);
  assert.equal(won.length, 1, "only the claim's winner creates the mission");
  for (const outcome of settled) if (outcome.status === "rejected") assert.ok(outcome.reason instanceof ValidationError, "the loser is told a creation is under way");
  const a = (won[0] as PromiseFulfilledResult<{ mission: { number: number } }>).value;
  const again = await harness.service.createMissionFromIdea(OWNER, idea.id, { request: "Something else." });
  assert.equal(again.created, false);
  assert.equal(again.mission.number, a.mission.number);
  assert.equal((await harness.store.listMissions(project.id)).length, 1, "never two missions from one idea");
});

test("an idea claimed by another instance gets no mission until the claim is released", async () => {
  const { harness, project, idea } = await withIdea();
  assert.equal(await harness.store.claimIdeaMission(idea.id, { id: "other", at: new Date().toISOString() }, "1970-01-01T00:00:00.000Z"), true);
  assert.equal(await harness.store.claimIdeaMission(idea.id, { id: "third", at: new Date().toISOString() }, "1970-01-01T00:00:00.000Z"), false);
  await assert.rejects(harness.service.createMissionFromIdea(OWNER, idea.id, { request: "Build it." }), ValidationError);
  assert.deepEqual(await harness.store.listMissions(project.id), []);
  await harness.store.releaseIdeaMission(idea.id, "other");
  assert.equal((await harness.service.createMissionFromIdea(OWNER, idea.id, { request: "Build it." })).created, true);
});

test("a mission created before the idea was linked is found and linked by a retry, not duplicated", async () => {
  const { harness, project, idea } = await withIdea();
  const realLink = harness.store.linkIdeaMission.bind(harness.store);
  harness.store.linkIdeaMission = async () => {
    throw new Error("process stopped before linking");
  };
  await assert.rejects(harness.service.createMissionFromIdea(OWNER, idea.id, { request: "Build it." }), /stopped before linking/);
  harness.store.linkIdeaMission = realLink;
  const orphan = await harness.store.listMissions(project.id);
  assert.equal(orphan.length, 1);
  assert.equal((await harness.store.getIdea(idea.id))?.missionNumber, undefined);
  const retried = await harness.service.createMissionFromIdea(OWNER, idea.id, { request: "Build it." });
  assert.equal(retried.created, false);
  assert.equal(retried.mission.number, orphan[0].number);
  assert.equal(retried.idea.missionNumber, orphan[0].number);
  assert.equal((await harness.store.listMissions(project.id)).length, 1, "never two missions from one idea");
});

test("a link refused after the claim was taken over is an error, not a success", async () => {
  const { harness, project, idea } = await withIdea();
  harness.store.linkIdeaMission = async () => false;
  await assert.rejects(harness.service.createMissionFromIdea(OWNER, idea.id, { request: "Build it." }), ValidationError);
  assert.equal((await harness.store.listMissions(project.id)).length, 1);
  assert.equal((await harness.store.getIdea(idea.id))?.missionNumber, undefined);
});

test("an empty request creates no mission and leaves the idea unlinked; someone else's idea is not found", async () => {
  const { harness, project, idea } = await withIdea();
  await assert.rejects(harness.service.createMissionFromIdea(OWNER, idea.id, { request: "  \n " }), ValidationError);
  assert.deepEqual(await harness.store.listMissions(project.id), []);
  assert.equal((await harness.store.getIdea(idea.id))?.missionNumber, undefined);
  assert.equal((await harness.store.getIdea(idea.id))?.missionClaim, undefined, "the failed attempt released its claim");
  await assert.rejects(harness.service.createMissionFromIdea("someone-else", idea.id, { request: "Build it." }), NotFoundError);
});

test("an idea stored without a mission link loads and saves unchanged", async () => {
  const { harness, idea } = await withIdea();
  const stored = await harness.store.getIdea(idea.id);
  assert.ok(stored && !("missionNumber" in stored));
  assert.equal(await harness.store.updateIdea({ ...stored, title: "Renamed" }, "saved"), true);
  const renamed = await harness.store.getIdea(idea.id);
  assert.equal(renamed?.title, "Renamed");
  assert.ok(renamed && !("missionNumber" in renamed));
});
