import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import type { AgentProvider, CoordinationInput, CoordinationOutput } from "./agents/contracts";
import { conflictInstructions } from "./agents/github-coding-agent";
import { createLanguageModelProvider } from "./agents/language-model";
import { simulateCoordination } from "./agents/simulation";
import { planMerges } from "./domain/merge-planner";
import type { Project } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";
import { makeMission, makeProject, makePullRequest } from "./testing";

const MODELS = [{ id: "anthropic.test", label: "Claude (test)", provider: "anthropic" as const, effort: true }];

async function mission(harness: Harness, project: Project, number: number) {
  const found = await harness.store.getMissionByNumber(project.id, number);
  assert.ok(found, `Mission #${number} exists`);
  return found;
}

async function openDecisions(harness: Harness, project: Project) {
  return harness.store.listDecisions([project.id], { status: "open" });
}

async function settings(harness: Harness, project: Project, changes: { maxParallelDevelopment?: number; maxCorrectionRounds?: number; mergePolicy?: "manual" | "auto" }) {
  const current = (await harness.store.getProject(project.id))!;
  const repository = current.repository ? `${current.repository.owner}/${current.repository.name}` : "";
  return harness.service.updateProject(OWNER, project.slug, { ...current, repository, previewUrl: "", productionUrl: "", techStack: "", ...changes });
}

/** A Coordinator whose answers each test scripts; it records what it was asked. */
/** Stores a deliverable the owner pinned around these missions. */
async function pinDeliverable(harness: Harness, project: Project, name: string, missionNumbers: number[]) {
  const now = new Date().toISOString();
  const others = (await harness.store.listDeliverables(project.id)).filter((entry) => !entry.missionNumbers.some((number) => missionNumbers.includes(number)));
  await harness.store.replaceDeliverables(project.id, [...others, { id: `deliverable-${name}`, projectId: project.id, name, summary: "", missionNumbers, source: "owner", membersPinned: true, createdAt: now, updatedAt: now }]);
}

function scriptedCoordinator(answer: (input: CoordinationInput) => CoordinationOutput | Promise<CoordinationOutput>) {
  const calls: CoordinationInput[] = [];
  const provider: AgentProvider = {
    async coordinate(_context, input) {
      calls.push(input);
      return answer(input);
    },
  };
  return { calls, provider };
}

const NO_RELEASE_CHANGE = undefined;

// ----- the conflict loop -----------------------------------------------------------------

