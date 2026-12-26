import assert from "node:assert/strict";
import test from "node:test";
import { attentionItems } from "./attention";
import { parseDescriptionReview, type AgentProvider, type DescriptionReviewInput, type DescriptionReviewOutput, type DevelopmentInput } from "./agents/contracts";
import { descriptionReviewPrompt } from "./agents/language-model";
import { createSimulationProvider } from "./agents/simulation";
import { canPause, developerRunInFlight } from "./domain/mission-machine";
import type { Mission, MissionStatus, Project } from "./domain/types";
import { createHarness, OWNER, type Harness } from "./test-harness";

/** Mission #453: Pause, the description edited while paused, and the Product Owner's review on Resume. */

type Review = (input: DescriptionReviewInput) => DescriptionReviewOutput;

const approve: Review = () => ({ outcome: "approved", reason: "Clear and within scope.", developerInstructions: "" });

function setup(review: Review = approve) {
  const reviews: DescriptionReviewInput[] = [];
  const developed: DevelopmentInput[] = [];
  let current = review;
  const simulation = createSimulationProvider();
  const provider: AgentProvider = {
    ...simulation,
    develop: (context, input) => {
      developed.push(input);
      return simulation.develop!(context, input);
    },
    reviewMissionDescription: async (_context, input) => {
      reviews.push(input);
      return current(input);
    },
  };
  const harness = createHarness({ providers: { simulation: provider } });
  return { harness, reviews, developed, setReview: (next: Review) => (current = next) };
}

/** A mission set in `status` after its request went through the simulated team (whose runs the tests then ignore). */
async function missionIn(harness: Harness, status: MissionStatus, extra: Partial<Mission> = {}): Promise<{ project: Project; mission: Mission }> {
  const project = await harness.createProject();
  const number = await harness.request(project, "Add an export of notes to Markdown files");
  const created = await harness.store.getMissionByNumber(project.id, number);
  assert.ok(created?.spec, "the Product Owner specified it");
  const mission = await harness.store.updateMission({ ...created, status, blocker: undefined, waiting: undefined, activeRun: undefined, ...extra });
  return { project, mission };
}

async function reload(harness: Harness, mission: Mission): Promise<Mission> {
  const found = await harness.store.getMission(mission.id);
  assert.ok(found);
  return found;
}

test("only a specified mission in development or validation, not paused, merged or released, can be paused", () => {
  const spec = { summary: "s", acceptanceCriteria: [], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] };
  for (const status of ["ready", "in_progress", "testing", "review"] as const) assert.equal(canPause({ status, spec }), true, status);
  for (const status of ["inbox", "refining", "ready_to_merge", "merged", "ready_for_release", "released", "blocked", "cancelled"] as const) assert.equal(canPause({ status, spec }), false, status);
  assert.equal(canPause({ status: "in_progress" }), false, "no specification yet");
});

test("Pause is refused on a merged mission and accepted on one in testing", async () => {
  const { harness } = setup();
  const merged = await missionIn(harness, "merged");
  const refused = await harness.service.pauseMission(OWNER, merged.project.slug, merged.mission.number);
  assert.equal(refused.result.ok, false);
  assert.equal((await reload(harness, merged.mission)).pause, undefined);

  const other = setup().harness;
  const testing = await missionIn(other, "testing");
  const { result } = await other.service.pauseMission(OWNER, testing.project.slug, testing.mission.number);
  assert.equal(result.ok, true);
  const paused = await reload(other, testing.mission);
  assert.equal(paused.pause?.description, testing.mission.spec!.summary);
  assert.equal(paused.status, "testing");
});