test("a PR that conflicts after another merge goes back to its developer, is revalidated, then merges", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const a = await harness.request(project, "Add keyboard shortcuts to the notes list");
  const b = await harness.request(project, "Show a word count on each note");
  const prA = github.openPullRequest({ title: "Shortcuts", body: `Kairen-Mission: ${(await mission(harness, project, a)).id}`, branch: "feature/shortcuts", files: ["src/shared/theme.ts", "src/a.ts"] });
  const prB = github.openPullRequest({ title: "Word count", body: `Kairen-Mission: ${(await mission(harness, project, b)).id}`, branch: "feature/count", files: ["src/shared/theme.ts", "src/b.ts"] });
  await harness.settle(project);
  assert.equal((await mission(harness, project, a)).status, "ready_to_merge");
  assert.equal((await mission(harness, project, b)).status, "ready_to_merge");

  // A merges first; B shares a file with it, so the plan updates B from main before merging it.
  const [first, second] = (await harness.orchestrator.mergePlan(project)).steps;
  assert.equal(first.prNumber, prA);
  assert.equal(second.kind, "update_then_merge");
  assert.equal((await harness.service.executeMerge(OWNER, project.slug, first.missionId)).result.ok, true);

  // GitHub cannot merge main into B: the update is refused, and B goes back to Claude Code with the cause.
  github.setMergeable(prB, false);
  const update = await harness.service.executeMerge(OWNER, project.slug, second.missionId);
  assert.equal(update.result.ok, false);
  assert.match(update.result.message, new RegExp(`PR #${prB} conflicts with main: sent back to its developer`));
  let current = await mission(harness, project, b);
  assert.equal(current.status, "in_progress");
  assert.equal(current.corrections, 1);
  assert.deepEqual(current.conflict?.causedBy, [prA]);
  assert.deepEqual(current.conflict?.files, ["src/shared/theme.ts"]);
  assert.match(current.feedback[0], /^Merge conflict: PR #\d+ no longer merges into main after #\d+ merged/);

  await harness.settle(project);
  current = await mission(harness, project, b);
  const comment = github.comments.at(-1)!;
  assert.equal(comment.number, prB);
  assert.match(comment.body, new RegExp(`^@claude This pull request for \\*\\*Mission #${b}: .+\\*\\* no longer merges into \`main\` after #${prA} was merged\\.`));
  assert.match(comment.body, /\*\*Files changed on both sides\*\*: `src\/shared\/theme\.ts`/);
  assert.doesNotMatch(comment.body, /Also address/);
  assert.equal(current.waiting?.message, "Waiting for Claude Code to resolve the conflict with main");

  // The first push does not resolve it: QA is not spent on it, it goes straight back.
  github.pushCommits(prB);
  await harness.settle(project);
  current = await mission(harness, project, b);
  assert.equal(current.status, "in_progress");
  assert.equal(current.corrections, 2);
  assert.ok(current.conflict);

  // Resolved: revalidated from QA, back in the queue, merged.
  github.pushCommits(prB, { resolveConflict: true });
  await harness.settle(project);
  current = await mission(harness, project, b);
  assert.equal(current.status, "ready_to_merge");
  assert.equal(current.conflict, undefined);
  assert.deepEqual(
    current.history.slice(-3).map((change) => change.to),
    ["testing", "review", "ready_to_merge"],
  );
  const activity = (await harness.store.listActivity([project.id])).map((entry) => entry.message);
  assert.ok(activity.some((message) => message.startsWith(`PR #${prB} conflicts with main after #${prA} merged — sent back to Claude Code`)));
  assert.ok(activity.some((message) => message === `Conflict resolution pushed to PR #${prB} — revalidating`));
  const [step] = (await harness.orchestrator.mergePlan(project)).steps;
  assert.equal((await harness.service.executeMerge(OWNER, project.slug, step.missionId)).result.ok, true);
  assert.deepEqual(github.merges, [prA, prB]);
});

test("a conflict reported by GitHub while waiting in the queue is handled without a click, and stops at the correction limit", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await settings(harness, project, { maxCorrectionRounds: 0 });
  const number = await harness.request(project, "Show a word count on each note");
  const pr = github.openPullRequest({ title: "Word count", body: `Kairen-Mission: ${(await mission(harness, project, number)).id}`, branch: "feature/count", files: ["src/b.ts"] });
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).status, "ready_to_merge");

  github.setMergeable(pr, false);
  await harness.settle(project);
  const blocked = await mission(harness, project, number);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.blocker?.resumeStatus, "ready_to_merge");
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "correction_limit");
  assert.equal(decision.question, `Mission #${number} still conflicts with main after 0 correction rounds`);
  assert.match(decision.context ?? "", /Merge conflict: PR #\d+ no longer merges into main/);

  await harness.service.answerDecision(OWNER, decision.id, { optionId: "retry" });
  const resumed = await mission(harness, project, number);
  assert.equal(resumed.status, "in_progress");
  assert.equal(resumed.corrections, 1);
  await harness.settle(project);
  assert.match(github.comments.at(-1)!.body, /^@claude This pull request for \*\*Mission #1/);
});