test("a paused mission gets no agent run and no hand-over until it resumes", async () => {
  const { harness, developed } = setup();
  const { project, mission } = await missionIn(harness, "ready", { dispatch: undefined, pullRequest: undefined, corrections: 0 });
  developed.length = 0;
  await harness.service.pauseMission(OWNER, project.slug, mission.number);
  const runsBefore = (await harness.store.listRuns(project.id, { missionId: mission.id })).length;
  await harness.settle(project);
  await harness.settle(project);
  const paused = await reload(harness, mission);
  assert.equal(paused.status, "ready");
  assert.equal(paused.dispatch, undefined);
  assert.equal(developed.length, 0);
  assert.equal((await harness.store.listRuns(project.id, { missionId: mission.id })).length, runsBefore);
});

test("saving the description while paused stores the text and starts no agent", async () => {
  const { harness, reviews, developed } = setup();
  const { project, mission } = await missionIn(harness, "in_progress", { dispatch: undefined, corrections: 0 });
  developed.length = 0;
  await harness.service.pauseMission(OWNER, project.slug, mission.number);
  const runsBefore = (await harness.store.listRuns(project.id, { missionId: mission.id })).length;
  const { result } = await harness.service.saveMissionDescription(OWNER, project.slug, mission.number, "  Export notes to Markdown, one file per note.  ");
  assert.equal(result.ok, true);
  const saved = await reload(harness, mission);
  assert.equal(saved.pause?.description, "Export notes to Markdown, one file per note.");
  assert.equal(saved.spec?.summary, mission.spec!.summary, "the specification keeps the approved text");
  assert.deepEqual(saved.spec?.acceptanceCriteria, mission.spec!.acceptanceCriteria);
  assert.deepEqual(saved.spec?.outOfScope, mission.spec!.outOfScope);
  assert.equal(reviews.length, 0);
  assert.equal(developed.length, 0);
  assert.equal((await harness.store.listRuns(project.id, { missionId: mission.id })).length, runsBefore);
});

test("the description cannot be saved on a mission that is not paused", async () => {
  const { harness } = setup();
  const { project, mission } = await missionIn(harness, "in_progress");
  const { result } = await harness.service.saveMissionDescription(OWNER, project.slug, mission.number, "New text");
  assert.equal(result.ok, false);
  assert.equal((await reload(harness, mission)).pause, undefined);
});

test("Resume sends the edited description to the Product Owner; approved, the mission leaves the pause and work resumes from its step", async () => {
  const { harness, reviews, developed } = setup();
  const { project, mission } = await missionIn(harness, "ready", { dispatch: undefined, pullRequest: undefined, corrections: 0 });
  developed.length = 0;
  await harness.service.pauseMission(OWNER, project.slug, mission.number);
  await harness.service.saveMissionDescription(OWNER, project.slug, mission.number, "Export notes to Markdown, one file per note.");
  const { result } = await harness.service.resumeMission(OWNER, project.slug, mission.number);
  assert.equal(result.ok, true);
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].description, "Export notes to Markdown, one file per note.");
  assert.equal(reviews[0].spec.summary, mission.spec!.summary, "the Product Owner sees the description before the edit");
  const resumed = await reload(harness, mission);
  assert.equal(resumed.pause, undefined);
  assert.equal(resumed.spec?.summary, "Export notes to Markdown, one file per note.");
  assert.equal(resumed.status, "ready");
  await harness.settle(project);
  assert.ok(developed.length >= 1, "the developer is handed the mission");
  assert.equal(developed[0].spec.summary, "Export notes to Markdown, one file per note.");
});

test("approved, the scheduled advance dispatches the mission's next step on its own pass, with no trigger from the Resume action", async () => {
  const { harness, developed } = setup();
  const { project, mission } = await missionIn(harness, "ready", { dispatch: undefined, pullRequest: undefined, corrections: 0 });
  developed.length = 0;
  await harness.service.pauseMission(OWNER, project.slug, mission.number);
  await harness.service.saveMissionDescription(OWNER, project.slug, mission.number, "Export notes to Markdown, one file per note.");
  // The cron's pass (/api/cron/advance) leaves the paused mission alone.
  await harness.service.advanceProjectsInFlight();
  assert.equal(developed.length, 0);
  assert.equal((await harness.service.resumeMission(OWNER, project.slug, mission.number)).result.ok, true);
  assert.equal(developed.length, 0, "the review alone starts no agent work");
  // Approved, the mission is in flight again: the next scheduled pass picks it up.
  const pass = await harness.service.advanceProjectsInFlight();
  assert.equal(pass.advanced, 1);
  assert.ok(developed.length >= 1, "the developer is handed the mission");
  assert.equal(developed[0].spec.summary, "Export notes to Markdown, one file per note.");
});