test("conflict instructions list the other feedback of the round", () => {
  const text = conflictInstructions("@codex", {
    mission: { id: "m-3", number: 3, title: "Tags", request: "", type: "feature", corrections: 1 },
    spec: { summary: "", acceptanceCriteria: [], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] },
    branch: "b",
    feedback: ["Merge conflict: …", "Keep the tag colours"],
    pullRequest: makePullRequest(8),
    conflict: { baseBranch: "develop", files: [], causedBy: [5, 6], detectedAt: "2026-09-01T09:00:00.000Z" },
  });
  assert.match(text, /^@codex This pull request for \*\*Mission #3: Tags\*\* no longer merges into `develop` after #5, #6 were merged\./);
  assert.match(text, /\*\*Also address\*\*\n- Keep the tag colours/);
  assert.doesNotMatch(text, /Files changed on both sides/);
  // Where the pull request stands, diffed against the branch it conflicts with.
  assert.match(text, /\*\*Where this pull request stands\*\*/);
  assert.ok(text.includes("`git diff origin/develop...HEAD`"));
  assert.doesNotMatch(text, /What the last run reported/);
});

// ----- the Coordinator -------------------------------------------------------------------

test("the Coordinator orders the merge queue within the rules, once per change of state", async () => {
  const coordinator = scriptedCoordinator((input) => ({
    summary: `Merging ${input.queue.length} PRs, newest first.`,
    mergeOrder: [...input.queue].reverse().map((entry) => ({ missionNumber: entry.missionNumber, rationale: `Mission #${entry.missionNumber} goes here on purpose.` })),
    mergeWarnings: ["#1 and #3 both rename the export helper."],
    release: NO_RELEASE_CHANGE,
  }));
  const harness = createHarness({ models: MODELS, providers: { anthropic: coordinator.provider } });
  const project = await harness.createProject({}, simulationTeam({ coordinator: "claude" }));
  await settings(harness, project, { maxParallelDevelopment: 3 });
  await harness.request(project, "Add keyboard shortcuts to the notes list");
  await harness.request(project, "Show a word count on each note");
  await harness.request(project, "Let users pin a note to the top");

  const plan = await harness.orchestrator.mergePlan((await harness.store.getProject(project.id))!);
  assert.deepEqual(plan.steps.map((step) => step.missionNumber), [3, 2, 1]);
  assert.equal(plan.steps[0].rationale, "Mission #3 goes here on purpose.");
  assert.equal(plan.coordinator?.agentLabel, "Claude");
  assert.equal(plan.coordinator?.summary, "Merging 3 PRs, newest first.");
  assert.deepEqual(plan.coordinator?.warnings, ["#1 and #3 both rename the export helper."]);

  // What it was given: the rules' own order and reasons, and the release being prepared.
  const input = coordinator.calls.at(-1)!;
  assert.deepEqual(input.queue.map((entry) => entry.rulesPosition), [1, 2, 3]);
  assert.equal(input.release?.version, "0.2.0");
  const calls = coordinator.calls.length;
  await harness.settle(project);
  assert.equal(coordinator.calls.length, calls, "no new pass without a change of state");

  // A dependency declared afterwards still wins over the preferred order.
  await harness.service.setDependencies(OWNER, project.slug, 3, [1]);
  const constrained = await harness.orchestrator.mergePlan((await harness.store.getProject(project.id))!);
  assert.deepEqual(constrained.steps.map((step) => step.missionNumber), [2, 1, 3]);

  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => entry.actor === "coordinator" && entry.message === "Merging 3 PRs, newest first."));
  assert.ok(activity.some((entry) => entry.actor === "coordinator" && entry.message === "Merge warning: #1 and #3 both rename the export helper."));
  const runs = (await harness.store.listRuns(project.id)).filter((run) => run.role === "coordinator");
  assert.ok(runs.length >= 1 && runs.every((run) => run.status === "succeeded" && run.model === "anthropic.test"));

  // Back to the rules: the stored order no longer applies.
  await harness.service.updateTeam(OWNER, simulationTeam());
  const rules = await harness.orchestrator.mergePlan((await harness.store.getProject(project.id))!);
  assert.equal(rules.coordinator, undefined);
  assert.equal(rules.steps[0].rationale, undefined);
});