test("approved after the owner answers the Product Owner's question, the scheduled advance dispatches the mission", async () => {
  const { harness, developed, setReview } = setup(() => ({ outcome: "clarification", reason: "Which file name should each note get?", developerInstructions: "" }));
  const { project, mission } = await missionIn(harness, "ready", { dispatch: undefined, pullRequest: undefined, corrections: 0 });
  developed.length = 0;
  await harness.service.pauseMission(OWNER, project.slug, mission.number);
  await harness.service.resumeMission(OWNER, project.slug, mission.number);
  const decisionId = (await reload(harness, mission)).pause?.decisionId;
  assert.ok(decisionId);
  setReview(approve);
  assert.equal((await harness.service.answerDecision(OWNER, decisionId, { text: "The note's title." })).result.ok, true);
  await harness.service.advanceProjectsInFlight();
  assert.ok(developed.length >= 1, "the developer is handed the mission");
});

test("rejected, the mission stays paused and keeps the Product Owner's reason", async () => {
  const { harness, developed } = setup(() => ({ outcome: "rejected", reason: "It asks for PDF export, which is out of scope.", developerInstructions: "" }));
  const { project, mission } = await missionIn(harness, "ready", { dispatch: undefined, pullRequest: undefined, corrections: 0 });
  developed.length = 0;
  await harness.service.pauseMission(OWNER, project.slug, mission.number);
  await harness.service.saveMissionDescription(OWNER, project.slug, mission.number, "Export notes to PDF too.");
  const { result } = await harness.service.resumeMission(OWNER, project.slug, mission.number);
  assert.equal(result.ok, false);
  assert.match(result.message, /out of scope/);
  const paused = await reload(harness, mission);
  assert.equal(paused.pause?.review?.outcome, "rejected");
  assert.equal(paused.pause?.review?.reason, "It asks for PDF export, which is out of scope.");
  assert.equal(paused.pause?.description, "Export notes to PDF too.");
  assert.equal(paused.spec?.summary, mission.spec!.summary);
  await harness.settle(project);
  assert.equal(developed.length, 0);
});

test("a clarification opens a decision in Needs your attention; the mission stays paused until it is answered, then the edit is reviewed again", async () => {
  const { harness, reviews, setReview } = setup(() => ({ outcome: "clarification", reason: "Which file name should each note get?", developerInstructions: "" }));
  const { project, mission } = await missionIn(harness, "ready", { dispatch: undefined, pullRequest: undefined, corrections: 0 });
  await harness.service.pauseMission(OWNER, project.slug, mission.number);
  await harness.service.saveMissionDescription(OWNER, project.slug, mission.number, "Export each note to its own Markdown file.");
  const { result } = await harness.service.resumeMission(OWNER, project.slug, mission.number);
  assert.equal(result.ok, false);

  const paused = await reload(harness, mission);
  assert.ok(paused.pause?.decisionId);
  assert.equal(paused.pause.review?.outcome, "clarification");
  const decision = await harness.store.getDecision(paused.pause.decisionId);
  assert.equal(decision?.status, "open");
  assert.equal(decision?.kind, "clarification");
  assert.equal(decision?.question, "Which file name should each note get?");
  const attention = attentionItems({ slug: project.slug, missions: [paused], openDecisions: [decision!] });
  assert.ok(attention.some((item) => item.decision?.id === decision!.id), "the question is in Needs your attention");

  // Resume waits for the answer.
  assert.equal((await harness.service.resumeMission(OWNER, project.slug, mission.number)).result.ok, false);
  assert.equal(reviews.length, 1);
  await harness.settle(project);
  assert.ok((await reload(harness, mission)).pause, "still paused");

  setReview(approve);
  await harness.service.answerDecision(OWNER, decision!.id, { text: "The note's title, in kebab case." });
  assert.equal(reviews.length, 2);
  assert.deepEqual(reviews[1].answers, [{ question: "Which file name should each note get?", answer: "The note's title, in kebab case." }]);
  const resumed = await reload(harness, mission);
  assert.equal(resumed.pause, undefined);
  assert.equal(resumed.spec?.summary, "Export each note to its own Markdown file.");
});