test("the Coordinator's release plan names the version, can cut the release early, and waits for what it chose", async () => {
  let waitFor: number[] = [];
  const coordinator = scriptedCoordinator((input) => ({
    summary: "Ship the shortcuts now.",
    mergeOrder: input.queue.map((entry) => ({ missionNumber: entry.missionNumber, rationale: "" })),
    mergeWarnings: [],
    release: input.release
      ? { bump: "patch", bumpReason: "Small improvements only.", waitFor, cutNow: true, summary: "Patch release.", risks: ["Shortcut clashes with the browser's"], checklist: ["Press ? on the notes list"], rollback: "Redeploy v0.1.0; nothing to migrate." }
      : undefined,
  }));
  const github = new FakeGitHub();
  const harness = createHarness({ github, models: MODELS, providers: { anthropic: coordinator.provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code", coordinator: "claude" }));
  const a = await harness.request(project, "Add keyboard shortcuts to the notes list");
  const b = await harness.request(project, "Show a word count on each note");
  const prA = github.openPullRequest({ title: "Shortcuts", body: `Kairen-Mission: ${(await mission(harness, project, a)).id}`, branch: "feature/shortcuts", files: ["src/a.ts"] });
  await harness.settle(project);
  const missionA = await mission(harness, project, a);
  assert.equal((await harness.service.executeMerge(OWNER, project.slug, missionA.id)).result.ok, true);
  await harness.settle(project);

  // #2 is still in development, yet the plan cuts v0.1.1 as soon as #1 is merged.
  assert.equal((await mission(harness, project, b)).status, "in_progress");
  let [release] = await harness.store.listReleases(project.id);
  assert.equal(release.version, "0.1.1");
  assert.equal(release.status, "ready");
  assert.equal(release.plan?.bump, "patch");
  assert.equal(release.plan?.agentId, "claude");
  const [approval] = await openDecisions(harness, project);
  assert.equal(approval.question, "Release v0.1.1 is ready to publish");
  assert.match(approval.context ?? "", /Version: patch — Small improvements only\./);
  assert.match(approval.context ?? "", /Risks:\n- Shortcut clashes/);
  assert.match(approval.context ?? "", /Rollback: Redeploy v0\.1\.0/);
  const activity = (await harness.store.listActivity([project.id])).map((entry) => entry.message);
  assert.ok(activity.includes("Next release is v0.1.1 (was v0.2.0): patch — Small improvements only."));

  // Released; the next release waits for #2, which the plan asks for.
  await harness.service.answerDecision(OWNER, approval.id, { optionId: "approve" });
  assert.deepEqual(github.releases.map((entry) => entry.tag), ["v0.1.1"]);
  waitFor = [b];
  await pinDeliverable(harness, project, "Notes list", [b, 3]);
  const c = await harness.request(project, "Let users pin a note to the top");
  release = (await harness.store.listReleases(project.id)).find((entry) => entry.status !== "released")!;
  const missionB = await mission(harness, project, b);
  const prC = github.openPullRequest({ title: "Pin", body: `Kairen-Mission: ${(await mission(harness, project, c)).id}`, branch: "feature/pin", files: ["src/c.ts"] });
  await harness.settle(project);
  await harness.service.executeMerge(OWNER, project.slug, (await mission(harness, project, c)).id);
  await harness.settle(project);
  // #3 is merged into the release, and #2 shares its deliverable: the plan now waits for it.
  await harness.orchestrator.coordinate((await harness.store.getProject(project.id))!, { force: true });
  release = (await harness.store.getRelease(release.id))!;
  assert.ok(release.missionIds.includes(missionB.id));
  assert.deepEqual(release.plan?.waitFor, [missionB.id]);
  assert.equal(release.version, "0.1.2");
  assert.equal(release.status, "planned", "waits for #2");

  const prB = github.openPullRequest({ title: "Count", body: `Kairen-Mission: ${missionB.id}`, branch: "feature/count", files: ["src/b.ts"] });
  await harness.settle(project);
  await harness.service.executeMerge(OWNER, project.slug, missionB.id);
  await harness.settle(project);
  assert.equal((await harness.store.getRelease(release.id))?.status, "ready");
  assert.deepEqual(github.merges, [prA, prC, prB]);
  const calls = coordinator.calls.length;
  await harness.settle(project);
  assert.equal(coordinator.calls.length, calls, "applying its own plan does not trigger another pass");
});

test("a release never waits for a mission that has not started, and an earlier plan's wait for one is undone", async () => {
  let waitFor: number[] = [];
  const coordinator = scriptedCoordinator((input) => ({
    summary: "Plan.",
    mergeOrder: input.queue.map((entry) => ({ missionNumber: entry.missionNumber, rationale: "" })),
    mergeWarnings: [],
    release: input.release ? { bump: "minor", bumpReason: "A feature.", waitFor, cutNow: true, summary: "Minor release.", risks: [], checklist: [], rollback: "" } : undefined,
  }));
  const github = new FakeGitHub();
  const harness = createHarness({ github, models: MODELS, providers: { anthropic: coordinator.provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code", coordinator: "claude" }));
  await settings(harness, project, { maxParallelDevelopment: 1 });
  const a = await harness.request(project, "Restyle the chat thread");
  const b = await harness.request(project, "Add a Diagnose button to blocked missions");
  assert.equal((await mission(harness, project, a)).status, "in_progress");
  const missionB = await mission(harness, project, b);
  assert.equal(missionB.status, "ready", "#1 holds the only development slot");
  const openRelease = async () => (await harness.store.listReleases(project.id)).find((entry) => entry.status !== "released")!;

  // Asked to wait for #2, which has not started: the release does not take it.
  waitFor = [b];
  assert.equal(await harness.orchestrator.coordinate((await harness.store.getProject(project.id))!, { force: true }), true);
  let release = await openRelease();
  assert.ok(!release.missionIds.includes(missionB.id));
  assert.deepEqual(release.plan?.waitFor, []);
  assert.equal(release.version, "0.2.0");

  // An earlier plan waited for it (as one could before this rule): the next pass takes it out of the release.
  await harness.orchestrator.planIntoRelease((await harness.store.getProject(project.id))!, release.id, missionB.id, true);
  const planned = (await harness.store.getRelease(release.id))!;
  await harness.store.updateRelease({ ...planned, plan: { ...planned.plan!, waitFor: [missionB.id] } });
  assert.equal((await mission(harness, project, b)).releaseId, release.id);
  await harness.orchestrator.coordinate((await harness.store.getProject(project.id))!, { force: true });
  release = await openRelease();
  assert.ok(!release.missionIds.includes(missionB.id));
  assert.equal((await mission(harness, project, b)).releaseId, undefined);
  const activity = (await harness.store.listActivity([project.id])).map((entry) => entry.message);
  assert.ok(activity.includes("Mission #2 left v0.2.0: the release no longer waits for work that has not started"));

  // Once #2 is in development, the same plan waits for it.
  await pinDeliverable(harness, project, "Chat", [a, b]);
  await settings(harness, project, { maxParallelDevelopment: 2 });
  await harness.settle(project);
  assert.equal((await mission(harness, project, b)).status, "in_progress");
  await harness.orchestrator.planIntoRelease((await harness.store.getProject(project.id))!, release.id, (await mission(harness, project, a)).id, true);
  await harness.orchestrator.coordinate((await harness.store.getProject(project.id))!, { force: true });
  release = await openRelease();
  assert.ok(release.missionIds.includes(missionB.id));
  assert.deepEqual(release.plan?.waitFor, [missionB.id]);
});

test("the Coordinator's waitFor only plans into the release the started missions that share a deliverable with an included one", async () => {
  let waitFor: number[] = [];
  const coordinator = scriptedCoordinator((input) => ({
    summary: "Plan.",
    mergeOrder: input.queue.map((entry) => ({ missionNumber: entry.missionNumber, rationale: "" })),
    mergeWarnings: [],
    release: input.release ? { bump: "minor", bumpReason: "A feature.", waitFor, cutNow: true, summary: "Minor release.", risks: [], checklist: [], rollback: "" } : undefined,
  }));
  const harness = createHarness({ github: new FakeGitHub(), models: MODELS, providers: { anthropic: coordinator.provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code", coordinator: "claude" }));
  const a = await harness.request(project, "Restyle the chat thread");
  const b = await harness.request(project, "Add a Diagnose button to blocked missions");
  const c = await harness.request(project, "Let users pin a note to the top");
  const [missionA, missionB, missionC] = await Promise.all([a, b, c].map((number) => mission(harness, project, number)));
  assert.deepEqual([missionA, missionB].map((entry) => entry.status), ["in_progress", "in_progress"]);
  // #3 waits for a slot; it starts before the plan below, once one is free.
  await settings(harness, project, { maxParallelDevelopment: 3 });
  await harness.settle(project);
  assert.equal((await mission(harness, project, c)).status, "in_progress");
  await pinDeliverable(harness, project, "Chat", [a, b]);
  const release = (await harness.store.listReleases(project.id)).find((entry) => entry.status !== "released")!;
  await harness.orchestrator.planIntoRelease((await harness.store.getProject(project.id))!, release.id, missionA.id, true);

  waitFor = [b, c];
  assert.equal(await harness.orchestrator.coordinate((await harness.store.getProject(project.id))!, { force: true }), true);
  const planned = (await harness.store.getRelease(release.id))!;
  assert.deepEqual([...planned.missionIds].sort(), [missionA.id, missionB.id].sort());
  assert.deepEqual(planned.plan?.waitFor, [missionB.id]);
  assert.ok(!planned.missionIds.includes(missionC.id));
});

test("a failing Coordinator never blocks the work: the rules apply and a re-plan retries", async () => {
  let fail = true;
  const coordinator = scriptedCoordinator((input) => {
    if (fail) throw new Error("model overloaded");
    return { summary: "Recovered.", mergeOrder: input.queue.map((entry) => ({ missionNumber: entry.missionNumber, rationale: "" })), mergeWarnings: [], release: undefined };
  });
  const harness = createHarness({ models: MODELS, providers: { anthropic: coordinator.provider } });
  const project = await harness.createProject({}, simulationTeam({ coordinator: "claude" }));
  const number = await harness.request(project, "Add keyboard shortcuts to the notes list");
  assert.equal((await mission(harness, project, number)).status, "ready_to_merge");
  let stored = (await harness.store.getProject(project.id))!;
  assert.equal(stored.coordination?.error, "model overloaded");
  assert.equal(stored.coordination?.running, undefined);
  const warnings = (await harness.store.listActivity([project.id])).filter((entry) => entry.actor === "coordinator" && entry.tone === "warning");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /could not plan \(model overloaded\) — Kairen's rules apply meanwhile/);
  const calls = coordinator.calls.length;
  await harness.settle(project);
  assert.equal(coordinator.calls.length, calls, "not retried until something changes");

  fail = false;
  const replanned = await harness.service.coordinate(OWNER, project.slug);
  assert.deepEqual(replanned.result, { ok: true, message: "Recovered." });
  stored = (await harness.store.getProject(project.id))!;
  assert.equal(stored.coordination?.error, undefined);
});

test("a pass in progress holds a lease: concurrent invocations do not pay for a second one", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const coordinator = scriptedCoordinator(async (input) => {
    await gate;
    return { summary: "Done.", mergeOrder: input.queue.map((entry) => ({ missionNumber: entry.missionNumber, rationale: "" })), mergeWarnings: [], release: undefined };
  });
  const harness = createHarness({ models: MODELS, providers: { anthropic: coordinator.provider } });
  const project = await harness.createProject({}, simulationTeam({ coordinator: "claude" }));
  await harness.service.submitRequest(OWNER, project.slug, "Add keyboard shortcuts to the notes list");
  const first = harness.orchestrator.coordinate((await harness.store.getProject(project.id))!);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(await harness.orchestrator.coordinate((await harness.store.getProject(project.id))!, { force: true }), false);
  const view = await harness.service.workspace(OWNER, project.slug);
  assert.ok(view.work.some((entry) => entry.role === "coordinator" && entry.agentLabel === "Claude"));
  release();
  assert.equal(await first, true);
  assert.equal(coordinator.calls.length, 1);
});

test("the planner applies a preferred order but never over a dependency, and ignores unknown ids", () => {
  const missions = [1, 2, 3].map((number) =>
    makeMission(number, { status: "ready_to_merge", pullRequest: makePullRequest(10 + number, { files: [`src/${number}.ts`] }), dependsOn: number === 1 ? ["mission-2"] : [] }),
  );
  const plan = planMerges(missions, "main", { order: ["mission-1", "ghost", "mission-3", "mission-2"], rationale: { "mission-3": "Smallest." } });
  assert.deepEqual(plan.steps.map((step) => step.missionNumber), [3, 2, 1]);
  assert.equal(plan.steps[0].rationale, "Smallest.");
  assert.deepEqual(planMerges(missions, "main").steps.map((step) => step.missionNumber), [2, 1, 3]);
});

test("the simulated Coordinator puts fixes first, waits only for started work and versions the release from what it ships", () => {
  const output = simulateCoordination({
    baseBranch: "main",
    currentVersion: "1.2.0",
    queue: [
      { missionNumber: 1, title: "Feature", type: "feature", priority: "normal", summary: "", prNumber: 11, files: ["a"], dependsOn: [], rulesPosition: 1, rulesReasons: [], diff: "" },
      { missionNumber: 2, title: "Fix", type: "bug", priority: "high", summary: "", prNumber: 12, files: ["b", "c"], dependsOn: [], rulesPosition: 2, rulesReasons: [], diff: "" },
    ],
    held: [],
    inFlight: [
      { missionNumber: 3, title: "Hotfix", type: "bug", priority: "urgent", status: "in_progress", started: true, areas: [], inRelease: false },
      { missionNumber: 5, title: "Another hotfix", type: "bug", priority: "urgent", status: "ready", started: false, areas: [], inRelease: false },
    ],
    release: { version: "1.3.0", status: "planned", included: [{ missionNumber: 4, title: "Copy", type: "improvement", status: "merged", summary: "" }] },
  });
  assert.deepEqual(output.mergeOrder.map((entry) => entry.missionNumber), [2, 1]);
  assert.equal(output.release?.bump, "patch");
  assert.deepEqual(output.release?.waitFor, [3]);
});

// ----- the language-model Coordinator ----------------------------------------------------

class ScriptedAdapter implements ModelAdapter {
  readonly provider = "anthropic" as const;
  readonly requests: ModelRequest<unknown>[] = [];
  constructor(private readonly output: unknown) {}
  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.requests.push(request as ModelRequest<unknown>);
    const parsed = request.response?.validate ? request.response.validate(this.output) : (this.output as T);
    return { output: parsed, rawText: JSON.stringify(this.output), provider: this.provider, requestedModel: request.model, model: request.model, latencyMs: 1, usage: {} };
  }
}

test("the language-model Coordinator sees the queue, the diffs and the release, and its answer is checked", async () => {
  const adapter = new ScriptedAdapter({
    summary: "Schema first.",
    mergeOrder: [
      { missionNumber: 7, rationale: "Migration first." },
      { missionNumber: 99, rationale: "Not queued." },
      { missionNumber: 7, rationale: "Duplicate." },
      { missionNumber: 5, rationale: "Builds on #7." },
    ],
    mergeWarnings: ["#5 reads a column #7 renames"],
    release: { bump: "major", bumpReason: "Breaking API.", waitFor: [8, 42, 9, 8], cutNow: false, summary: "Wait for #8.", risks: ["Migration"], checklist: ["Check the API"], rollback: "Restore the backup." },
  });
  const registry = new ModelRegistry([{ id: "anthropic.test", label: "Claude", provider: "anthropic", model: "claude", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }]);
  const provider = createLanguageModelProvider(new ModelGateway(registry, [adapter]));
  const input: CoordinationInput = {
    baseBranch: "main",
    currentVersion: "1.4.0",
    queue: [
      { missionNumber: 5, title: "Use the new column", type: "feature", priority: "normal", summary: "Read it.", prNumber: 50, files: ["src/read.ts"], dependsOn: [], rulesPosition: 1, rulesReasons: ["Independent."], diff: "--- src/read.ts\n+new" },
      { missionNumber: 7, title: "Rename the column", type: "chore", priority: "high", summary: "Migrate.", prNumber: 70, files: ["db/migrate.sql"], dependsOn: [], rulesPosition: 2, rulesReasons: ["Independent."], diff: "" },
    ],
    held: [{ missionNumber: 6, prNumber: 60, message: "CI is failing on PR #60" }],
    inFlight: [
      { missionNumber: 8, title: "API v2", type: "feature", priority: "high", status: "review", started: true, areas: ["src/api/"], inRelease: false },
      { missionNumber: 9, title: "API v3", type: "feature", priority: "high", status: "ready", started: false, areas: [], inRelease: false },
    ],
    release: { version: "1.5.0", status: "planned", included: [{ missionNumber: 4, title: "Copy", type: "improvement", status: "merged", summary: "Better copy." }] },
  };
  const output = await provider.coordinate!({ project: makeProject(), assignment: { role: "coordinator", agentId: "claude" }, model: "anthropic.test" }, input);
  assert.deepEqual(output.mergeOrder, [
    { missionNumber: 7, rationale: "Migration first." },
    { missionNumber: 5, rationale: "Builds on #7." },
  ]);
  assert.deepEqual(output.release?.waitFor, [8]);
  assert.equal(output.release?.bump, "major");
  assert.equal(output.release?.cutNow, false);
  const [request] = adapter.requests;
  assert.equal(request.response?.name, "coordination");
  assert.match(request.user, /### Mission #5 — PR #50: Use the new column \[feature, normal\]/);
  assert.match(request.user, /Rules alone would place it #1: Independent\./);
  assert.match(request.user, /Diff:\n--- src\/read\.ts/);
  assert.match(request.user, /## Held back by the rules\n- Mission #6 \(PR #60\): CI is failing/);
  assert.match(request.user, /## In flight \(not yet validated\)\n- Mission #8 \[review, feature, high\] API v2 — areas: src\/api\/\n- Mission #9 \[ready, feature, high\] API v3 — not started\n/);
  assert.match(request.user, /## Release being prepared: v1\.5\.0 \(planned\)\n- Mission #4 \[merged, improvement\] Copy: Better copy\./);
  assert.match(request.system, /you optimise, you do not override/);
  assert.match(request.system, /Never wait for a mission marked "not started"/);
  assert.ok((request.maxOutputTokens ?? 0) >= 8000);

  // Without a release in preparation, the release object is ignored.
  const noRelease = await provider.coordinate!({ project: makeProject(), assignment: { role: "coordinator", agentId: "claude" }, model: "anthropic.test" }, { ...input, release: undefined });
  assert.equal(noRelease.release, undefined);
});