test("approved on a mission whose pull request is in testing, only the Product Owner's change goes back to the developer", async () => {
  const { harness } = setup(() => ({ outcome: "approved", reason: "A smaller change.", developerInstructions: "Name each file after the note's title." }));
  const { project, mission } = await missionIn(harness, "testing", { corrections: 1, correctionAllowance: 0 });
  await harness.service.pauseMission(OWNER, project.slug, mission.number);
  await harness.service.saveMissionDescription(OWNER, project.slug, mission.number, "Export notes to Markdown files named after their titles.");
  const { result } = await harness.orchestrator.resumeMission(project, mission.id).then((result) => ({ result }));
  assert.equal(result.ok, true);
  const resumed = await reload(harness, mission);
  assert.equal(resumed.pause, undefined);
  assert.equal(resumed.status, "in_progress");
  assert.equal(resumed.corrections, 2);
  assert.equal(resumed.correctionAllowance, 1, "the owner's change does not count against the correction limit");
  assert.equal(resumed.feedback.length, 1);
  assert.match(resumed.feedback[0], /Name each file after the note's title\./);
});

test("Resume waits while the developer's handed-over run has not ended; the paused mission still follows it", async () => {
  const { harness, reviews } = setup();
  const dispatch = { round: 0, at: new Date().toISOString(), mode: "external" as const };
  const { project, mission } = await missionIn(harness, "in_progress", { corrections: 0, dispatch, pullRequest: undefined });
  assert.equal(developerRunInFlight({ ...mission }), true);
  await harness.service.pauseMission(OWNER, project.slug, mission.number);
  const { result } = await harness.service.resumeMission(OWNER, project.slug, mission.number);
  assert.equal(result.ok, false);
  assert.equal(reviews.length, 0);
  assert.ok((await reload(harness, mission)).pause);
  assert.equal(developerRunInFlight({ status: "in_progress", corrections: 1, dispatch }), false, "a new round is not in flight yet");
});

test("the description review's output is checked", () => {
  assert.deepEqual(parseDescriptionReview({ outcome: "approved", reason: " ok ", developerInstructions: " change x " }), { outcome: "approved", reason: "ok", developerInstructions: "change x" });
  assert.deepEqual(parseDescriptionReview({ outcome: "rejected", reason: "no", developerInstructions: "ignored" }), { outcome: "rejected", reason: "no", developerInstructions: "" });
  assert.throws(() => parseDescriptionReview({ outcome: "maybe", reason: "?" }));
  assert.throws(() => parseDescriptionReview({ outcome: "approved", reason: "  " }));
});

test("the review prompt shows the description before and after the edit, with the unchanged criteria", () => {
  const prompt = descriptionReviewPrompt({
    mission: { id: "m", number: 7, title: "Export", request: "Export notes", type: "feature", status: "testing" },
    spec: { summary: "Before.", acceptanceCriteria: ["Notes export"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: ["PDF"] },
    description: "After.",
    pullRequest: { number: 12, title: "Export notes", files: ["src/export.ts"] },
    answers: [],
  });
  assert.match(prompt, /## Description before the edit\nBefore\./);
  assert.match(prompt, /## Description after the edit\nAfter\./);
  assert.match(prompt, /1\. Notes export/);
  assert.match(prompt, /- PDF/);
  assert.match(prompt, /Pull request #12/);
});
