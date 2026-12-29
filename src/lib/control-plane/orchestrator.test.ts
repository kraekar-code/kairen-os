import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { defaultTeam } from "./agents/catalog";
import { createSimulationProvider } from "./agents/simulation";
import { FakeGitHub } from "./github/fake";
import { withoutAgentMentions, type GitHubFailedCheck, type GitHubPullRequestFile } from "./github/port";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";
import { attentionItems } from "./attention";
import type { AgentProvider, ValidationInput } from "./agents/contracts";
import { isInDevelopment } from "./domain/mission-machine";
import { featureFlagRemark } from "./feature-flag-check";
import { fitReleaseNotes, isMajorRelease, pendingBreakingFlags, releaseFlagPlan } from "./domain/release";
import type { Decision, Mission, Project, Release } from "./domain/types";
import { makeMission, makeProject } from "./testing";
import type { ProjectSettingsInput } from "./service";
import {
  boundedDeveloperAnswer,
  briefDependencies,
  baseRepairTitle,
  ciFeedback,
  citesAcceptanceCriterion,
  CORRECTION_HISTORY_CAP,
  DEVELOPER_ANSWER_MAX_CHARS,
  DEVELOPER_ANSWER_TRUNCATED,
  issueBody,
  reappearedDisputedFindings,
  restoredAgreedCriteria,
  REVIEW_DRIFT_ROUNDS,
  revertDelayMs,
} from "./orchestrator";
import { featureFlagEnabled } from "./runtime";
import { withoutBaseRedFindings, withoutStaleCiFindings } from "./base-red";

async function mission(harness: Harness, project: Project, number: number) {
  const found = await harness.store.getMissionByNumber(project.id, number);
  assert.ok(found, `Mission #${number} exists`);
  return found;
}

async function openDecisions(harness: Harness, project: Project) {
  return harness.store.listDecisions([project.id], { status: "open" });
}

test("the MVP loop in simulation: request → refinement → development → PR → QA → review → merge → release → approval", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const number = await harness.request(project, "Users cannot upload several screenshots. Fix this and make sure image processing stays efficient.");

  let current = await mission(harness, project, number);
  assert.equal(current.status, "ready_to_merge");
  assert.equal(current.type, "bug");
  assert.equal(current.priority, "high");
  assert.ok(current.spec && current.spec.acceptanceCriteria.length >= 2);
  assert.equal(current.pullRequest?.simulated, true);
  assert.equal(current.qa?.verdict, "pass");
  assert.equal(current.review?.verdict, "approve");
  assert.equal(current.pullRequest?.validatedSha, current.pullRequest?.headSha);
  assert.deepEqual(
    current.history.map((change) => change.to),
    ["inbox", "refining", "ready", "in_progress", "testing", "review", "ready_to_merge"],
  );
  assert.match(current.waiting?.message ?? "", /Position 1 in the merge queue — merges on your approval/);

  // Merge queue: one click merges the head of the plan.
  const plan = await harness.orchestrator.mergePlan(project);
  assert.deepEqual(plan.steps.map((step) => [step.missionNumber, step.kind]), [[number, "merge"]]);
  const merged = await harness.service.executeMerge(OWNER, project.slug, current.id);
  assert.deepEqual(merged.result, { ok: true, message: `PR #${current.pullRequest!.number} merged` });
  await harness.settle(project);

  current = await mission(harness, project, number);
  assert.equal(current.status, "ready_for_release");
  const [release] = await harness.store.listReleases(project.id);
  assert.equal(release.version, "0.2.0");
  assert.equal(release.status, "ready");
  assert.deepEqual(release.missionIds, [current.id]);
  assert.match(release.notes ?? "", /## Fixes/);

  // The only interruption: production approval.
  const decisions = await openDecisions(harness, project);
  assert.deepEqual(decisions.map((decision) => decision.kind), ["release_approval"]);
  assert.equal(decisions[0].question, "Release v0.2.0 is ready to publish");
  await harness.service.answerDecision(OWNER, decisions[0].id, { optionId: "approve" });

  current = await mission(harness, project, number);
  assert.equal(current.status, "released");
  assert.equal((await harness.store.getRelease(release.id))?.status, "released");
  assert.equal((await harness.store.getProject(project.id))?.currentVersion, "0.2.0");
  assert.deepEqual(await openDecisions(harness, project), []);

  // Every role left a trace in the activity feed.
  const actors = new Set((await harness.store.listActivity([project.id])).map((entry) => entry.actor));
  for (const actor of ["human", "product_owner", "kairen", "developer", "qa", "code_review", "merge", "release_manager"]) assert.ok(actors.has(actor as never), actor);

  // The next release is prepared on demand from the new version.
  assert.equal((await harness.orchestrator.ensureNextRelease((await harness.store.getProject(project.id))!)).version, "0.3.0");
});

test("a release request is routed to the Release Manager instead of becoming a mission", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const { result } = await harness.service.submitRequest(OWNER, project.slug, "I want to prepare the next production release.");
  assert.equal(result.kind, "release");
  assert.match(result.kind === "release" ? result.message : "", /Nothing is included in v0\.2\.0 yet/);
  assert.deepEqual(await harness.store.listMissions(project.id), []);
});

test("an ambiguous request stops once for a question, then continues with the answer", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const number = await harness.request(project, "Fix it");
  let current = await mission(harness, project, number);
  assert.equal(current.status, "blocked");
  assert.equal(current.blocker?.resumeStatus, "refining");
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "clarification");
  assert.equal(decision.allowFreeText, true);

  await assert.rejects(harness.service.answerDecision(OWNER, decision.id, {}), /Write an answer/);
  await harness.service.answerDecision(OWNER, decision.id, { text: "The export button on the notes page does nothing on Safari." });
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(current.status, "ready_to_merge");
  assert.match(current.spec?.summary ?? "", /export button/);
  assert.equal(current.title, "The export button on the notes page does nothing on Safari");
});

test("duplicate work is caught before development: cancel it, or confirm it is different", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await harness.request(project, "Allow uploading several screenshots at once");
  const duplicate = await harness.request(project, "Allow uploading several screenshots at once, please");
  assert.equal((await mission(harness, project, duplicate)).status, "blocked");
  let [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "duplicate");
  assert.equal(decision.question, `Is Mission #${duplicate} a duplicate of Mission #1?`);
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "cancel" });
  assert.equal((await mission(harness, project, duplicate)).status, "cancelled");

  const different = await harness.request(project, "Allow uploading several screenshots at once from the clipboard");
  [decision] = await openDecisions(harness, project);
  assert.equal(decision?.kind, "duplicate");
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "continue" });
  await harness.settle(project);
  // Refined again, not flagged again; it waits for #1 because both change the same area.
  const current = await mission(harness, project, different);
  assert.notEqual(current.status, "blocked");
  assert.deepEqual(await openDecisions(harness, project), []);
});

test("a request that bundles deliverables is split into missions once the human confirms", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const request = [
    "Build the workshop foundation.",
    "Part: Add a design system with colour tokens and buttons",
    "Part: Add an app shell with the main navigation (after part 1)",
    "Part: Add an exercise library page listing every exercise (after part 2)",
  ].join("\n");
  const bundle = await harness.request(project, request);
  assert.equal((await mission(harness, project, bundle)).status, "blocked");
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "split");
  assert.equal(decision.question, `Split Mission #${bundle} into 3 missions?`);
  assert.deepEqual(decision.options.map((option) => option.id), ["split", "keep"]);
  assert.match(decision.context ?? "", /1\. Add a design system with colour tokens and buttons\n/);
  assert.match(decision.context ?? "", /2\. Add an app shell with the main navigation \(after 1\)/);

  // A mission already waiting on the original waits on every part once it is split.
  const settings = await harness.request(project, `Add a settings page for the workshop, after #${bundle}`);
  assert.deepEqual((await mission(harness, project, settings)).dependsOn, [(await mission(harness, project, bundle)).id]);

  const answer = await harness.service.answerDecision(OWNER, decision.id, { optionId: "split" });
  await harness.settle(project);
  const original = await mission(harness, project, bundle);
  assert.equal(original.status, "cancelled");
  const parts = await Promise.all([settings + 1, settings + 2, settings + 3].map((number) => mission(harness, project, number)));
  assert.match(answer.result.message, new RegExp(`split into Mission #${parts[0].number}, Mission #${parts[1].number}, Mission #${parts[2].number}`));
  assert.deepEqual(parts.map((part) => part.splitFrom?.number), [bundle, bundle, bundle]);
  assert.deepEqual(parts.map((part) => part.title), ["Add a design system with colour tokens and buttons", "Add an app shell with the main navigation", "Add an exercise library page listing every exercise"]);
  // Specified by the split itself, each part on its own, and waiting for the one before.
  assert.match(parts[1].request, new RegExp(`^Part 2 of 3 of Mission #${bundle} `));
  assert.equal(parts[1].spec?.summary, "Add an app shell with the main navigation");
  assert.deepEqual(parts[1].dependsOn, [parts[0].id]);
  assert.deepEqual(parts[2].dependsOn, [parts[1].id]);
  assert.equal(parts[0].status, "ready_to_merge");
  assert.equal(parts[1].waiting?.reason, "dependency");
  assert.deepEqual([...(await mission(harness, project, settings)).dependsOn].sort(), parts.map((part) => part.id).sort());
  assert.deepEqual(await openDecisions(harness, project), []);

  // The mission page tells the parts of a split apart from the missions a part only waits for.
  const partView = await harness.service.missionView(OWNER, project.slug, parts[1].number);
  assert.deepEqual(partView.splitParts.map((part) => part.number), parts.map((part) => part.number));
  assert.deepEqual((await harness.service.missionView(OWNER, project.slug, bundle)).splitParts.map((part) => part.number), parts.map((part) => part.number));
  const settingsView = await harness.service.missionView(OWNER, project.slug, settings);
  assert.deepEqual(settingsView.splitParts, []);
  // The split is stored at creation: each part names its parent, the parent lists its parts.
  assert.equal(partView.split.parentMissionId, original.id);
  assert.deepEqual((await harness.service.missionView(OWNER, project.slug, bundle)).split.childMissionIds, parts.map((part) => part.id));
  assert.deepEqual(settingsView.split, { childMissionIds: [], children: [] });
  assert.deepEqual(settingsView.dependencies.map((part) => part.number).sort(), parts.map((part) => part.number).sort());
  assert.ok(settingsView.overlaps.every(({ mission: other }) => !settingsView.dependencies.includes(other)), "a mission it waits for is not listed as a conflict");
});

test("a split the human declines keeps one mission, specified as a whole, without asking again", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const bundle = await harness.request(project, "Improve the notes page.\nPart: Add a search box to the notes page\nPart: Add tags to notes");
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "split");
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "keep" });
  await harness.settle(project);
  const current = await mission(harness, project, bundle);
  assert.notEqual(current.status, "blocked");
  assert.notEqual(current.status, "cancelled");
  assert.equal(current.splitProposal, undefined);
  assert.match(current.spec?.summary ?? "", /Improve the notes page/);
  assert.deepEqual(await openDecisions(harness, project), []);
  assert.equal((await harness.store.listMissions(project.id)).length, 1);
});

test("conflicts are prevented before development and dependencies wait for their merge", async () => {
  const github = new FakeGitHub();
  github.paths = ["src/", "src/upload/", "src/upload/queue.ts", "src/settings/", "src/settings/page.tsx"];
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam());
  const upload = await harness.request(project, "Make upload faster for large screenshots");
  const retries = await harness.request(project, "Retry failed upload when the network drops");
  const settings = await harness.request(project, `Add a settings toggle for compression, after #${upload}`);

  const first = await mission(harness, project, upload);
  const second = await mission(harness, project, retries);
  const third = await mission(harness, project, settings);
  assert.deepEqual(first.spec?.impactedAreas.slice(0, 1), ["src/upload/"]);
  assert.equal(first.status, "ready_to_merge");
  assert.equal(second.status, "ready");
  assert.equal(second.waiting?.reason, "conflict");
  assert.match(second.waiting?.message ?? "", new RegExp(`#${upload} is already changing src/upload/`));
  assert.equal(third.status, "ready");
  assert.deepEqual(third.dependsOn, [first.id]);
  assert.equal(third.waiting?.reason, "dependency");

  await harness.service.executeMerge(OWNER, project.slug, first.id);
  await harness.settle(project);
  assert.equal((await mission(harness, project, retries)).status, "ready_to_merge");
  assert.equal((await mission(harness, project, settings)).status, "ready_to_merge");
  // The release is not proposed while work is still in flight.
  assert.deepEqual((await openDecisions(harness, project)).map((decision) => decision.kind), []);
});

test("with a GitHub coding agent: issue, dispatch, PR discovery, CI failure correction, validation comment, merge, GitHub release", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");

  let current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.equal(current.issue?.number, 1);
  assert.match(github.issues.get(1)?.body ?? "", /## Acceptance criteria\n- \[ \]/);
  assert.match(github.issues.get(1)?.body ?? "", new RegExp(`Kairen-Mission: ${current.id}`));
  assert.equal(github.comments.length, 1);
  assert.match(github.comments[0].body, /^@claude Please implement \*\*Kairen Mission #1/);
  // The action picks its own branch, so the instructions do not ask for Kairen's.
  assert.doesNotMatch(github.comments[0].body, new RegExp(`\`${current.branch}\``));
  assert.equal(current.waiting?.message, "Waiting for Claude Code to open a pull request");
  const dispatched = (await harness.store.listRuns(project.id, { missionId: current.id })).find((run) => run.role === "developer")!;
  assert.equal(dispatched.status, "dispatched");

  // Claude Code opens a PR that closes the issue, with red CI.
  const pr = github.openPullRequest({ title: "Export notes as Markdown", body: "Closes #1", branch: "claude/issue-1-20260901", files: ["src/export/markdown.ts"], checks: "failing" });
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(current.pullRequest?.number, pr);
  assert.equal(current.pullRequest?.branch, "claude/issue-1-20260901");
  assert.equal(current.status, "in_progress");
  assert.equal(current.corrections, 1);
  assert.match(github.comments.at(-1)!.body, /^@claude Kairen's validation requested corrections/);
  assert.equal(github.comments.at(-1)!.number, pr);
  assert.equal((await harness.store.listRuns(project.id, { missionId: current.id })).find((run) => run.id === dispatched.id)?.status, "succeeded");

  // Corrections pushed, CI green → QA, review, validation comment on the PR.
  github.pushCommits(pr);
  github.setChecks(pr, "passing");
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(current.status, "ready_to_merge");
  assert.match(github.comments.at(-1)!.body, /^\*\*Kairen validation — Mission #1\*\*/);

  const result = await harness.service.executeMerge(OWNER, project.slug, current.id);
  assert.equal(result.result.ok, true);
  assert.deepEqual(github.merges, [pr]);
  await harness.settle(project);
  const [decision] = await openDecisions(harness, project);
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "approve" });
  assert.deepEqual(github.releases.map((release) => [release.tag, release.target]), [["v0.2.0", "main"]]);
  assert.equal((await mission(harness, project, number)).status, "released");
});

test("only blocking findings go back to the developer; notes reach the PR, and the next round checks what was asked", async () => {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const qaInputs: ValidationInput[] = [];
  const reviewInputs: ValidationInput[] = [];
  const provider: AgentProvider = {
    ...simulation,
    async validate(_context, input) {
      qaInputs.push(input);
      return qaInputs.length === 1
        ? { verdict: "fail", summary: "Export skips archived notes.", findings: ["Archived notes are not exported"], notes: ["Rename exportAll to exportNotes"] }
        : { verdict: "pass", summary: "Archived notes are exported now.", findings: [], notes: [] };
    },
    async review(_context, input) {
      reviewInputs.push(input);
      return { verdict: "approve", summary: "Clean.", findings: [], notes: ["Consider a test for an empty vault"] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  const pr = github.openPullRequest({ title: "Export", body: "Closes #1", branch: "claude/issue-1", files: ["src/export.ts"] });
  await harness.settle(project);

  let current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.equal(current.corrections, 1);
  assert.deepEqual(current.qa?.notes, ["Rename exportAll to exportNotes"]);
  const handBack = github.comments.at(-1)!.body;
  assert.match(handBack, /^@claude Kairen's validation requested corrections/);
  assert.match(handBack, /Archived notes are not exported/);
  assert.doesNotMatch(handBack, /exportAll/);
  assert.equal(qaInputs[0].correction, undefined);

  github.pushCommits(pr);
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(current.status, "ready_to_merge");
  assert.deepEqual(qaInputs[1].correction, { round: 1, asked: ["Archived notes are not exported"] });
  assert.deepEqual(reviewInputs[0].correction, { round: 1, asked: ["Archived notes are not exported"] });
  const validation = github.comments.at(-1)!.body;
  assert.match(validation, /^\*\*Kairen validation — Mission #1\*\*/);
  assert.match(validation, /Notes for a person to weigh \(the developer was not sent back for them\):\n- Consider a test for an empty vault/);
});

test("an agreed criterion the Product Owner leaves out is added back to the specification as written, and the activity says so", async () => {
  const simulation = createSimulationProvider({ delayMs: 0 });
  const provider: AgentProvider = {
    ...simulation,
    async refine(context, input) {
      const output = await simulation.refine!(context, input);
      return { ...output, spec: { ...output.spec, acceptanceCriteria: ["The board shows 8 slots"] }, agreedCriteria: [1] };
    },
  };
  const harness = createHarness({ providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam());
  const number = await harness.request(project, "Rework the board.\n\nAcceptance criteria agreed in Exploration #3:\n- The board shows 8 slots\n- An empty slot shows a dashed outline");
  await harness.settle(project);

  const current = await mission(harness, project, number);
  assert.deepEqual(current.spec?.acceptanceCriteria, ["The board shows 8 slots", "An empty slot shows a dashed outline"]);
  const messages = (await harness.store.listActivity([project.id], { missionId: current.id })).map((entry) => entry.message);
  assert.ok(messages.includes(`Mission #${number}: 1 acceptance criterion agreed in the exploration was missing from the specification and was added back as written: “An empty slot shows a dashed outline”`));
});

test("a refinement that does not say which criterion carries each agreed one is left as it is", () => {
  const spec = { summary: "", acceptanceCriteria: ["A"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] };
  const request = "Acceptance criteria agreed in Exploration #1:\n- A\n- B";
  assert.deepEqual(restoredAgreedCriteria(request, { spec }), []);
  assert.deepEqual(restoredAgreedCriteria(request, { spec, agreedCriteria: [1] }), ["B"]);
  assert.deepEqual(restoredAgreedCriteria("No agreed list.", { spec, agreedCriteria: [] }), []);
});

test("a breaking mission whose PR lacks its flag entry is sent back by Code Review with a remark naming the flag, even when the review approves", async () => {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const provider: AgentProvider = {
    ...simulation,
    async refine(context, input) {
      const output = await simulation.refine!(context, input);
      return { ...output, spec: { ...output.spec, breaking: true, flagName: "new-export" } } as typeof output;
    },
    async review() {
      return { verdict: "approve", summary: "Clean.", findings: [], notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  const pr = github.openPullRequest({ title: "Export", body: "Closes #1", branch: "claude/issue-1", files: ["src/export.ts"] });
  await harness.settle(project);

  const current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.equal(current.review?.verdict, "changes_requested");
  assert.match(current.review?.findings.join("\n") ?? "", /`new-export` is not registered: add `feature-flags\/new-export\.json`/);
  assert.match(github.comments.at(-1)!.body, /new-export/);

  // The flag registered disabled: the same review approves.
  github.pulls.get(pr)!.files.push({ filename: "feature-flags.json", status: "added", additions: 1, deletions: 0, patch: '@@ -0,0 +1,1 @@\n+{ "new-export": { "enabled": false } }' });
  github.pushCommits(pr);
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).status, "ready_to_merge");
});

test("a mission of a deliverable with a release flag gets the flag in its brief, and Code Review sends its PR back until the flag is registered disabled", async () => {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const provider: AgentProvider = {
    ...simulation,
    async review() {
      return { verdict: "approve", summary: "Clean.", findings: [], notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  // Mission #1 belongs to a deliverable flagged "new-export"; its spec is not breaking.
  const listDeliverables = harness.store.listDeliverables.bind(harness.store);
  harness.store.listDeliverables = async (projectId) => [
    ...(await listDeliverables(projectId)).filter((deliverable) => deliverable.id !== "flagged"),
    { id: "flagged", projectId, name: "Export", summary: "", missionNumbers: [1], source: "owner", releaseFlag: "new-export", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
  ];
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  assert.equal((await mission(harness, project, number)).spec?.breaking, undefined);
  const brief = github.comments[0].body;
  assert.match(brief, /^@claude Please implement/);
  assert.match(brief, /\*\*Breaking change — feature flag `new-export`\*\*/);
  assert.match(brief, /`feature-flags\/new-export\.json`/);
  assert.match(brief, /FEATURE_FLAG_NEW_EXPORT/);

  const pr = github.openPullRequest({ title: "Export", body: "Closes #1", branch: "claude/issue-1", files: ["src/export.ts"] });
  await harness.settle(project);
  const current = await mission(harness, project, number);
  assert.equal(current.review?.verdict, "changes_requested");
  assert.ok(current.review?.findings.includes(featureFlagRemark({ flagName: "new-export", kind: "missing" })));

  github.pulls.get(pr)!.files.push({ filename: "feature-flags.json", status: "added", additions: 1, deletions: 0, patch: '@@ -0,0 +1,1 @@\n+{ "new-export": { "enabled": false } }' });
  github.pushCommits(pr);
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).status, "ready_to_merge");
});

test("a mission outside any flagged deliverable gets no flag instructions and no flag remark", async () => {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const provider: AgentProvider = {
    ...simulation,
    async review() {
      return { verdict: "approve", summary: "Clean.", findings: [], notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const listDeliverables = harness.store.listDeliverables.bind(harness.store);
  harness.store.listDeliverables = async (projectId) => [
    ...(await listDeliverables(projectId)).filter((deliverable) => deliverable.id !== "flagged"),
    { id: "flagged", projectId, name: "Other", summary: "", missionNumbers: [99], source: "owner", releaseFlag: "new-export", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
  ];
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  assert.doesNotMatch(github.comments[0].body, /feature-flags|FEATURE_FLAG|Breaking change/);
  github.openPullRequest({ title: "Export", body: "Closes #1", branch: "claude/issue-1", files: ["src/export.ts"] });
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).status, "ready_to_merge");
});

/**
 * A project whose missions #1 and #2 make a deliverable flagged "new-export"
 * (or none, `flagged: false`), every review approving, and the registry reads
 * it makes. Mission #1 is merged, its PR having registered the flag disabled.
 */
async function flaggedDeliverable(options: { flagged?: boolean; registeredIn?: "legacy" | "own" } = {}) {
  const github = new FakeGitHub();
  const reads: { path: string; ref: string }[] = [];
  const getFile = github.getFile.bind(github);
  github.getFile = async (path, ref) => {
    if (path.startsWith("feature-flags")) reads.push({ path, ref });
    return getFile(path, ref);
  };
  const simulation = createSimulationProvider({ delayMs: 0 });
  const provider: AgentProvider = {
    ...simulation,
    async review() {
      return { verdict: "approve", summary: "Clean.", findings: [], notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const listDeliverables = harness.store.listDeliverables.bind(harness.store);
  harness.store.listDeliverables = async (projectId) => [
    ...(await listDeliverables(projectId)).filter((deliverable) => deliverable.id !== "flagged"),
    {
      id: "flagged",
      projectId,
      name: "Export",
      summary: "",
      missionNumbers: [1, 2],
      source: "owner",
      ...(options.flagged === false ? {} : { releaseFlag: "new-export" }),
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const first = await mission(harness, project, await harness.request(project, "Users should be able to export notes as Markdown"));
  const secondNumber = await harness.request(project, "Show a progress bar while a large archive downloads");
  // The first mission registers the flag disabled in its PR (in feature-flags.json, or in its own file), and is merged.
  const firstBranch = `claude/issue-${first.issue!.number}`;
  const registry = options.registeredIn === "own" ? "feature-flags/new-export.json" : "feature-flags.json";
  const content = options.registeredIn === "own" ? '{\n  "enabled": false\n}\n' : '{\n  "new-export": { "enabled": false }\n}\n';
  github.setFile(registry, content, firstBranch);
  const firstPr = github.openPullRequest({ title: "Export Markdown", body: `Closes #${first.issue!.number}`, branch: firstBranch, files: ["src/export.ts"] });
  const patch = `@@ -0,0 +1,3 @@\n${content.trimEnd().split("\n").map((line) => `+${line}`).join("\n")}`;
  github.pulls.get(firstPr)!.files.push({ filename: registry, status: "added", additions: 3, deletions: 0, patch });
  await harness.settle(project);
  assert.equal((await mission(harness, project, first.number)).status, "ready_to_merge");
  assert.equal((await harness.service.executeMerge(OWNER, project.slug, first.id)).result.ok, true);
  await harness.settle(project);
  /** The second mission's PR, which does not touch the flag registry, and the settled mission. */
  const openSecond = async (extra: GitHubPullRequestFile[] = []) => {
    const second = await mission(harness, project, secondNumber);
    assert.ok(second.issue, `the second mission has its issue (${second.status})`);
    const pr = github.openPullRequest({ title: "Export HTML", body: `Closes #${second.issue.number}`, branch: `claude/issue-${second.issue.number}`, files: ["src/export-html.ts"] });
    github.pulls.get(pr)!.files.push(...extra);
    await harness.settle(project);
    return { pr, current: await mission(harness, project, secondNumber) };
  };
  return { github, harness, project, reads, openSecond };
}

test("the second mission of a flagged deliverable, its flag registered on the base branch, is approved on the registry at its PR head", async () => {
  const { github, reads, openSecond } = await flaggedDeliverable();
  reads.length = 0;
  const { pr, current } = await openSecond();
  assert.equal(current.status, "ready_to_merge");
  assert.equal(current.review?.verdict, "approve");
  assert.equal(current.corrections, 0);
  const head = github.pulls.get(pr)!.headSha;
  assert.ok(reads.some((read) => read.path === "feature-flags.json" && read.ref === head));
});

test("a flag registered by its own file at the PR head passes too", async () => {
  const { openSecond } = await flaggedDeliverable({ registeredIn: "own" });
  assert.equal((await openSecond()).current.status, "ready_to_merge");
});

test("a flag enabled in feature-flags.json at the PR head gets the enabled remark", async () => {
  const { github, openSecond } = await flaggedDeliverable();
  github.setFile("feature-flags.json", JSON.stringify({ "new-export": { enabled: true } }));
  const { current } = await openSecond();
  assert.notEqual(current.status, "ready_to_merge");
  assert.equal(current.review?.verdict, "changes_requested");
  assert.ok(current.review?.findings.includes(featureFlagRemark({ flagName: "new-export", kind: "enabled" })));
});

test("no entry, or malformed JSON, in feature-flags.json at the PR head gets the missing remark", async () => {
  for (const content of [JSON.stringify({ "another-flag": { enabled: false } }), '{ "new-export": { "enabled": false }']) {
    const { github, openSecond } = await flaggedDeliverable();
    github.setFile("feature-flags.json", content);
    const { current } = await openSecond();
    assert.equal(current.review?.verdict, "changes_requested");
    assert.ok(current.review?.findings.includes(featureFlagRemark({ flagName: "new-export", kind: "missing" })));
  }
});

test("feature-flags.json unreadable at the PR head leaves the flag unverified, and the review completes", async () => {
  const { github, openSecond } = await flaggedDeliverable();
  const getFile = github.getFile.bind(github);
  github.getFile = async (path, ref) => {
    if (path === "feature-flags.json") throw new Error("GitHub unavailable");
    return getFile(path, ref);
  };
  const { current } = await openSecond();
  assert.notEqual(current.status, "ready_to_merge");
  assert.equal(current.review?.verdict, "changes_requested");
  const remark = featureFlagRemark({ flagName: "new-export", kind: "unverified", at: "head" });
  assert.match(remark, /could not be read at the pull request head/);
  assert.ok(current.review?.findings.includes(remark));
});

test("a PR whose diff touches feature-flags.json is judged on its diff, not on the registry at its head", async () => {
  const { reads, openSecond } = await flaggedDeliverable();
  reads.length = 0;
  // The diff enables the flag: the head's registry does not rescue it.
  const { current } = await openSecond([
    { filename: "feature-flags.json", status: "modified", additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-{ "new-export": { "enabled": false } }\n+{ "new-export": { "enabled": true } }' },
  ]);
  assert.equal(current.review?.verdict, "changes_requested");
  assert.ok(current.review?.findings.includes(featureFlagRemark({ flagName: "new-export", kind: "enabled" })));
  assert.deepEqual(reads, []);
});

test("a mission without a flag gate makes no registry read", async () => {
  const { reads, openSecond } = await flaggedDeliverable({ flagged: false });
  reads.length = 0;
  const { current } = await openSecond();
  assert.equal(current.status, "ready_to_merge");
  assert.deepEqual(reads, []);
});

test("a breaking mission whose PR files cannot be fetched is sent back by Code Review: the flag could not be verified", async () => {
  const github = new FakeGitHub();
  // Only the diff fetch fails (PR sync reads the files too, and must still attach the PR).
  const listFiles = github.listPullRequestFiles.bind(github);
  github.listPullRequestFiles = async (number) => {
    if (new Error().stack?.includes("diffAndColors")) throw new Error("GitHub unavailable");
    return listFiles(number);
  };
  const simulation = createSimulationProvider({ delayMs: 0 });
  const provider: AgentProvider = {
    ...simulation,
    async refine(context, input) {
      const output = await simulation.refine!(context, input);
      return { ...output, spec: { ...output.spec, breaking: true, flagName: "new-export" } } as typeof output;
    },
    async review() {
      return { verdict: "approve", summary: "Clean.", findings: [], notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  github.openPullRequest({ title: "Export", body: "Closes #1", branch: "claude/issue-1", files: ["src/export.ts"] });
  await harness.settle(project);

  const current = await mission(harness, project, number);
  assert.notEqual(current.status, "ready_to_merge");
  assert.equal(current.review?.verdict, "changes_requested");
  assert.match(current.review?.findings.join("\n") ?? "", /`new-export` could not be verified in feature-flags\/new-export\.json/);
});

/** A breaking mission "new-export" merged through the fake GitHub, its release proposed and not yet approved. */
async function mergedBreakingMission(breaking: boolean) {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const provider: AgentProvider = {
    ...simulation,
    async refine(context, input) {
      const output = await simulation.refine!(context, input);
      return { ...output, spec: { ...output.spec, ...(breaking ? { breaking: true, flagName: "new-export" } : {}) } } as typeof output;
    },
    async review() {
      return { verdict: "approve", summary: "Clean.", findings: [], notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  const pr = github.openPullRequest({ title: "Export", body: "Closes #1", branch: "claude/issue-1", files: ["src/export.ts"] });
  github.pulls.get(pr)!.files.push({ filename: "feature-flags.json", status: "added", additions: 1, deletions: 0, patch: '@@ -0,0 +1,1 @@\n+{ "new-export": { "enabled": false } }' });
  await harness.settle(project);
  const current = await mission(harness, project, number);
  await harness.service.executeMerge(OWNER, project.slug, current.id);
  await harness.settle(project);
  const [decision] = await openDecisions(harness, project);
  return { github, harness, project, decision };
}

const FLAGS_BEFORE = '{\n  "new-export": { "enabled": false },\n  "other": { "enabled": false, "note": "kept" }\n}\n';

test("approving a release with a pending breaking flag commits enabled: true for it, releases a major version, and records the flag once", async () => {
  const { github, harness, project, decision } = await mergedBreakingMission(true);
  github.setFile("feature-flags.json", FLAGS_BEFORE);
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "approve" });

  assert.equal(github.fileCommits.filter((commit) => commit.path === "feature-flags.json").length, 1);
  assert.equal(
    (await github.getFile("feature-flags.json", "main"))?.content,
    JSON.stringify({ "new-export": { enabled: true }, other: { enabled: false, note: "kept" } }, null, 2) + "\n",
  );
  assert.deepEqual(github.releases.map((release) => release.tag), ["v1.0.0"]);
  assert.equal((await harness.store.getProject(project.id))?.currentVersion, "1.0.0");
  const released = (await harness.store.listReleases(project.id)).find((release) => release.status === "released")!;
  assert.deepEqual(released.activatedFlags, ["new-export"]);

  // Approving again changes nothing and does not write a second time.
  await harness.orchestrator.approveRelease((await harness.store.getProject(project.id))!, released.id, OWNER);
  assert.equal(github.fileCommits.filter((commit) => commit.path === "feature-flags.json").length, 1);
  assert.equal(github.releases.length, 1);
});

test("approving a release enables a flag in its own file, and creates that file for a flag registered nowhere", async () => {
  const own = await mergedBreakingMission(true);
  own.github.setFile("feature-flags/new-export.json", '{\n  "enabled": false,\n  "owner": "billing"\n}\n');
  own.github.setFile("feature-flags.json", '{\n  "other": { "enabled": false }\n}\n');
  await own.harness.service.answerDecision(OWNER, own.decision.id, { optionId: "approve" });
  assert.equal((await own.github.getFile("feature-flags/new-export.json", "main"))?.content, JSON.stringify({ enabled: true, owner: "billing" }, null, 2) + "\n");
  assert.deepEqual(own.github.fileCommits.filter((commit) => commit.path === "feature-flags.json"), [], "the legacy registry is left alone");

  const none = await mergedBreakingMission(true);
  await none.harness.service.answerDecision(OWNER, none.decision.id, { optionId: "approve" });
  assert.equal((await none.github.getFile("feature-flags/new-export.json", "main"))?.content, '{\n  "enabled": true\n}\n');
  assert.deepEqual(none.github.fileCommits.filter((commit) => commit.path === "feature-flags.json"), []);
});

test("a release with a pending breaking flag is already proposed as the major version in its approval decision", async () => {
  const { github, harness, project, decision } = await mergedBreakingMission(true);
  assert.match(decision.question, /v1\.0\.0/);
  assert.match(decision.context ?? "", /This is a major release: publishing it activates the breaking flag `new-export`\./);
  const proposed = (await harness.store.listReleases(project.id)).find((release) => release.id === decision.releaseId)!;
  assert.equal(proposed.version, "1.0.0");
  assert.equal(proposed.status, "ready");
  assert.deepEqual(github.fileCommits.filter((commit) => commit.path === "feature-flags.json"), []);
});

test("a release without a pending flag is proposed as a minor version", async () => {
  const { decision } = await mergedBreakingMission(false);
  assert.match(decision.question, /v0\.2\.0/);
  assert.doesNotMatch(decision.context ?? "", /major release/);
});

test("a retried approval does not write the flag file again when an earlier attempt already enabled the flag", async () => {
  const { github, harness, project, decision } = await mergedBreakingMission(true);
  github.setFile("feature-flags.json", FLAGS_BEFORE);
  const createRelease = github.createRelease.bind(github);
  github.createRelease = async () => {
    throw new Error("GitHub unavailable");
  };
  await assert.rejects(() => harness.service.answerDecision(OWNER, decision.id, { optionId: "approve" }));
  assert.equal(github.fileCommits.filter((commit) => commit.path === "feature-flags.json").length, 1);
  github.createRelease = createRelease;
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "approve" });
  assert.equal(github.fileCommits.filter((commit) => commit.path === "feature-flags.json").length, 1);
  assert.deepEqual(github.releases.map((release) => release.tag), ["v1.0.0"]);
  assert.equal((await harness.store.getProject(project.id))?.currentVersion, "1.0.0");
});

test("a release without a pending flag keeps its version and does not touch the flag file", async () => {
  const { github, harness, decision } = await mergedBreakingMission(false);
  github.setFile("feature-flags.json", FLAGS_BEFORE);
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "approve" });
  assert.deepEqual(github.releases.map((release) => release.tag), ["v0.2.0"]);
  assert.deepEqual(github.fileCommits.filter((commit) => commit.path === "feature-flags.json"), []);
  assert.equal((await github.getFile("feature-flags.json", "main"))?.content, FLAGS_BEFORE);
});

/** A project on the fake GitHub where missions #1 and #3 form the deliverable "Export", gated by the release flag "new-export". */
async function flaggedDeliverableProject(releaseNotes?: AgentProvider["releaseNotes"]) {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const provider: AgentProvider = {
    ...simulation,
    ...(releaseNotes ? { releaseNotes } : {}),
    async review() {
      return { verdict: "approve", summary: "Clean.", findings: [], notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const listDeliverables = harness.store.listDeliverables.bind(harness.store);
  harness.store.listDeliverables = async (projectId) => [
    ...(await listDeliverables(projectId)).filter((deliverable) => !deliverable.missionNumbers.some((number) => number === 1 || number === 3)),
    { id: "flagged", projectId, name: "Export", summary: "Export notes as files.", missionNumbers: [1, 3], source: "owner", releaseFlag: "new-export", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
  ];
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code", ...(releaseNotes ? { release_manager: "simulation" } : {}) }));
  github.setFile("feature-flags.json", '{\n  "new-export": { "enabled": false }\n}\n');
  /** Requests a mission, opens its PR (registering the flag disabled) and merges it. */
  const ship = async (request: string): Promise<Mission> => {
    const number = await harness.request(project, request);
    const requested = await mission(harness, project, number);
    assert.ok(requested.issue, `Mission #${number} has an issue: ${requested.status} ${JSON.stringify(requested.blocker ?? requested.waiting)}`);
    const issue = requested.issue.number;
    const pr = github.openPullRequest({ title: request, body: `Closes #${issue}`, branch: `claude/issue-${issue}`, files: ["src/work.ts"] });
    github.pulls.get(pr)!.files.push({ filename: "feature-flags.json", status: "modified", additions: 1, deletions: 0, patch: '@@ -0,0 +1,1 @@\n+{ "new-export": { "enabled": false } }' });
    await harness.settle(project);
    const current = await mission(harness, project, number);
    assert.equal(current.status, "ready_to_merge");
    await harness.service.executeMerge(OWNER, project.slug, current.id);
    await harness.settle(project);
    return mission(harness, project, number);
  };
  const approve = async (): Promise<void> => {
    const decision = (await openDecisions(harness, project)).find((open) => open.kind === "release_approval");
    assert.ok(decision, "a release approval is asked");
    await harness.service.answerDecision(OWNER, decision.id, { optionId: "approve" });
  };
  const flagCommits = () => github.fileCommits.filter((commit) => commit.path === "feature-flags.json");
  return { github, harness, project, ship, approve, flagCommits };
}

test("a release shipping a mission of an incomplete flagged deliverable leaves feature-flags.json alone and keeps the mission out of its notes; the release completing it activates the flag in a minor", async () => {
  const { github, harness, project, ship, approve, flagCommits } = await flaggedDeliverableProject();
  const before = (await github.getFile("feature-flags.json", "main"))?.content;

  // Mixed release: #1 is dark (#3 of its deliverable is not done), #2 is public.
  const dark = await ship("Users should be able to export notes as Markdown");
  assert.equal(dark.number, 1);
  const open = await ship("Fix the crash when a note title is empty");
  assert.equal(open.number, 2);
  const proposed = (await harness.store.listReleases(project.id)).find((release) => release.status === "ready")!;
  assert.deepEqual(new Set(proposed.missionIds), new Set([dark.id, open.id]));
  const [decision] = await openDecisions(harness, project);
  assert.doesNotMatch(decision.context ?? "", /major release|Publishing it ships/);
  await approve();

  assert.deepEqual(flagCommits(), []);
  assert.equal((await github.getFile("feature-flags.json", "main"))?.content, before);
  assert.deepEqual(github.releases.map((release) => release.tag), ["v0.2.0"]);
  assert.ok(!github.releases[0].body.includes(dark.title), github.releases[0].body);
  assert.ok(github.releases[0].body.includes(open.title), github.releases[0].body);
  assert.doesNotMatch(github.releases[0].body, /## Export/);
  const first = (await harness.store.listReleases(project.id)).find((release) => release.status === "released")!;
  assert.ok(!(first.notes ?? "").includes(dark.title));
  assert.equal(first.activatedFlags, undefined);
  assert.equal((await mission(harness, project, 1)).status, "released");

  // #3 completes the deliverable: its release activates the flag before the tag, as a minor at least, and announces Export.
  const last = await ship("Add a download button on the settings page for archived boards");
  assert.equal(last.number, 3);
  const next = (await harness.store.listReleases(project.id)).find((release) => release.status === "ready")!;
  assert.equal(next.version, "0.3.0");
  const [completing] = await openDecisions(harness, project);
  assert.match(completing.context ?? "", /Publishing it ships Export \(release flag `new-export`\)\./);
  assert.doesNotMatch(completing.context ?? "", /major release/);
  // Proposed as a patch meanwhile (the Coordinator's choice): the approval still makes it a minor.
  await harness.store.updateRelease({ ...next, version: "0.2.1", notes: undefined });
  const createRelease = github.createRelease.bind(github);
  let flagAtTag: string | undefined;
  github.createRelease = async (input) => {
    flagAtTag = (await github.getFile("feature-flags.json", "main"))?.content;
    return createRelease(input);
  };
  await approve();

  assert.equal(flagCommits().length, 1);
  assert.deepEqual(JSON.parse(flagAtTag!), { "new-export": { enabled: true } });
  assert.deepEqual(github.releases.map((release) => release.tag), ["v0.2.0", "v0.3.0"]);
  assert.match(github.releases[1].body, /^## Export$/m);
  assert.ok(github.releases[1].body.includes(last.title));
  const second = (await harness.store.listReleases(project.id)).find((release) => release.id === next.id)!;
  assert.equal(second.status, "released");
  assert.deepEqual(second.activatedFlags, ["new-export"]);
  assert.equal((await harness.store.getProject(project.id))?.currentVersion, "0.3.0");
});

test("notes the Release Manager writes about dark missions or without the completing deliverable are fitted before they are stored and published", async () => {
  const titles: string[] = [];
  let teaser = true;
  let calls = 0;
  const { github, harness, project, ship, approve } = await flaggedDeliverableProject(async (_context, { release }) => {
    calls += 1;
    return { notes: [`# v${release.version}`, "", ...(teaser ? ["## Export", "", "Coming soon.", ""] : []), "## Changes", "", ...titles.map((title) => `- ${title}`)].join("\n") };
  });
  const dark = await ship("Users should be able to export notes as Markdown");
  titles.push(dark.title);
  const open = await ship("Fix the crash when a note title is empty");
  titles.push(open.title);
  await approve();
  assert.ok(calls > 0, "the Release Manager wrote the notes");
  const first = (await harness.store.listReleases(project.id)).find((release) => release.status === "released")!;
  for (const notes of [first.notes ?? "", github.releases[0].body]) {
    assert.ok(!notes.includes(dark.title) && !notes.includes("## Export") && !notes.includes("Coming soon."), notes);
    assert.ok(notes.includes(open.title), notes);
  }

  // The Release Manager now leaves Export out: the completing release still announces it.
  titles.length = 0;
  teaser = false;
  const last = await ship("Add a download button on the settings page for archived boards");
  titles.push(last.title);
  await approve();
  assert.match(github.releases[1].body, /^## Export$/m);
  assert.ok(github.releases[1].body.includes("Export notes as files."));
});

test("notes stored on a release are fitted at persistence, to the same plan the Releases page lists", async () => {
  const { harness, project, ship } = await flaggedDeliverableProject();
  const dark = await ship("Users should be able to export notes as Markdown");
  const open = await ship("Fix the crash when a note title is empty");
  const ready = (await harness.store.listReleases(project.id)).find((release) => release.status === "ready")!;
  // Notes written by hand (or stored before this change) that name the dark mission and tease its deliverable.
  const handWritten = ["# Next", "", "## Export", "", "Coming soon.", "", "## Changes", "", `- ${dark.title}`, `- ${open.title}`].join("\n");
  await harness.store.updateRelease({ ...ready, status: "planned", notes: handWritten });
  await harness.service.prepareRelease(OWNER, project.slug);

  const stored = (await harness.store.getRelease(ready.id))!;
  assert.equal(stored.status, "ready");
  const plan = releaseFlagPlan(stored, await harness.store.listMissions(project.id), await harness.store.listDeliverables(project.id), await harness.store.listReleases(project.id));
  assert.deepEqual(plan.published.map((mission) => mission.id), [open.id]);
  assert.deepEqual(plan.dark.flatMap((group) => group.missions.map((mission) => mission.id)), [dark.id]);
  assert.equal(stored.notes, fitReleaseNotes(handWritten, plan));
  assert.ok(stored.notes!.includes(open.title) && !stored.notes!.includes(dark.title) && !stored.notes!.includes("Coming soon."), stored.notes);
});

test("a release activating only a release flag is not a major one", async () => {
  const { github, harness, project, ship, approve, flagCommits } = await flaggedDeliverableProject();
  harness.store.listDeliverables = async (projectId) => [
    { id: "flagged", projectId, name: "Export", summary: "", missionNumbers: [1], source: "owner", releaseFlag: "new-export", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
  ];
  await ship("Users should be able to export notes as Markdown");
  const missions = await harness.store.listMissions(project.id);
  const ready = (await harness.store.listReleases(project.id)).find((release) => release.status === "ready")!;
  assert.equal(isMajorRelease(pendingBreakingFlags(missions, await harness.store.listReleases(project.id), ready)), false);
  assert.equal(ready.version, "0.2.0");
  await approve();
  assert.equal(flagCommits().length, 1);
  assert.deepEqual(github.releases.map((release) => release.tag), ["v0.2.0"]);
  assert.deepEqual((await harness.store.listReleases(project.id)).find((release) => release.status === "released")?.activatedFlags, ["new-export"]);
});

test("release notes are grouped by completed deliverable with chores counted only with the patch-release-cadence flag on", async () => {
  const notesWith = async (flag: boolean) => {
    const harness = createHarness({ patchReleaseCadence: flag });
    const project = await harness.createProject();
    const missions = [
      makeMission(1, { projectId: project.id, type: "feature", title: "Dark mode", status: "merged" }),
      makeMission(2, { projectId: project.id, type: "improvement", title: "Faster search", status: "merged" }),
      makeMission(3, { projectId: project.id, type: "bug", title: "Fix upload", status: "merged" }),
      makeMission(4, { projectId: project.id, type: "chore", title: "Bump eslint", status: "merged" }),
    ];
    harness.store.listMissions = async () => missions;
    harness.store.listDeliverables = async (projectId) => [{ id: "d1", projectId, name: "Theming", summary: "A dark theme.", missionNumbers: [1], source: "owner", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }];
    const release = { id: "release-1", projectId: project.id, version: "1.0.0", status: "ready", missionIds: missions.map((one) => one.id), createdAt: "2026-01-01T00:00:00.000Z" } as Release;
    return harness.orchestrator.releaseNotes(project, release);
  };
  assert.equal(
    await notesWith(true),
    ["# Snapnotes 1.0.0", "", "## Theming", "", "A dark theme.", "", "## Improvements", "", "- Faster search", "", "## Fixes", "", "- Fix upload", "", "Plus 1 maintenance changes."].join("\n"),
  );
  const legacy = await notesWith(false);
  assert.match(legacy, /## New\n\n- Dark mode/);
  assert.match(legacy, /## Maintenance\n\n- Bump eslint/);
  assert.doesNotMatch(legacy, /maintenance changes/);
});

test("with the patch-release-cadence flag on, release notes keep the grouped structure when no deliverable is completed", async () => {
  const harness = createHarness({ patchReleaseCadence: true });
  const project = await harness.createProject();
  const missions = [
    makeMission(1, { projectId: project.id, type: "feature", title: "Dark mode", status: "merged" }),
    makeMission(2, { projectId: project.id, type: "bug", title: "Fix upload", status: "merged" }),
    makeMission(3, { projectId: project.id, type: "chore", title: "Bump eslint", status: "merged" }),
  ];
  harness.store.listMissions = async () => missions;
  harness.store.listDeliverables = async () => [];
  const release = { id: "release-1", projectId: project.id, version: "1.0.1", status: "ready", missionIds: missions.map((one) => one.id), createdAt: "2026-01-01T00:00:00.000Z" } as Release;
  const notes = await harness.orchestrator.releaseNotes(project, release);
  assert.equal(notes, ["# Snapnotes 1.0.1", "", "## Improvements", "", "- Dark mode", "", "## Fixes", "", "- Fix upload", "", "Plus 1 maintenance changes."].join("\n"));
  assert.doesNotMatch(notes, /## New|## Maintenance|Bump eslint/);
});

const BUGS = ["Fix the crash when a note title is empty", "Fix the broken avatar upload on Safari", "Fix the wrong total in the billing summary"];
const FEATURE = "Users should be able to export notes as Markdown";

/**
 * A project on the fake GitHub with `settings`, run on a clock set by `at`
 * (it starts on Wednesday 2026-10-07 09:00 UTC and ticks a millisecond per read),
 * with the "patch-release-cadence" feature flag on unless `flag` is false.
 */
async function cadenceProject(settings: Partial<ProjectSettingsInput>, flag = true) {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const provider: AgentProvider = {
    ...simulation,
    async review() {
      return { verdict: "approve", summary: "Clean.", findings: [], notes: [] };
    },
  };
  let clock = Date.parse("2026-10-07T09:00:00.000Z");
  const harness = createHarness({ github, providers: { simulation: provider }, now: () => new Date((clock += 1)), patchReleaseCadence: flag });
  const created = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const project = await harness.service.updateProject(OWNER, created.slug, { ...created, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxParallelDevelopment: 3, ...settings });
  /** Moves the clock to `iso` and runs a pass. */
  const at = async (iso: string) => {
    clock = Date.parse(iso);
    await harness.settle(project);
  };
  /** Requests a mission, opens its PR and merges it. */
  const ship = async (request: string): Promise<Mission> => {
    const number = await harness.request(project, request);
    const requested = await mission(harness, project, number);
    assert.ok(requested.issue, `Mission #${number} has an issue: ${requested.status} ${JSON.stringify(requested.blocker ?? requested.waiting)}`);
    const issue = requested.issue.number;
    github.openPullRequest({ title: request, body: `Closes #${issue}`, branch: `claude/issue-${issue}`, files: [`src/work-${issue}.ts`] });
    await harness.settle(project);
    const current = await mission(harness, project, number);
    assert.equal(current.status, "ready_to_merge");
    await harness.service.executeMerge(OWNER, project.slug, current.id);
    await harness.settle(project);
    return mission(harness, project, number);
  };
  const tags = () => github.releases.map((release) => release.tag);
  const approvals = async () => (await openDecisions(harness, project)).filter((decision) => decision.kind === "release_approval");
  return { github, harness, project, at, ship, tags, approvals };
}

test("daily automatic patches: three bugs merged on one UTC day are released once, at the first pass after the next 00:00 UTC", async () => {
  const { harness, project, at, ship, tags } = await cadenceProject({ releasePolicy: "auto", patchReleaseCadence: "daily" });
  for (const request of BUGS) assert.equal((await ship(request)).type, "bug");
  assert.deepEqual(tags(), []);
  await at("2026-10-07T23:59:59.000Z");
  assert.deepEqual(tags(), []);
  await at("2026-10-08T00:00:05.000Z");
  assert.deepEqual(tags(), ["v0.1.1"]);
  assert.deepEqual((await harness.store.listMissions(project.id)).map((entry) => entry.status), ["released", "released", "released"]);
  await at("2026-10-08T06:00:00.000Z");
  assert.deepEqual(tags(), ["v0.1.1"]);
});

test("weekly automatic patches are published at the first pass on or after the next Monday 00:00 UTC, not before", async () => {
  const { at, ship, tags } = await cadenceProject({ releasePolicy: "auto", patchReleaseCadence: "weekly" });
  await ship(BUGS[0]);
  await at("2026-10-08T12:00:00.000Z");
  await ship(BUGS[1]);
  await at("2026-10-11T23:59:59.000Z");
  assert.deepEqual(tags(), []);
  await at("2026-10-12T00:00:00.000Z");
  assert.deepEqual(tags(), ["v0.1.1"]);
});

test("completing a deliverable publishes a minor release in the same pass, outside the patch window", async () => {
  const { at, ship, tags } = await cadenceProject({ releasePolicy: "auto", patchReleaseCadence: "weekly" });
  await ship(BUGS[0]);
  assert.deepEqual(tags(), []);
  assert.equal((await ship(FEATURE)).type, "feature");
  assert.deepEqual(tags(), ["v0.2.0"]);
  await at("2026-10-12T00:00:00.000Z");
  assert.deepEqual(tags(), ["v0.2.0"]);
});

test("under the manual policy, completing a deliverable opens release_approval in the same pass, outside the patch window and with an unrelated mission in progress", async () => {
  for (const patchReleaseCadence of ["every-merge", "daily"] as const) {
    const { harness, project, ship, tags, approvals } = await cadenceProject({ releasePolicy: "manual", patchReleaseCadence });
    const unrelated = await harness.request(project, "Show the note count on the dashboard sidebar");
    assert.equal((await mission(harness, project, unrelated)).status, "in_progress");
    await ship(FEATURE);
    assert.equal((await mission(harness, project, unrelated)).status, "in_progress", patchReleaseCadence);
    const [approval] = await approvals();
    assert.ok(approval, patchReleaseCadence);
    assert.match(approval.question, /v0\.2\.0/);
    assert.deepEqual(tags(), []);
  }
});

test("under the manual policy, daily patches open release_approval only once the window is due", async () => {
  const { at, ship, tags, approvals } = await cadenceProject({ releasePolicy: "manual", patchReleaseCadence: "daily" });
  await ship(BUGS[0]);
  await ship(BUGS[1]);
  assert.deepEqual(await approvals(), []);
  await at("2026-10-08T00:00:01.000Z");
  assert.equal((await approvals()).length, 1);
  assert.deepEqual(tags(), []);
});

test("with a production branch, every release opens release_approval under any cadence", async () => {
  for (const patchReleaseCadence of ["every-merge", "daily", "weekly"] as const) {
    const { at, ship, tags, approvals } = await cadenceProject({ releasePolicy: "auto", productionBranch: "production", patchReleaseCadence });
    await ship(BUGS[0]);
    await at("2026-10-12T00:00:00.000Z");
    assert.equal((await approvals()).length, 1, patchReleaseCadence);
    assert.deepEqual(tags(), [], patchReleaseCadence);
  }
  const { ship, tags, approvals } = await cadenceProject({ releasePolicy: "auto", productionBranch: "production", patchReleaseCadence: "weekly" });
  await ship(FEATURE);
  assert.equal((await approvals()).length, 1);
  assert.deepEqual(tags(), []);
});

test("'Every merge' keeps one automatic release per merge", async () => {
  const { ship, tags } = await cadenceProject({ releasePolicy: "auto", patchReleaseCadence: "every-merge" });
  await ship(BUGS[0]);
  assert.deepEqual(tags(), ["v0.1.1"]);
  await ship(BUGS[1]);
  assert.deepEqual(tags(), ["v0.1.1", "v0.1.2"]);
});

test("with the patch-release-cadence flag off, 'Daily' keeps one automatic release per merge and the manual policy waits for work in flight", async () => {
  const daily = await cadenceProject({ releasePolicy: "auto", patchReleaseCadence: "daily" }, false);
  await daily.ship(BUGS[0]);
  assert.deepEqual(daily.tags(), ["v0.1.1"]);
  await daily.ship(BUGS[1]);
  assert.deepEqual(daily.tags(), ["v0.1.1", "v0.1.2"]);

  const { harness, project, ship, approvals } = await cadenceProject({ releasePolicy: "manual", patchReleaseCadence: "every-merge" }, false);
  const unrelated = await harness.request(project, "Show the note count on the dashboard sidebar");
  await ship(FEATURE);
  assert.equal((await mission(harness, project, unrelated)).status, "in_progress");
  assert.deepEqual(await approvals(), []);
});

test("featureFlagEnabled reads Kairen's feature-flags.json, where patch-release-cadence is registered", () => {
  const flags = JSON.parse(readFileSync(path.join(process.cwd(), "feature-flags.json"), "utf8"));
  assert.ok(Object.hasOwn(flags, "patch-release-cadence"));
  assert.equal(featureFlagEnabled("patch-release-cadence", path.join(process.cwd(), "feature-flags.json"), {}), flags["patch-release-cadence"].enabled);
  assert.equal(featureFlagEnabled("patch-release-cadence", "/nonexistent/feature-flags.json", {}), false);
});

test("featureFlagEnabled: FEATURE_FLAG_PATCH_RELEASE_CADENCE wins over feature-flags.json", () => {
  const file = path.join(process.cwd(), "feature-flags.json");
  const registered = JSON.parse(readFileSync(file, "utf8"))["patch-release-cadence"].enabled;
  assert.equal(featureFlagEnabled("patch-release-cadence", file, { FEATURE_FLAG_PATCH_RELEASE_CADENCE: "true" }), true);
  assert.equal(featureFlagEnabled("patch-release-cadence", "/nonexistent/feature-flags.json", { FEATURE_FLAG_PATCH_RELEASE_CADENCE: "true" }), true);
  assert.equal(featureFlagEnabled("patch-release-cadence", file, { FEATURE_FLAG_PATCH_RELEASE_CADENCE: "false" }), false);
  // Anything but true or false leaves the file in charge.
  assert.equal(featureFlagEnabled("patch-release-cadence", file, { FEATURE_FLAG_PATCH_RELEASE_CADENCE: "yes" }), registered);
  assert.equal(featureFlagEnabled("patch-release-cadence", file, {}), registered);
});

/** A round one QA failure, then round one QA and review inputs after `afterRound` ran on the PR. */
async function correctionReports(afterRound: (github: FakeGitHub, pr: number) => void): Promise<{ qa?: ValidationInput; review?: ValidationInput }> {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const qaInputs: ValidationInput[] = [];
  const reviewInputs: ValidationInput[] = [];
  const provider: AgentProvider = {
    ...simulation,
    async validate(_context, input) {
      qaInputs.push(input);
      return qaInputs.length === 1 ? { verdict: "fail", summary: "No.", findings: ["Archived notes are not exported"], notes: [] } : { verdict: "pass", summary: "Yes.", findings: [], notes: [] };
    },
    async review(_context, input) {
      reviewInputs.push(input);
      return { verdict: "approve", summary: "Clean.", findings: [], notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.request(project, "Users should be able to export notes as Markdown");
  const pr = github.openPullRequest({ title: "Export", body: "Closes #1", branch: "claude/issue-1", files: ["src/export.ts"] });
  await harness.settle(project);
  afterRound(github, pr);
  await harness.settle(project);
  return { qa: qaInputs[1], review: reviewInputs[0] };
}

const SUMMARY_COMMENT = `**Kairen developer run** — Pushed b.\n\n> Exported already by exportAll.\n\nPull request: u\n<!-- Kairen-Usage: {"costUsd":0.5} -->`;
const LATER = "2999-01-01T00:00:00.000Z";

test("QA and review get the developer's `## Correction round N` section of the PR description", async () => {
  const { qa, review } = await correctionReports((github, pr) => {
    github.pulls.get(pr)!.body = "Closes #1\n\n## Correction round 1\n- fixed `src/export.ts`\n\n## Notes\nOther";
    github.pushCommits(pr);
  });
  assert.equal(qa?.correction?.report, "- fixed `src/export.ts`");
  assert.equal(review?.correction?.report, "- fixed `src/export.ts`");
});

test("without a section, the runner's summary posted after the dispatch is the report, even when the round pushed", async () => {
  const { qa } = await correctionReports((github, pr) => {
    github.addComment(pr, SUMMARY_COMMENT, { at: LATER });
    github.pushCommits(pr);
  });
  assert.equal(qa?.correction?.report, "Exported already by exportAll.");
});

test("with no section and no runner summary, there is no report", async () => {
  const { qa } = await correctionReports((github, pr) => github.pushCommits(pr));
  assert.equal(qa?.correction?.round, 1);
  assert.equal(qa?.correction?.report, undefined);
});

test("a new project asks the human after two correction rounds", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  assert.equal(project.settings.maxCorrectionRounds, 2);
});

test("nothing Kairen writes on GitHub mentions an agent, but the mention that hands a task over", async () => {
  const mentions = (text: string | undefined) => text?.match(/@(claude|codex)\b/gi) ?? [];
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const validate: typeof simulation.validate = async (context, input) => ({ ...(await simulation.validate!(context, input)), summary: "Checked what @claude built against what @codex was asked" });
  const harness = createHarness({ github, providers: { simulation: { ...simulation, validate } } });
  const merged: Array<string | undefined> = [];
  const merge = github.mergePullRequest.bind(github);
  github.mergePullRequest = async (number: number, input?: { title?: string }) => (merged.push(input?.title), merge(number));
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Let a note quote @claude or @Codex without starting either");

  // The issue: a mention there would start the repository's agent before any hand-over.
  let current = await mission(harness, project, number);
  const issue = github.issues.get(current.issue!.number)!;
  assert.deepEqual(mentions(`${issue.title}\n${issue.body}`), []);
  assert.match(issue.body, /quote @\u200bclaude or @\u200bCodex/);
  // The hand-over's opening mention calls Claude Code; the request it quotes calls nobody.
  const [handOver] = github.comments;
  assert.match(handOver.body, /^@claude Please implement \*\*Kairen Mission #1: /);
  assert.deepEqual(mentions(handOver.body), ["@claude"]);

  // Its work pushed without a pull request: the one Kairen opens mentions nobody either.
  github.addCommit(`claude/issue-${issue.number}-20260901`, "Quote agents safely", new Date().toISOString());
  assert.equal((await harness.service.unblockDevelopment(OWNER, project.slug, number, "open_pull_request")).result.ok, true);
  const [pr] = github.pulls.values();
  assert.deepEqual(mentions(current.title), ["@claude", "@Codex"], "Kairen keeps the title as written");
  assert.deepEqual(mentions(`${pr.title}\n${pr.body}`), []);
  assert.equal(pr.title, withoutAgentMentions(current.title));

  // The validation comment carries the agents' summaries; the merge its title; the release its notes.
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(current.status, "ready_to_merge");
  const validation = github.comments.at(-1)!.body;
  assert.match(validation, /^\*\*Kairen validation — Mission #1\*\*/);
  assert.match(validation, /Checked what @\u200bclaude built against what @\u200bcodex was asked/);
  assert.deepEqual(mentions(validation), []);
  assert.equal((await harness.service.executeMerge(OWNER, project.slug, current.id)).result.ok, true);
  assert.deepEqual(merged.map(mentions), [[]]);
  await harness.settle(project);
  const [release] = await openDecisions(harness, project);
  await harness.service.answerDecision(OWNER, release.id, { optionId: "approve" });
  assert.equal(github.releases.length, 1);
  assert.deepEqual(mentions(`${github.releases[0].name}\n${github.releases[0].body}`), []);
  assert.match(github.releases[0].body, /@\u200bclaude/);

  // A mission whose issue is written again, then cancelled: its title, body and closing comment mention nobody.
  const second = await mission(harness, project, await harness.request(project, "Mention @codex in the changelog"));
  const reopened = github.issues.get(second.issue!.number)!;
  Object.assign(reopened, { title: "stale", body: "stale" });
  await harness.store.updateMission({ ...second, status: "refining", dispatch: undefined });
  await harness.orchestrator.advanceMission(second.id, 1);
  assert.notEqual(reopened.title, "stale");
  assert.deepEqual(mentions(`${reopened.title}\n${reopened.body}`), []);
  assert.match(reopened.body, /Mention @\u200bcodex in the changelog/);
  await harness.orchestrator.cancelMission(project, second.id, "Superseded by what @codex did");
  assert.equal(github.comments.at(-1)!.body, "Superseded by what @\u200bcodex did in Kairen.");
});

async function cancellable(options: { prState?: "open" | "closed" | "merged"; branchExists?: boolean } = {}) {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam());
  const current = await mission(harness, project, await harness.request(project, "Add keyboard shortcuts to the notes list"));
  const branch = "feature/shortcuts";
  const state = options.prState ?? "open";
  const pr = github.openPullRequest({ title: "Shortcuts", body: `Kairen-Mission: ${current.id}`, branch, files: ["src/a.ts"] });
  github.pulls.get(pr)!.state = state;
  if (options.branchExists !== false) await github.createBranch(branch, "main");
  await harness.store.updateMission({
    ...current,
    status: "refining",
    dispatch: undefined,
    branch,
    pullRequest: { number: pr, url: "", branch, title: "Shortcuts", headSha: "h", state, draft: false, mergeable: true, behind: false, checks: "passing", files: [] },
  });
  return { github, harness, project, current, pr, branch };
}

async function activityMessages(harness: Harness, project: Project) {
  return (await harness.store.listActivity([project.id])).map((entry) => entry.message);
}

test("cancelling a mission closes its open pull request without merging and deletes its branch", async () => {
  const { github, harness, project, current, pr, branch } = await cancellable();
  await harness.orchestrator.cancelMission(project, current.id);
  assert.equal(github.pulls.get(pr)!.state, "closed");
  assert.deepEqual(github.merges, []);
  assert.deepEqual(github.deletedBranches, [branch]);
  assert.equal((await mission(harness, project, current.number)).status, "cancelled");
  const messages = await activityMessages(harness, project);
  assert.ok(messages.some((message) => message.includes(`closed pull request #${pr}`) && message.includes(`deleted branch ${branch}`)));
});

test("cancelling a mission whose pull request is already closed or merged, or whose branch is gone, still succeeds", async () => {
  const closed = await cancellable({ prState: "closed", branchExists: false });
  await closed.harness.orchestrator.cancelMission(closed.project, closed.current.id);
  assert.equal((await mission(closed.harness, closed.project, closed.current.number)).status, "cancelled");
  assert.deepEqual(closed.github.closedPullRequests, []);
  assert.deepEqual(closed.github.deletedBranches, []);

  const merged = await cancellable({ prState: "merged" });
  await merged.harness.orchestrator.cancelMission(merged.project, merged.current.id);
  assert.equal(merged.github.pulls.get(merged.pr)!.state, "merged");
  assert.equal((await mission(merged.harness, merged.project, merged.current.number)).status, "cancelled");
});

test("a GitHub failure while cleaning up is recorded and does not stop the cancellation", async () => {
  const { github, harness, project, current } = await cancellable();
  github.closePullRequest = async () => {
    throw new Error("boom");
  };
  github.deleteBranch = async () => {
    throw new Error("boom");
  };
  await harness.orchestrator.cancelMission(project, current.id);
  assert.equal((await mission(harness, project, current.number)).status, "cancelled");
  const messages = await activityMessages(harness, project);
  assert.ok(messages.some((message) => message.includes("could not close pull request") && message.includes("could not delete branch")));
});

test("FakeGitHub closes a pull request once and deletes a branch idempotently", async () => {
  const github = new FakeGitHub();
  await github.createBranch("b", "main");
  const pr = github.openPullRequest({ title: "t", body: "", branch: "b", files: ["x.ts"] });
  await github.closePullRequest(pr);
  await github.closePullRequest(pr);
  assert.equal(github.pulls.get(pr)!.state, "closed");
  assert.deepEqual(github.closedPullRequests, [pr]);
  await github.deleteBranch("b");
  await github.deleteBranch("b");
  assert.deepEqual(github.deletedBranches, ["b"]);
});

test("a PR merged directly on GitHub moves its mission along; a closed one asks what to do", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const a = await harness.request(project, "Add keyboard shortcuts to the notes list");
  const b = await harness.request(project, "Show a word count on each note");
  const missionA = await mission(harness, project, a);
  const missionB = await mission(harness, project, b);

  const prA = github.openPullRequest({ title: "Shortcuts", body: `Kairen-Mission: ${missionA.id}`, branch: "feature/shortcuts", files: ["src/a.ts"], checks: "pending" });
  const prB = github.openPullRequest({ title: "Word count", body: `Kairen-Mission: ${missionB.id}`, branch: "feature/count", files: ["src/b.ts"] });
  await harness.settle(project);
  assert.equal((await mission(harness, project, a)).waiting?.message, `Waiting for CI on PR #${prA}`);

  await github.mergePullRequest(prA);
  github.pulls.get(prB)!.state = "closed";
  await harness.settle(project);
  assert.equal((await mission(harness, project, a)).status, "ready_for_release");
  const blocked = await mission(harness, project, b);
  assert.equal(blocked.status, "blocked");
  const decision = (await openDecisions(harness, project)).find((entry) => entry.kind === "pull_request_closed")!;
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "retry" });
  const restarted = await mission(harness, project, b);
  assert.equal(restarted.status, "in_progress");
  assert.equal(restarted.pullRequest, undefined);
  await harness.settle(project);
  assert.match(github.comments.at(-1)!.body, /^@claude Please implement \*\*Kairen Mission #2/);
});

test("the merge queue enforces its order and revalidates a PR whose files changed underneath it", async () => {
  const github = new FakeGitHub();
  github.paths = ["src/", "src/navigation/", "src/navigation/menu.tsx", "src/settings/"];
  // A second per reading of the clock: a revalidation stamped in the same millisecond as the merge before it would read as validated before that merge.
  let nowMs = Date.parse("2026-09-01T12:00:00.000Z");
  const harness = createHarness({ github, now: () => new Date((nowMs += 1000)) });
  const project = await harness.createProject({ name: "Flip Lab", slug: "flip-lab" }, simulationTeam());
  project.settings.maxParallelDevelopment = 3;
  const nav = await harness.request(project, "Simplify the mobile navigation menu");
  const settings = await harness.request(project, "Clean up the settings screen copy");
  const navMission = await mission(harness, project, nav);
  const settingsMission = await mission(harness, project, settings);
  assert.equal(navMission.status, "ready_to_merge");
  assert.equal(settingsMission.status, "ready_to_merge");

  // Only the head of the sequence may merge.
  const plan = await harness.orchestrator.mergePlan(project);
  const [head, next] = plan.steps;
  const refused = await harness.service.executeMerge(OWNER, project.slug, next.missionId);
  assert.equal(refused.result.ok, false);
  assert.match(refused.result.message, new RegExp(`Merge PR #${head.prNumber} first`));

  // A PR that shares files with one merged after it was validated is updated and revalidated first.
  const other = next.missionId === navMission.id ? navMission : settingsMission;
  await harness.store.updateMission({ ...(await harness.store.getMission(other.id))!, pullRequest: { ...other.pullRequest!, files: [...other.pullRequest!.files, "src/shared/theme.ts"] } });
  const headMission = (await harness.store.getMission(head.missionId))!;
  await harness.store.updateMission({ ...headMission, pullRequest: { ...headMission.pullRequest!, files: [...headMission.pullRequest!.files, "src/shared/theme.ts"] } });
  assert.equal((await harness.service.executeMerge(OWNER, project.slug, head.missionId)).result.ok, true);

  const [updateStep] = (await harness.orchestrator.mergePlan(project)).steps;
  assert.equal(updateStep.kind, "update_then_merge");
  assert.match(updateStep.reasons[0], /merged after it was validated/);
  const updated = await harness.service.executeMerge(OWNER, project.slug, updateStep.missionId);
  assert.equal(updated.result.ok, true);
  assert.equal((await harness.store.getMission(updateStep.missionId))?.status, "testing");
  await harness.settle(project);
  const [finalStep] = (await harness.orchestrator.mergePlan(project)).steps;
  assert.equal(finalStep.kind, "merge");
  assert.equal((await harness.service.executeMerge(OWNER, project.slug, finalStep.missionId)).result.ok, true);
});

test("an unavailable agent blocks with a decision instead of being silently replaced", async () => {
  const harness = createHarness();
  const created = await harness.createProject();
  await assert.rejects(harness.service.updateTeam(OWNER, simulationTeam({ product_owner: "claude" })), /Product Owner: Claude is unavailable — Set ANTHROPIC_API_KEY/);
  // The deployment lost its model key after the team was chosen.
  await harness.store.saveOwnerTeam({ ...(await harness.store.getOwnerTeam(OWNER))!, team: simulationTeam({ product_owner: "claude" }) });
  const project = (await harness.store.getProject(created.id))!;
  const number = await harness.request(project, "Add dark mode that follows the system setting");
  const current = await mission(harness, project, number);
  assert.equal(current.status, "blocked");
  assert.equal(current.blocker?.kind, "failure");
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "agent_failure");
  assert.match(decision.context ?? "", /Claude is unavailable: Set ANTHROPIC_API_KEY/);

  await harness.service.updateTeam(OWNER, simulationTeam());
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "retry" });
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).status, "ready_to_merge");
});

test("a new project stores no team of its own: it reads its owner's, the default team until the owner saves one", async () => {
  const harness = createHarness();
  const project = await harness.service.createProject(OWNER, { name: "Snapnotes", description: "", brief: "" });
  const stored = (harness.store as unknown as { projects: Map<string, Project> }).projects.get(project.id)!;
  assert.deepEqual(stored.team, []);
  const initial = await harness.service.ownerTeam(OWNER);
  assert.deepEqual(initial.team, defaultTeam(harness.agents.agents(OWNER)));
  assert.deepEqual(project.team, initial.team);

  const saved = await harness.service.updateTeam(OWNER, simulationTeam({ developer: "simulation" }));
  assert.equal(saved.revision, initial.revision + 1);
  assert.deepEqual((await harness.store.getProjectBySlug(OWNER, "snapnotes"))?.team, saved.team);
  assert.deepEqual((harness.store as unknown as { projects: Map<string, Project> }).projects.get(project.id)!.team, []);
});

test("on a project without a repository, the owner's coding-agent Developer halts the mission on an agent_failure decision instead of being replaced", async () => {
  // GitHub is configured, so the owner's team may seat Claude Code; this project has no repository for it.
  const harness = createHarness({ github: new FakeGitHub() });
  const project = await harness.createProject({ repository: "", defaultBranch: "" }, simulationTeam({ developer: "claude-code" }));
  assert.equal(project.repository, undefined);
  assert.equal((await harness.store.getProject(project.id))?.team.find((seat) => seat.role === "developer")?.agentId, "claude-code");

  const number = await harness.request(project, "Add dark mode that follows the system setting");
  const current = await mission(harness, project, number);
  assert.equal(current.status, "blocked");
  assert.equal(current.blocker?.kind, "failure");
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "agent_failure");
  assert.match(decision.context ?? "", /Claude Code is unavailable: Connect the project to a GitHub repository/);
  const developerRuns = (await harness.store.listRuns(project.id)).filter((run) => run.role === "developer");
  assert.deepEqual(developerRuns.filter((run) => run.agentId !== "claude-code"), [], "no other agent stood in for the Developer");
});

test("repeated failures stop at the correction limit and ask the human", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 1 });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"], checks: "failing" });
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).corrections, 1);
  github.pushCommits(pr);
  await harness.settle(project);
  const blocked = await mission(harness, project, number);
  assert.equal(blocked.status, "blocked");
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "correction_limit");
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "retry" });
  const resumed = await mission(harness, project, number);
  assert.equal(resumed.status, "in_progress");
  assert.equal(resumed.corrections, 2);
  assert.equal(resumed.correctionAllowance, 1);
});

async function blockedAtCorrectionLimit() {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 1 });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"], checks: "failing" });
  await harness.settle(project);
  github.pushCommits(pr);
  await harness.settle(project);
  const blocked = await mission(harness, project, number);
  assert.equal(blocked.status, "blocked");
  const calls: number[] = [];
  const getPullRequest = github.getPullRequest.bind(github);
  github.getPullRequest = async (n: number) => {
    calls.push(n);
    return getPullRequest(n);
  };
  const sync = async () => harness.orchestrator.syncProject((await harness.store.getProject(project.id))!, true);
  const messages = async () => (await harness.store.listActivity([project.id], { missionId: blocked.id })).map((entry) => entry.message);
  return { github, harness, project, number, pr, blocked, calls, sync, messages };
}

test("a mission blocked at the correction limit is synced and picks up a PR merged by hand", async () => {
  const { github, harness, project, number, pr, blocked, calls, sync } = await blockedAtCorrectionLimit();
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "correction_limit");
  assert.match(decision.question + (decision.context ?? ""), /merge PR #\d+ on GitHub/);
  assert.ok(blocked.blocker && isInDevelopment(blocked.blocker.resumeStatus));

  await sync();
  assert.ok(calls.includes(pr), "the PR of the blocked mission is read from GitHub");
  assert.equal((await mission(harness, project, number)).status, "blocked");
  assert.equal((await harness.store.getDecision(decision.id))?.status, "open");

  github.setChecks(pr, "passing");
  assert.equal((await github.mergePullRequest(pr)).merged, true);
  await sync();
  const merged = await mission(harness, project, number);
  assert.equal(merged.status, "merged");
  const resolved = await harness.store.getDecision(decision.id);
  assert.equal(resolved?.status, "resolved");
  assert.equal(resolved?.answer?.text, "PR merged on GitHub");
  const entry = (await harness.store.listActivity([project.id], { missionId: blocked.id })).find((item) => item.message === `PR #${pr} was merged on GitHub`);
  assert.equal(entry?.tone, "success");
});

test("a pull request merged before any sync saw it open still moves its mission on; a closed one is never attached", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "" });
  const number = await harness.request(project, "Sync notes across devices");
  await harness.settle(project);
  const waiting = await mission(harness, project, number);
  assert.equal(waiting.status, "in_progress");
  assert.equal(waiting.pullRequest, undefined);
  const sync = async () => harness.orchestrator.syncProject((await harness.store.getProject(project.id))!, true);

  // An earlier pull request closed without merging is not this mission's work.
  const closed = github.openPullRequest({ title: "Sync (abandoned)", body: `Kairen-Mission: ${waiting.id}`, branch: "old", files: ["src/sync.ts"] });
  github.pulls.get(closed)!.state = "closed";
  await sync();
  assert.equal((await mission(harness, project, number)).pullRequest, undefined);

  // Opened and merged by hand between two syncs: never seen open.
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${waiting.id}`, branch: "b", files: ["src/sync.ts"] });
  assert.equal((await github.mergePullRequest(pr)).merged, true);
  await sync();
  const merged = await mission(harness, project, number);
  assert.equal(merged.status, "merged");
  assert.equal(merged.pullRequest?.number, pr);
  const entry = (await harness.store.listActivity([project.id], { missionId: merged.id })).find((item) => item.message === `PR #${pr} was merged on GitHub`);
  assert.equal(entry?.tone, "success");
});

test("a blocked mission whose PR is still open stays blocked and records nothing", async () => {
  const { harness, project, number, blocked, calls, sync, messages } = await blockedAtCorrectionLimit();
  const before = await messages();
  await sync();
  assert.ok(calls.length > 0);
  const after = await mission(harness, project, number);
  assert.equal(after.status, "blocked");
  assert.equal(after.blocker?.decisionId, blocked.blocker?.decisionId);
  assert.equal((await openDecisions(harness, project)).length, 1);
  assert.deepEqual(await messages(), before);
});

test("a mission blocked outside development is not read from GitHub", async () => {
  const { harness, project, number, blocked, calls, sync } = await blockedAtCorrectionLimit();
  await harness.store.updateMission({ ...blocked, blocker: { ...blocked.blocker!, resumeStatus: "refining" } });
  await sync();
  assert.deepEqual(calls, []);
  assert.equal((await mission(harness, project, number)).status, "blocked");
});

/** QA fails every round; `findings(round)` says with what. The developer pushes after each round. */
async function driftHarness(findings: (round: number) => string[]) {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  let rounds = 0;
  const provider: AgentProvider = {
    ...simulation,
    async validate() {
      rounds += 1;
      return { verdict: "fail", summary: `Round ${rounds} failed.`, findings: findings(rounds), notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 5 });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"] });
  await harness.settle(project);
  for (let round = 1; round < REVIEW_DRIFT_ROUNDS; round += 1) {
    assert.equal((await mission(harness, project, number)).corrections, round);
    github.pushCommits(pr);
    await harness.settle(project);
  }
  return { github, harness, project, number, pr };
}

test("a drifting review blocks before the correction limit and can be accepted as it is", async () => {
  const { harness, project, number, pr, github } = await driftHarness((round) => [`[AC1] problem ${round}`]);
  const blocked = await mission(harness, project, number);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.corrections, REVIEW_DRIFT_ROUNDS - 1, "the drifting round is not granted");
  assert.equal(blocked.blocker?.message, "Drifting review");
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "correction_limit");
  assert.match(decision.question, new RegExp(`QA found different problems on each of the last ${REVIEW_DRIFT_ROUNDS} rounds`));
  assert.match(decision.context ?? "", /The review is drifting/);
  assert.deepEqual(decision.options.map((option) => option.id), ["retry", "accept", "cancel"]);

  await harness.service.answerDecision(OWNER, decision.id, { optionId: "accept" });
  const accepted = await mission(harness, project, number);
  assert.equal(accepted.status, "ready_to_merge");
  assert.equal(accepted.corrections, REVIEW_DRIFT_ROUNDS - 1);
  assert.equal(accepted.correctionAllowance, undefined);
  assert.equal(accepted.qa?.verdict, "pass");
  assert.match(accepted.qa?.summary ?? "", /\(accepted by you\)$/);
  assert.deepEqual(accepted.feedback, []);
  assert.equal(accepted.pullRequest?.validatedSha, github.pulls.get(pr)!.headSha);
  assert.deepEqual(accepted.history.slice(-2).map((change) => change.event), ["qa_passed", "review_approved"]);
  assert.equal((await harness.store.getDecision(decision.id))?.status, "resolved");
});

test("rounds that repeat at least one finding are not a drifting review", async () => {
  const { harness, project, number } = await driftHarness((round) => ["[AC1] the same problem", `problem ${round}`]);
  const current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.equal(current.corrections, REVIEW_DRIFT_ROUNDS);
  assert.deepEqual(await openDecisions(harness, project), []);
});

test("on green CI, a correction round whose findings cite no acceptance criterion goes to the human", async () => {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const provider: AgentProvider = {
    ...simulation,
    async validate() {
      return { verdict: "fail", summary: "Naming.", findings: ["Rename the helper"], notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 5 });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"] });
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).corrections, 1);
  github.pushCommits(pr);
  await harness.settle(project);
  const blocked = await mission(harness, project, number);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.corrections, 1, "the first round is granted, the uncited second one is not");
  assert.equal(blocked.blocker?.message, "Uncited findings on green CI");
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "correction_limit");
  assert.match(decision.question, /without citing an acceptance criterion/);
  assert.deepEqual(decision.options.map((option) => option.id), ["retry", "accept", "cancel"]);
});

test("a finding citing an acceptance criterion keeps the correction rounds going on green CI", async () => {
  const { harness, project, number } = await driftHarness(() => ["[AC1] The sync button is missing"]);
  const current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.equal(current.corrections, REVIEW_DRIFT_ROUNDS);
});

test("citesAcceptanceCriterion only counts criteria that exist", () => {
  assert.equal(citesAcceptanceCriterion("[AC2] the list is empty", 3), true);
  assert.equal(citesAcceptanceCriterion("breaks criterion 1", 3), true);
  assert.equal(citesAcceptanceCriterion("[AC4] out of range", 3), false);
  assert.equal(citesAcceptanceCriterion("Rename the helper", 3), false);
});

test("accepting at the correction limit from review approves the pull request as it stands", async () => {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const provider: AgentProvider = {
    ...simulation,
    async review() {
      return { verdict: "changes_requested", summary: "Naming.", findings: ["Rename exportAll"], notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 1 });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"] });
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).corrections, 1);
  github.pushCommits(pr);
  await harness.settle(project);
  const blocked = await mission(harness, project, number);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.blocker?.resumeStatus, "review");
  const [decision] = await openDecisions(harness, project);
  assert.deepEqual(decision.options.map((option) => option.id), ["retry", "accept", "cancel"]);
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "accept" });
  const accepted = await mission(harness, project, number);
  assert.equal(accepted.status, "ready_to_merge");
  assert.equal(accepted.review?.verdict, "approve");
  assert.equal(accepted.review?.summary, "Naming. (accepted by you)");
  assert.equal(accepted.qa?.verdict, "pass");
  assert.deepEqual(accepted.history.at(-1)?.event, "review_approved");
});

/** Round 1 sends the failing PR back; the mission is then put back in validation as if the developer had handed the PR in again. */
async function sterileHarness(options: { pushCommits: boolean }) {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 5 });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"], checks: "failing" });
  await harness.settle(project);
  const first = await mission(harness, project, number);
  assert.equal(first.corrections, 1);
  assert.ok(first.lastCorrection?.findings.length);
  await harness.store.updateMission({ ...first, status: "testing", pullRequest: { ...first.pullRequest!, headSha: options.pushCommits ? "changed-sha" : first.pullRequest!.headSha, checks: "failing" }, history: [...first.history, { from: "in_progress", to: "testing", at: first.updatedAt, reason: `PR #${pr} updated` }] });
  return { github, harness, project, number };
}

test("a sterile round raises the correction limit at once, with a refresh_base option that merges the default branch into the base branch", async () => {
  const { github, harness, project, number } = await sterileHarness({ pushCommits: false });
  await harness.orchestrator.advanceMission((await mission(harness, project, number)).id);
  const blocked = await mission(harness, project, number);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.corrections, 1);
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "correction_limit");
  assert.deepEqual(decision.options.map((option) => option.id), ["retry", "cancel", "refresh_base"]);

  await harness.service.answerDecision(OWNER, decision.id, { optionId: "refresh_base" });
  assert.deepEqual(github.branchMerges, [{ base: "main", head: "main" }]);
  const resumed = await mission(harness, project, number);
  assert.equal(resumed.status, "in_progress");
  assert.equal(resumed.corrections, 2);
});

test("correctionHistory records each round in order, is bounded, and survives the block", async () => {
  const { harness, project, number } = await sterileHarness({ pushCommits: true });
  const first = await mission(harness, project, number);
  assert.equal(first.correctionHistory?.length, 1);
  assert.deepEqual(first.correctionHistory?.[0], { ...first.lastCorrection, source: "ci" }, "with what sent it back");
  // Rounds already recorded by earlier rounds are kept, oldest first, and trimmed to the cap.
  const seeded = Array.from({ length: CORRECTION_HISTORY_CAP }, (_, index) => ({ findings: [`old ${index}`], headSha: `sha-${index}` }));
  await harness.store.updateMission({ ...first, correctionHistory: seeded });
  await harness.orchestrator.advanceMission(first.id);
  const second = await mission(harness, project, number);
  assert.equal(second.corrections, 2);
  assert.equal(second.correctionHistory?.length, CORRECTION_HISTORY_CAP);
  assert.deepEqual(second.correctionHistory?.slice(0, -1), seeded.slice(1));
  assert.deepEqual(second.correctionHistory?.at(-1), { ...second.lastCorrection, source: "ci" });
  assert.ok(CORRECTION_HISTORY_CAP >= 3);
});

test("a sterile block keeps and extends correctionHistory", async () => {
  const { harness, project, number } = await sterileHarness({ pushCommits: false });
  await harness.orchestrator.advanceMission((await mission(harness, project, number)).id);
  const blocked = await mission(harness, project, number);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.correctionHistory?.length, 2);
  assert.deepEqual(blocked.correctionHistory?.at(-1), { ...blocked.lastCorrection, source: "ci" });
});

test("reappearedDisputedFindings matches a normalised finding of an earlier round the developer answered", () => {
  const answered = [{ findings: ["[ac1] the export button is missing"], headSha: "a", answer: "It is in src/export.ts." }];
  assert.equal(reappearedDisputedFindings(answered, ["  [AC1]  The export   button is missing "]).length, 1);
  assert.deepEqual(reappearedDisputedFindings(answered, ["[AC1] The export button is missing", "Rename x"]), [{ finding: "[AC1] The export button is missing", answer: "It is in src/export.ts." }]);
  // The same finding in a round the developer did not answer, or a different finding: no reappearance.
  assert.equal(reappearedDisputedFindings([{ findings: ["[ac1] the export button is missing"], headSha: "a" }], ["[AC1] The export button is missing"]).length, 0);
  assert.equal(reappearedDisputedFindings(answered, ["[AC1] The import button is missing"]).length, 0);
  assert.equal(reappearedDisputedFindings([], ["[AC1] The export button is missing"]).length, 0);
});

test("boundedDeveloperAnswer keeps an answer up to DEVELOPER_ANSWER_MAX_CHARS and marks a longer one as truncated", () => {
  const exact = "a".repeat(DEVELOPER_ANSWER_MAX_CHARS);
  assert.equal(boundedDeveloperAnswer(exact), exact);
  const bounded = boundedDeveloperAnswer(`${exact}ZZZ`);
  assert.equal(bounded, `${exact}${DEVELOPER_ANSWER_TRUNCATED}`);
  assert.ok(!bounded.includes("Z"));
});

/** QA and review on a mission sent back once by review; `answer` is what the developer answers to round 1 before pushing again. */
async function disputeHarness(options: { qa?: (round: number) => string[]; review: (round: number) => string[]; answer?: string }) {
  const github = new FakeGitHub();
  const simulation = createSimulationProvider({ delayMs: 0 });
  const reviewInputs: ValidationInput[] = [];
  let qaRounds = 0;
  let reviewRounds = 0;
  const provider: AgentProvider = {
    ...simulation,
    async validate(context, input) {
      qaRounds += 1;
      const findings = options.qa?.(qaRounds) ?? [];
      return findings.length ? { verdict: "fail", summary: "QA failed.", findings, notes: [] } : simulation.validate!(context, input);
    },
    async review(_context, input) {
      reviewRounds += 1;
      reviewInputs.push(input);
      return { verdict: "changes_requested", summary: "Changes.", findings: options.review(reviewRounds), notes: [] };
    },
  };
  const harness = createHarness({ github, providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 5 });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"] });
  await harness.settle(project);
  const first = await mission(harness, project, number);
  assert.equal(first.corrections, 1);
  if (options.answer) await harness.store.updateMission({ ...first, dispatch: { ...first.dispatch!, answer: options.answer } });
  github.pushCommits(pr);
  await harness.settle(project);
  return { github, harness, project, number, reviewInputs };
}

test("review raising again a finding the developer answered opens correction_limit at once, quoting the finding and the answer", async () => {
  const answer = "Already met: the export button is rendered in src/export.ts.";
  const { github, harness, project, number, reviewInputs } = await disputeHarness({ review: () => ["[AC1] The export button is missing"], answer });
  const blocked = await mission(harness, project, number);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.blocker?.message, "Disputed finding raised again");
  assert.equal(blocked.corrections, 1, "no new developer round");
  assert.equal(blocked.pullRequest?.state, "open");
  assert.deepEqual(github.merges, []);
  // The answered round keeps the answer; the round just found has none yet.
  assert.equal(blocked.correctionHistory?.length, 2);
  assert.equal(blocked.correctionHistory?.[0].answer, answer);
  assert.equal(blocked.correctionHistory?.[1].answer, undefined);
  assert.deepEqual(reviewInputs[1].disputed, [{ findings: ["[ac1] the export button is missing"], answer }]);
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "correction_limit");
  assert.match(decision.question, /raised again a finding the developer disputed/);
  assert.deepEqual(decision.options.map((option) => option.id), ["retry", "accept", "cancel"]);
  assert.ok(decision.context?.includes("Finding raised again: [AC1] The export button is missing"));
  assert.ok(decision.context?.includes(`> ${answer}`));
});

test("a long developer answer is kept in correctionHistory up to DEVELOPER_ANSWER_MAX_CHARS, with the truncation marker", async () => {
  const answer = "x".repeat(DEVELOPER_ANSWER_MAX_CHARS + 50);
  const { harness, project, number } = await disputeHarness({ review: () => ["[AC1] The export button is missing"], answer });
  const blocked = await mission(harness, project, number);
  assert.equal(blocked.correctionHistory?.[0].answer, `${"x".repeat(DEVELOPER_ANSWER_MAX_CHARS)}${DEVELOPER_ANSWER_TRUNCATED}`);
});

test("without an answer, or with a new finding, review sends the developer another round", async () => {
  const unanswered = await disputeHarness({ review: () => ["[AC1] The export button is missing"] });
  const repeated = await mission(unanswered.harness, unanswered.project, unanswered.number);
  assert.equal(repeated.status, "in_progress");
  assert.equal(repeated.corrections, 2);
  assert.equal(repeated.correctionHistory?.[0].answer, undefined);
  assert.equal(unanswered.reviewInputs[1].disputed, undefined);
  assert.deepEqual(await openDecisions(unanswered.harness, unanswered.project), []);

  const fresh = await disputeHarness({ review: (round) => [`[AC1] Problem ${round}`], answer: "Fixed in abc123." });
  const next = await mission(fresh.harness, fresh.project, fresh.number);
  assert.equal(next.status, "in_progress");
  assert.equal(next.corrections, 2);
  assert.equal(next.correctionHistory?.[0].answer, "Fixed in abc123.");
  assert.deepEqual(await openDecisions(fresh.harness, fresh.project), []);
});

test("QA failing on a finding the developer answered sends another round, with no early correction_limit", async () => {
  const { harness, project, number } = await disputeHarness({ qa: (round) => (round === 2 ? ["[AC1] The export button is missing"] : []), review: () => ["[AC1] The export button is missing"], answer: "Already met." });
  const next = await mission(harness, project, number);
  assert.equal(next.status, "in_progress");
  assert.equal(next.corrections, 2);
  assert.equal(next.correctionHistory?.[0].answer, "Already met.");
  assert.deepEqual(await openDecisions(harness, project), []);
});

async function dependencyHarness(baseBranch: string | undefined) {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 5 });
  const dependencyNumber = await harness.request(project, "Add a tag filter to the notes list");
  const number = await harness.request(project, "Show tags in the notes editor");
  const dependency = await mission(harness, project, dependencyNumber);
  await harness.store.updateMission({ ...dependency, pullRequest: { ...dependency.pullRequest!, state: "merged", mergeSha: "merge-sha-1" } });
  const current = await mission(harness, project, number);
  const saved = await harness.store.updateMission({ ...current, baseBranch, dependsOn: [dependency.id] });
  const check = () => (harness.orchestrator as unknown as { checkDependenciesOnBase(project: Project, mission: Mission): Promise<void> }).checkDependenciesOnBase(project, saved);
  const attentions = async () => (await harness.store.listActivity([project.id], { missionId: saved.id })).filter((entry) => entry.tone === "attention").map((entry) => entry.message);
  return { github, check, attentions, number, dependencyNumber };
}

test("a dependency merged on main but absent from the base branch is an attention, and main is merged into the base branch once", async () => {
  const { github, check, attentions, number, dependencyNumber } = await dependencyHarness("feature/x");
  await check();
  assert.deepEqual(await attentions(), [`Mission #${number} depends on #${dependencyNumber}, merged on main but absent from feature/x`]);
  assert.deepEqual(github.branchMerges, [{ base: "feature/x", head: "main" }]);
});

test("a dependency already on the base branch triggers no merge", async () => {
  const { github, check, attentions } = await dependencyHarness("feature/x");
  github.branchShas.set("feature/x", new Set(["merge-sha-1"]));
  await check();
  assert.deepEqual(await attentions(), []);
  assert.deepEqual(github.branchMerges, []);
});

test("a mission based on the default branch triggers no dependency check and no merge", async () => {
  const { github, check, attentions } = await dependencyHarness(undefined);
  let checks = 0;
  github.branchContains = async () => (checks++, false);
  await check();
  assert.equal(checks, 0);
  assert.deepEqual(await attentions(), []);
  assert.deepEqual(github.branchMerges, []);
});

test("a round that changed the head SHA is not sterile even when the findings repeat", async () => {
  const { harness, project, number } = await sterileHarness({ pushCommits: true });
  await harness.orchestrator.advanceMission((await mission(harness, project, number)).id);
  const next = await mission(harness, project, number);
  assert.notEqual(next.status, "blocked");
  assert.equal(next.corrections, 2);
  assert.deepEqual(await openDecisions(harness, project), []);
});

test("concurrent invocations never run the same agent twice", async () => {
  const harness = createHarness({ simulationDelayMs: 30 });
  const project = await harness.createProject();
  const { result } = await harness.service.submitRequest(OWNER, project.slug, "Add tags to notes");
  assert.equal(result.kind, "mission");
  const id = result.kind === "mission" ? result.mission.id : "";
  await Promise.all([harness.orchestrator.advanceMission(id), harness.orchestrator.advanceMission(id), harness.orchestrator.advanceMission(id)]);
  await harness.settle(project);
  const runs = await harness.store.listRuns(project.id, { missionId: id });
  const perRole = new Map<string, number>();
  for (const run of runs) perRole.set(run.role, (perRole.get(run.role) ?? 0) + 1);
  for (const role of ["product_owner", "developer", "qa", "code_review"]) assert.equal(perRole.get(role), 1, role);
});

test("projects are only reachable by their owner", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await assert.rejects(harness.service.workspace("someone-else", project.slug), /Project not found/);
  const number = await harness.request(project, "Fix it");
  const [decision] = await openDecisions(harness, project);
  await assert.rejects(harness.service.answerDecision("someone-else", decision.id, { text: "x" }), /Decision not found/);
  await assert.rejects(harness.service.missionView("someone-else", project.slug, number), /Project not found/);
  await assert.rejects(harness.service.createProject(OWNER, { name: "Snapnotes", description: "", brief: "" }), /already have a project at this address/);
});

test("the developer brief lists dependencies, warning when one is merged outside the base branch", () => {
  const spec = { summary: "Do it.", acceptanceCriteria: ["Done"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] };
  const dependency = (id: string, number: number, title: string, base?: string): Mission =>
    ({ id, number, title, baseBranch: base, dependsOn: [], pullRequest: { number: number + 1000, state: "merged" } }) as unknown as Mission;
  const project = { repository: { defaultBranch: "main" } } as Pick<Project, "repository">;
  const mission = { id: "m", number: 5, title: "T", request: "R", spec, dependsOn: ["a", "b"], baseBranch: "feature/x" } as unknown as Mission;
  const all = [dependency("a", 99, "First", "feature/x"), dependency("b", 101, "Second")];

  const body = issueBody(mission, briefDependencies(mission, project, all), project);
  assert.match(body, /## Depends on\n- #99 First · PR #1099 · merged into `feature\/x`\n- #101 Second · PR #1101 · merged into `main` — Warning: not yet on feature\/x; merge main into it first\./);
  assert.ok(body.indexOf("## Depends on") < body.indexOf("## Original request"));

  const release = [dependency("c", 102, "Third", "release/1")];
  const other = { ...mission, dependsOn: ["c"] } as Mission;
  assert.match(issueBody(other, briefDependencies(other, project, release), project), /merged into `release\/1` — Warning: not yet on feature\/x; merge main into it first\./);

  const none = { ...mission, dependsOn: [] } as Mission;
  assert.doesNotMatch(issueBody(none, briefDependencies(none, project, all)), /## Depends on/);
});

// ----- automatic unblock on Autopilot (flag unblock-plan, Mission #219) -----

const UNBLOCK_AT = "2026-10-05T10:00:00.000Z";

function rawPlan(action: string, confidence = "high") {
  return {
    rootCause: "The developer stopped one change short.",
    evidence: ["The review names one blocking finding."],
    confidence,
    action,
    rationale: "One targeted round closes it.",
    instructions: action === "another_round" || action === "follow_up_mission" ? "Restrict the note fitting to dark releases." : "",
    questions: action === "needs_human" ? ["Which releases count as dark?"] : [],
  };
}

/** An Autopilot (or other) mission blocked on decision d1, and an Explorer that proposes `plan`. */
async function autoUnblockSetup(options: { plan: ReturnType<typeof rawPlan>; kind?: "correction_limit" | "agent_failure"; track?: Mission["track"]; decision?: Partial<Decision> }) {
  const simulation = createSimulationProvider();
  let explored = 0;
  const harness = createHarness({
    providers: {
      simulation: {
        ...simulation,
        explore: async () => {
          explored += 1;
          return { answer: "Diagnosed.", files: [], title: "Diagnosis", unblockPlan: options.plan };
        },
      },
    },
  });
  const project = await harness.createProject();
  const kind = options.kind ?? "agent_failure";
  const blocked: Mission = {
    ...makeMission(1, { status: "blocked", projectId: project.id, id: "m-blocked", track: "track" in options ? options.track : "autopilot" }),
    blocker: { kind: "decision", message: "Blocked", since: UNBLOCK_AT, resumeStatus: "in_progress", decisionId: "d1" },
  };
  await harness.store.createMission(blocked);
  if (kind === "correction_limit") {
    // Autopilot already gave this mission its one blind extra round: the next correction_limit is left to the diagnosis.
    await harness.store.saveDecision({ id: "d0", projectId: project.id, missionId: blocked.id, kind, question: "Earlier", options: [], allowFreeText: false, status: "resolved", answeredBy: "autopilot", createdAt: UNBLOCK_AT, resolvedAt: UNBLOCK_AT });
  }
  const options_ = kind === "correction_limit" ? ["retry", "refresh_base", "accept", "cancel"] : ["retry", "cancel"];
  const decision: Decision = {
    id: "d1",
    projectId: project.id,
    missionId: blocked.id,
    kind,
    question: "What now?",
    options: options_.map((id) => ({ id, label: id })),
    allowFreeText: true,
    status: "open",
    createdAt: UNBLOCK_AT,
    ...options.decision,
  };
  await harness.store.saveDecision(decision);
  return { harness, project, explored: () => explored };
}

async function withUnblockPlanFlag(value: "true" | "false", run: () => Promise<void>) {
  const previous = process.env.FEATURE_FLAG_UNBLOCK_PLAN;
  process.env.FEATURE_FLAG_UNBLOCK_PLAN = value;
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env.FEATURE_FLAG_UNBLOCK_PLAN;
    else process.env.FEATURE_FLAG_UNBLOCK_PLAN = previous;
  }
}

async function autoUnblocked(harness: Harness, project: Project) {
  return (await harness.store.listActivity([project.id])).filter((activity) => activity.message.startsWith("Automatically unblocked: "));
}

test("an Autopilot mission on agent_failure with a high-confidence retry_agent plan is answered once, and 'Automatically unblocked' is recorded", async () => {
  await withUnblockPlanFlag("true", async () => {
    const { harness, project, explored } = await autoUnblockSetup({ plan: rawPlan("retry_agent") });
    await harness.orchestrator.advanceProject(project.id);
    const decision = await harness.store.getDecision("d1");
    assert.equal(decision?.status, "resolved");
    assert.equal(decision?.answer?.optionId, "retry");
    assert.equal(decision?.answeredBy, "autopilot");
    assert.equal(decision?.autoUnblock?.explorationNumber, 1, "the attempt marker names the diagnosis");
    assert.equal(explored(), 1);
    const activities = await autoUnblocked(harness, project);
    assert.equal(activities.length, 1);
    assert.match(activities[0].message, /agent retried/);
    const [exploration] = await harness.store.listExplorations(project.id);
    assert.equal(exploration.diagnosis?.decisionId, "d1");
    assert.equal(exploration.analysis, undefined, "no deep analysis");
  });
});

test("an Autopilot mission on correction_limit with a high-confidence another_round or refresh_base plan is answered with the plan's option", async () => {
  await withUnblockPlanFlag("true", async () => {
    for (const [action, optionId] of [["another_round", "retry"], ["refresh_base", "refresh_base"]] as const) {
      const { harness, project } = await autoUnblockSetup({ kind: "correction_limit", plan: rawPlan(action) });
      await harness.orchestrator.advanceProject(project.id);
      const decision = await harness.store.getDecision("d1");
      assert.equal(decision?.status, "resolved", action);
      assert.equal(decision?.answer?.optionId, optionId, action);
      if (action === "another_round") assert.equal(decision?.answer?.text, "Restrict the note fitting to dark releases.", "the instructions reach the developer");
      assert.equal((await autoUnblocked(harness, project)).length, 1, action);
    }
  });
});

test("a plan with a confidence other than high leaves the decision open, and the attempt marker blocks a second diagnosis", async () => {
  await withUnblockPlanFlag("true", async () => {
    for (const confidence of ["medium", "low"]) {
      const { harness, project, explored } = await autoUnblockSetup({ plan: rawPlan("retry_agent", confidence) });
      await harness.orchestrator.advanceProject(project.id);
      const decision = await harness.store.getDecision("d1");
      assert.equal(decision?.status, "open", confidence);
      assert.equal(decision?.autoUnblock?.at !== undefined, true, "the first attempt is marked");
      await harness.orchestrator.advanceProject(project.id);
      assert.equal(explored(), 1, "no second automatic attempt on the same decision");
      assert.equal((await harness.store.getDecision("d1"))?.status, "open");
      assert.equal((await autoUnblocked(harness, project)).length, 0);
    }
  });
});

test("a decision already marked by an automatic attempt stays open, even with a high-confidence plan", async () => {
  await withUnblockPlanFlag("true", async () => {
    const { harness, project, explored } = await autoUnblockSetup({ plan: rawPlan("retry_agent"), decision: { autoUnblock: { at: UNBLOCK_AT } } });
    await harness.orchestrator.advanceProject(project.id);
    assert.equal((await harness.store.getDecision("d1"))?.status, "open");
    assert.equal(explored(), 0);
    assert.equal((await harness.store.listExplorations(project.id)).length, 0);
  });
});

test("merge_as_is, cancel, follow_up_mission and needs_human plans are never applied automatically, and no deep analysis is launched", async () => {
  await withUnblockPlanFlag("true", async () => {
    for (const action of ["merge_as_is", "cancel", "follow_up_mission", "needs_human"]) {
      const { harness, project } = await autoUnblockSetup({ kind: "correction_limit", plan: rawPlan(action) });
      await harness.orchestrator.advanceProject(project.id);
      assert.equal((await harness.store.getDecision("d1"))?.status, "open", action);
      assert.equal((await harness.store.getMission("m-blocked"))?.status, "blocked", action);
      assert.equal((await harness.store.listMissions(project.id)).length, 1, `${action}: no mission created`);
      const [exploration] = await harness.store.listExplorations(project.id);
      assert.equal(exploration.analysis, undefined, `${action}: no deep analysis`);
      assert.equal(exploration.draft, undefined, `${action}: no follow-up drafted`);
      assert.equal((await autoUnblocked(harness, project)).length, 0, action);
    }
  });
});

test("Guided and Pair missions are never unblocked without a click, and nothing runs with the flag off", async () => {
  await withUnblockPlanFlag("true", async () => {
    for (const track of [undefined, "pair"] as const) {
      const { harness, project, explored } = await autoUnblockSetup({ plan: rawPlan("retry_agent"), track });
      await harness.orchestrator.advanceProject(project.id);
      assert.equal((await harness.store.getDecision("d1"))?.status, "open", String(track));
      assert.equal(explored(), 0, String(track));
    }
  });
  await withUnblockPlanFlag("false", async () => {
    const { harness, project, explored } = await autoUnblockSetup({ plan: rawPlan("retry_agent") });
    await harness.orchestrator.advanceProject(project.id);
    const decision = await harness.store.getDecision("d1");
    assert.equal(decision?.status, "open");
    assert.equal(decision?.autoUnblock, undefined);
    assert.equal(explored(), 0);
  });
});

const E2E_GRAPH: GitHubFailedCheck = { name: "e2e", conclusion: "failure", url: "https://github.com/acme/snapnotes/runs/1", annotations: ["tests/graph.spec.ts:45: Error: expect(received).toBe(expected)"] };

async function baseRedHarness(prFailures: GitHubFailedCheck[], settings: { defaultTrack?: "autopilot"; repairBaseAutomatically?: boolean } = {}) {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 3, ...settings });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  github.setBranchRun("main", "base-sha-1111111", [{ ...E2E_GRAPH, url: "https://github.com/acme/snapnotes/runs/9" }]);
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"] });
  github.setChecks(pr, "failing", prFailures);
  await harness.settle(project);
  return { github, harness, project, number, id: current.id, pr };
}

test("CI failing only on checks the base branch fails too: the mission waits for the base, with no correction round and no agent run", async () => {
  const { github, harness, project, number, id, pr } = await baseRedHarness([E2E_GRAPH]);
  const waiting = await mission(harness, project, number);
  assert.equal(waiting.status, "testing");
  assert.equal(waiting.corrections, 0);
  assert.equal(waiting.waiting?.reason, "base_red");
  assert.deepEqual(waiting.waiting?.baseRed?.shared, ["e2e (tests/graph.spec.ts:45)"]);
  assert.equal(waiting.waiting?.baseRed?.sha, "base-sha-1111111");
  assert.match(waiting.waiting?.message ?? "", /already red on main \(run on base-sh: https:\/\/github\.com\/acme\/snapnotes\/commit\/base-sha-1111111\): e2e \(tests\/graph\.spec\.ts:45\)/);
  const messages = async () => (await harness.store.listActivity([project.id], { missionId: id })).map((entry) => entry.message);
  assert.equal((await messages()).filter((message) => message.includes("already red on main")).length, 1);
  assert.ok(!(await messages()).some((message) => message.includes("sent back to the developer")));
  // Further passes on the same base run change nothing and run no agent.
  const runs = (await harness.store.listRuns(project.id, { missionId: id })).length;
  await harness.settle(project);
  const still = await mission(harness, project, number);
  assert.equal(still.waiting?.reason, "base_red");
  assert.equal(still.corrections, 0);
  assert.equal((await harness.store.listRuns(project.id, { missionId: id })).length, runs);
  assert.equal((await messages()).filter((message) => message.includes("already red on main")).length, 1);
  // A newer base run that is still red on the same test keeps it waiting.
  github.setBranchRun("main", "base-sha-2222222", [E2E_GRAPH]);
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).corrections, 0);
  // A newer base run without the shared failure: Kairen first merges it into the branch, with no round.
  github.setBranchRun("main", "base-sha-3333333");
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).corrections, 0);
  assert.ok((await messages()).some((message) => message.startsWith("PR #") && message.includes("lacks main base-sh")));
  // Still red with the base merged in: the red CI is the pull request's again.
  github.setChecks(pr, "failing", [E2E_GRAPH]);
  await harness.settle(project);
  const resumed = await mission(harness, project, number);
  assert.equal(resumed.corrections, 1);
  assert.notEqual(resumed.waiting?.reason, "base_red");
  assert.ok((await messages()).some((message) => message.startsWith("main no longer fails e2e (tests/graph.spec.ts:45) (run on base-sh)")));
});

test("CI red on a branch that lacks a green base run: Kairen merges the base in and CI runs again, with no correction round", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 3 });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  github.setBranchRun("main", "base-sha-green");
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"] });
  github.setChecks(pr, "failing", [E2E_GRAPH]);
  const before = github.pulls.get(pr)!.headSha;
  await harness.settle(project);
  const refreshed = await mission(harness, project, number);
  assert.equal(refreshed.corrections, 0);
  assert.notEqual(github.pulls.get(pr)!.headSha, before);
  // CI passes once the base is in: no round was ever opened.
  github.setChecks(pr, "passing");
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).corrections, 0);
});

test("CI red on a branch that already contains the green base run opens a correction round", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 3 });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  github.setBranchRun("main", "base-sha-green");
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"] });
  github.headContains.set(github.pulls.get(pr)!.headSha, new Set(["base-sha-green"]));
  github.setChecks(pr, "failing", [E2E_GRAPH]);
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).corrections, 1);
});

test("a red base with no open repair mission proposes one to the owner, once", async () => {
  const { github, harness, project } = await baseRedHarness([E2E_GRAPH]);
  const proposals = async () => (await harness.store.listDecisions([project.id], {})).filter((decision) => decision.kind === "base_repair");
  const [proposal] = await proposals();
  assert.equal((await proposals()).length, 1);
  assert.equal(proposal.status, "open");
  assert.match(proposal.context ?? "", /e2e \(tests\/graph\.spec\.ts:45\)/);
  // The same red base seen again, or a newer run still red: no second proposal.
  await harness.settle(project);
  github.setBranchRun("main", "base-sha-2222222", [E2E_GRAPH]);
  await harness.settle(project);
  assert.equal((await proposals()).length, 1);
  // Accepted: the repair mission opens, and a further pass proposes nothing while it is open.
  await harness.orchestrator.answerDecision(project, proposal.id, { optionId: "create" }, OWNER);
  const repair = (await harness.store.listMissions(project.id)).find((other) => other.request.startsWith(baseRepairTitle("main")));
  assert.ok(repair);
  await harness.settle(project);
  assert.equal((await proposals()).filter((decision) => decision.status === "open").length, 0);
  assert.equal((await proposals()).length, 1);
});

test("on an Autopilot project a red base opens the repair mission itself, once, with no proposal", async () => {
  const { github, harness, project } = await baseRedHarness([E2E_GRAPH], { defaultTrack: "autopilot" });
  const repairs = async () => (await harness.store.listMissions(project.id)).filter((other) => other.title === baseRepairTitle("main"));
  const proposals = async () => (await harness.store.listDecisions([project.id], {})).filter((decision) => decision.kind === "base_repair");
  const [repair] = await repairs();
  assert.ok(repair);
  assert.equal(repair.type, "bug");
  assert.ok(repair.request.startsWith(baseRepairTitle("main")));
  assert.match(repair.request, /e2e \(tests\/graph\.spec\.ts:45\)/);
  assert.match(repair.request, /commit base-sha-1111111/);
  assert.deepEqual(await proposals(), []);
  // Two more passes over the same red base, then a newer run still red: still the one repair mission.
  await harness.settle(project);
  await harness.settle(project);
  github.setBranchRun("main", "base-sha-2222222", [E2E_GRAPH]);
  await harness.settle(project);
  assert.equal((await repairs()).length, 1);
  assert.deepEqual(await proposals(), []);
});

test("a red base proposes the repair mission when the project does not repair its base automatically", async () => {
  for (const settings of [{ defaultTrack: "autopilot" as const, repairBaseAutomatically: false }, { repairBaseAutomatically: true }]) {
    const { harness, project } = await baseRedHarness([E2E_GRAPH], settings);
    const proposals = (await harness.store.listDecisions([project.id], {})).filter((decision) => decision.kind === "base_repair");
    assert.equal(proposals.length, 1, JSON.stringify(settings));
    assert.equal(proposals[0].status, "open");
    assert.equal((await harness.store.listMissions(project.id)).filter((other) => other.title === baseRepairTitle("main")).length, 0);
  }
});

test("a red base proposes nothing while an open mission already repairs it", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 3 });
  await harness.orchestrator.submitRequest(project, `${baseRepairTitle("main")}\n\nmain is red.`, OWNER, [], { title: baseRepairTitle("main"), type: "bug" });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  github.setBranchRun("main", "base-sha-1111111", [E2E_GRAPH]);
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"] });
  github.setChecks(pr, "failing", [E2E_GRAPH]);
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).waiting?.reason, "base_red");
  assert.equal((await harness.store.listDecisions([project.id], {})).filter((decision) => decision.kind === "base_repair").length, 0);
});

test("CI failing on a check the base branch does not fail still opens a correction round", async () => {
  const { harness, project, number } = await baseRedHarness([E2E_GRAPH, { name: "lint", conclusion: "failure", url: "https://github.com/acme/snapnotes/runs/2", annotations: [] }]);
  const sent = await mission(harness, project, number);
  assert.equal(sent.corrections, 1);
  assert.equal(sent.waiting?.reason === "base_red", false);
});

test("CI failing while the base branch's run cannot be read opens a correction round as before", async () => {
  const github = new FakeGitHub();
  github.branchRunsUnavailable = true;
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  await harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", maxCorrectionRounds: 3 });
  const number = await harness.request(project, "Sync notes across devices");
  const current = await mission(harness, project, number);
  const pr = github.openPullRequest({ title: "Sync", body: `Kairen-Mission: ${current.id}`, branch: "b", files: ["src/sync.ts"] });
  github.setChecks(pr, "failing", [E2E_GRAPH]);
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).corrections, 1);
});

test("CI failing on both a base-shared and a PR-specific check sends only the PR-specific one to the developer and lists the other as already red on base", async () => {
  const lint = { name: "lint", conclusion: "failure", url: "https://github.com/acme/snapnotes/runs/2", annotations: [] };
  const { harness, project, number } = await baseRedHarness([E2E_GRAPH, lint]);
  const sent = await mission(harness, project, number);
  assert.equal(sent.corrections, 1);
  const feedback = sent.qa?.findings ?? [];
  assert.equal(feedback.filter((item) => item.startsWith('Check "')).length, 1);
  assert.ok(feedback.some((item) => item.startsWith('Check "lint"')));
  assert.ok(!feedback.some((item) => item.startsWith('Check "e2e"')));
  assert.match(feedback[0], /Already red on main, not caused by this pull request, do not touch: e2e \(tests\/graph\.spec\.ts:45\)/);
});

test("ciFeedback lists base-shared failures in the report without a finding of their own", () => {
  const shared = { name: "e2e", conclusion: "failure", url: "", annotations: ["tests/a.spec.ts:3: boom"] };
  const own = { name: "lint", conclusion: "failure", url: "", annotations: [] };
  const findings = ciFeedback({ number: 7, behind: false }, "main", [own], [shared]);
  assert.equal(findings.length, 2);
  assert.match(findings[0], /do not touch: e2e \(tests\/a\.spec\.ts:3\)/);
  assert.match(findings[1], /^Check "lint"/);
});

test("QA findings blaming a check or test that is red on the base branch are dropped", () => {
  const base = [{ name: "e2e", conclusion: "failure", url: "", annotations: ["tests/a.spec.ts:3: boom"] }];
  assert.deepEqual(withoutBaseRedFindings(["[AC1] e2e fails", "tests/a.spec.ts:3 broken", "[AC2] button is missing"], base), ["[AC2] button is missing"]);
});

test("findings that claim CI fails are dropped when CI passes on the head, and kept while it is red", () => {
  const findings = ["CI is still failing on PR #164 (verify: e2e/graph.spec.ts)", "[AC2] the linter misses title overlaps", "The checks continue to fail on unrelated e2e specs."];
  assert.deepEqual(withoutStaleCiFindings(findings, "passing"), ["[AC2] the linter misses title overlaps"]);
  assert.deepEqual(withoutStaleCiFindings(findings, "failing"), findings);
  assert.deepEqual(withoutStaleCiFindings(findings, "pending"), findings);
});

// ----- reverting the automatic merge a failed base repair cannot land ---------------------

const VERIFY_FAILED: GitHubFailedCheck = { name: "verify", conclusion: "failure", url: "", annotations: [] };

/** An Autopilot project whose automatic merge of PR #`pr` (Mission #`number`) turned main red: merges are suspended and the repair mission is open. */
async function suspendedAfterAutomaticMerge(settings: Partial<ProjectSettingsInput> = {}, beforeRed?: (harness: Harness, project: Project, missionId: string) => Promise<void>) {
  let now = Date.parse("2026-10-27T10:00:00.000Z");
  const clock = () => new Date(now);
  const github = new FakeGitHub();
  github.now = clock;
  const harness = createHarness({ github, now: clock });
  const created = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const project = await harness.service.updateProject(OWNER, created.slug, { ...created, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", defaultTrack: "autopilot", ...settings });
  const number = await harness.request(project, "Fix the crash when a screenshot is empty");
  const pr = github.openPullRequest({ title: "Fix the crash", body: `Closes #${(await mission(harness, project, number)).issue!.number}`, branch: "fix-empty", files: ["src/fix-empty.ts"] });
  await harness.settle(project);
  assert.deepEqual(github.merges, [pr]);
  await beforeRed?.(harness, project, (await mission(harness, project, number)).id);
  github.setRefChecks(`merge-${pr}`, "failing");
  github.setBranchRun("main", `merge-${pr}`, [VERIFY_FAILED]);
  await harness.settle(project);
  const suspended = (await harness.store.getProject(project.id))?.autopilot?.suspended;
  assert.equal(suspended?.prNumber, pr);
  assert.equal(suspended?.sha, `merge-${pr}`);
  const repair = (await harness.store.listMissions(project.id)).find((other) => other.title === baseRepairTitle("main"))!;
  if (!beforeRed) assert.ok(repair, "the repair mission is open");
  return {
    github,
    harness,
    project,
    number,
    pr,
    repair,
    pass: () => harness.orchestrator.advanceProject(project.id, { forceSync: true }),
    later: (ms: number) => {
      now += ms;
    },
    suspension: async () => (await harness.store.getProject(project.id))?.autopilot?.suspended,
  };
}

test("the revert delay: 2 hours unless the project sets its own", () => {
  const { settings } = makeProject();
  assert.equal(revertDelayMs({ settings }), 2 * 60 * 60_000);
  assert.equal(revertDelayMs({ settings: { ...settings, revertDelayMinutes: 30 } }), 30 * 60_000);
  assert.equal(revertDelayMs({ settings: { ...settings, revertDelayMinutes: -5 } }), 2 * 60 * 60_000);
});

test("a base repair that ends without merging: Kairen reverts its own merge once, merges the revert under the repair's rule, and opens a mission to land the change again", async () => {
  const { github, harness, project, number, pr, repair, pass, suspension } = await suspendedAfterAutomaticMerge();
  // The repair is still under way and main went red just now: no revert yet.
  await pass();
  assert.equal(github.reverts.length, 0);

  await harness.service.cancelMission(OWNER, project.slug, repair.number);
  await pass();
  await pass();
  assert.equal(github.reverts.length, 1, "repeated passes open one revert PR for the suspension");
  const [{ reverted, revert }] = github.reverts;
  assert.equal(reverted, pr);
  assert.equal((await suspension())?.revert?.prNumber, revert);
  assert.match(github.pulls.get(revert)!.title, new RegExp(`Revert PR #${pr} \\(Mission #${number}\\)`));

  // Green on another check only: not the repair's rule, it waits.
  Object.assign(github.pulls.get(revert)!, { checks: "passing", passed: ["lint"] });
  await pass();
  assert.deepEqual(github.merges, [pr]);

  // Green on the check that failed on main: it merges, and a follow-up mission takes the change again.
  github.pulls.get(revert)!.passed = ["lint", "verify"];
  await pass();
  await pass();
  assert.deepEqual(github.merges, [pr, revert]);
  assert.equal(github.reverts.length, 1);
  const followUp = (await suspension())?.revert?.followUp;
  assert.ok(followUp, "a follow-up mission is recorded");
  const relanding = (await harness.store.listMissions(project.id)).filter((other) => other.title.startsWith(`Re-land Mission #${number}`));
  assert.deepEqual(relanding.map((other) => other.number), [followUp.missionNumber]);
  assert.match(relanding[0].request, new RegExp(`PR #${revert} reverted it`));
  assert.match(relanding[0].request, /Fix the crash when a screenshot is empty/);

  // The activity feed links the revert PR, and the follow-up mission.
  const activity = await harness.store.listActivity([project.id]);
  const opened = activity.find((entry) => entry.message.startsWith(`Opened PR #${revert} to revert PR #${pr}`));
  assert.equal(opened?.link?.url, github.pulls.get(revert)!.url);
  const relanded = activity.find((entry) => entry.message.includes(`opened Mission #${followUp.missionNumber} to land Mission #${number} again`));
  assert.equal(relanded?.missionId, followUp.missionId);
  assert.equal(relanded?.missionNumber, followUp.missionNumber);
  assert.deepEqual(relanded?.link, { label: `PR #${revert}`, url: github.pulls.get(revert)!.url });

  // Main goes green: merges resume.
  github.setBranchRun("main", `merge-${revert}`);
  await pass();
  assert.equal(await suspension(), undefined);
});

test("main still red after the revert delay: Kairen reverts its merge even while the repair is under way, once", async () => {
  const { github, pass, later, pr } = await suspendedAfterAutomaticMerge();
  later(2 * 60 * 60_000 - 60_000);
  await pass();
  assert.equal(github.reverts.length, 0, "not before 2 hours");
  later(60_000);
  await pass();
  await pass();
  assert.deepEqual(github.reverts.map((entry) => entry.reverted), [pr]);
});

test("the revert delay follows the project's setting", async () => {
  const { github, pass, later, project, harness } = await suspendedAfterAutomaticMerge({ revertDelayMinutes: 30 });
  assert.equal((await harness.store.getProject(project.id))?.settings.revertDelayMinutes, 30);
  later(30 * 60_000);
  await pass();
  assert.equal(github.reverts.length, 1);
});

test("main green again before the delay: no revert, the suspension lifts", async () => {
  const { github, pass, later, suspension } = await suspendedAfterAutomaticMerge();
  github.setBranchRun("main", "fix-sha");
  later(3 * 60 * 60_000);
  await pass();
  assert.equal(github.reverts.length, 0);
  assert.equal(await suspension(), undefined);
});

test("self-healing opens at most one repair mission and one revert PR per suspension, and counts them on it", async () => {
  const { github, harness, project, repair, pass, suspension } = await suspendedAfterAutomaticMerge();
  assert.equal((await suspension())?.repairMissionCount, 1);
  assert.deepEqual((await suspension())?.repairMission, { missionId: repair.id, missionNumber: repair.number });
  await harness.service.cancelMission(OWNER, project.slug, repair.number);
  await pass();
  await pass();
  assert.equal(github.reverts.length, 1);
  assert.equal((await suspension())?.revertPrCount, 1);
  // Another mission's PR fails only on the check red on main: without the cap, a second repair would open.
  const other = await harness.request(project, "Show the upload progress");
  const pr = github.openPullRequest({ title: "Progress", body: `Closes #${(await mission(harness, project, other)).issue!.number}`, branch: "progress", files: ["src/progress.ts"] });
  github.setChecks(pr, "failing", [VERIFY_FAILED]);
  await harness.settle(project);
  await pass();
  const repairs = (await harness.store.listMissions(project.id)).filter((entry) => entry.title === baseRepairTitle("main"));
  assert.equal(repairs.length, 1, "one repair mission for the suspension");
  assert.equal(github.reverts.length, 1, "one revert PR for the suspension");
  const counts = await suspension();
  assert.equal(counts?.repairMissionCount, 1);
  assert.equal(counts?.revertPrCount, 1);
  // The attention card shows the counts.
  const items = attentionItems({ slug: project.slug, missions: await harness.store.listMissions(project.id), openDecisions: await openDecisions(harness, project), autopilot: (await harness.store.getProject(project.id))?.autopilot });
  const card = items.find((item) => item.decision?.kind === "autopilot_suspended");
  assert.equal(card?.selfHealing?.repairMissionCount, 1);
  assert.equal(card?.selfHealing?.revertPrCount, 1);
  assert.equal(card?.selfHealing?.state, "revert");
  assert.equal(card?.selfHealing?.revertPrNumber, github.reverts[0].revert);
});

test("past the project's cost limit, self-healing opens no repair mission or revert PR, and the suspension says why", async () => {
  const { github, harness, project, pass, later, suspension } = await suspendedAfterAutomaticMerge({ missionCostLimitUsd: 2 }, async (harness, project, missionId) => {
    await harness.store.saveRun({
      id: "run-costly",
      projectId: project.id,
      missionId,
      role: "developer",
      agentId: "claude",
      status: "succeeded",
      activity: "Developing",
      startedAt: "2026-10-27T09:00:00.000Z",
      usage: { calls: 1, inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedCalls: 0, costUsd: 2.5 },
    });
  });
  assert.deepEqual((await harness.store.listMissions(project.id)).filter((entry) => entry.title === baseRepairTitle("main")), []);
  const suspended = await suspension();
  assert.equal(suspended?.repairMissionCount, undefined);
  assert.equal(suspended?.costLimitReached?.limitUsd, 2);
  assert.match(suspended?.reason ?? "", /self-healing stopped: the cost limit of \$2\.00 was exceeded \(\$2\.50 spent/);
  const decision = (await openDecisions(harness, project)).find((entry) => entry.kind === "autopilot_suspended");
  assert.match(decision?.question ?? "", /the cost limit of \$2\.00 was exceeded/);
  later(3 * 60 * 60_000);
  await pass();
  await pass();
  assert.equal(github.reverts.length, 0);
  assert.equal((await suspension())?.revertPrCount, undefined);
  const card = attentionItems({ slug: project.slug, missions: [], openDecisions: await openDecisions(harness, project), autopilot: (await harness.store.getProject(project.id))?.autopilot }).find((item) => item.selfHealing);
  assert.equal(card?.selfHealing?.state, "waiting");
});

test("a commit Kairen did not merge: the attention item names it and its author, Kairen repairs and never reverts it", async () => {
  const { github, harness, project, number, pr, repair, pass, later, suspension } = await suspendedAfterAutomaticMerge();
  github.commitAuthors.set(`merge-${pr}`, "jane-doe");
  const merged = await mission(harness, project, number);
  await harness.store.updateMission({ ...merged, pullRequest: { ...merged.pullRequest!, mergeSha: undefined } });
  // No repair counted yet for this suspension, and the one open is cancelled: the refusal opens the repair itself.
  await harness.service.cancelMission(OWNER, project.slug, repair.number);
  const current = (await harness.store.getProject(project.id))!;
  await harness.store.updateProject({ ...current, autopilot: { ...current.autopilot, suspended: { ...current.autopilot!.suspended!, repairMissionCount: undefined, repairMission: undefined } } });
  later(3 * 60 * 60_000);
  await pass();
  await pass();
  assert.equal(github.reverts.length, 0, "never a revert");
  const [refused] = (await openDecisions(harness, project)).filter((decision) => decision.kind === "revert_refused");
  assert.match(refused.question, new RegExp(`commit ${`merge-${pr}`.slice(0, 7)} by jane-doe`));
  assert.match(refused.context ?? "", new RegExp(`\\(merge-${pr}\\)`));
  assert.deepEqual((await suspension())?.breakingCommit, { sha: `merge-${pr}`, author: "jane-doe" });
  const repairs = (await harness.store.listMissions(project.id)).filter((entry) => entry.title === baseRepairTitle("main") && entry.status !== "cancelled");
  assert.equal(repairs.length, 1, "a repair mission is opened");
  assert.equal((await suspension())?.repairMissionCount, 1);
  assert.equal((await suspension())?.revertPrCount, undefined);
});

test("a commit Kairen's records do not show it merged is never reverted: an attention item asks the human instead, once", async () => {
  const { github, harness, project, number, pass, later, suspension } = await suspendedAfterAutomaticMerge();
  // The stored merge record lost: as for a commit pushed outside Kairen.
  const merged = await mission(harness, project, number);
  await harness.store.updateMission({ ...merged, pullRequest: { ...merged.pullRequest!, mergeSha: undefined } });
  later(2 * 60 * 60_000);
  await pass();
  await pass();
  assert.equal(github.reverts.length, 0);
  const refused = (await openDecisions(harness, project)).filter((decision) => decision.kind === "revert_refused");
  assert.equal(refused.length, 1);
  assert.equal((await suspension())?.revertRefused?.decisionId, refused[0].id);
  assert.ok((await activityMessages(harness, project)).some((message) => message.includes("Kairen did not merge commit")));
  const { result } = await harness.service.answerDecision(OWNER, refused[0].id, { optionId: "ack" });
  assert.equal(result.ok, true);
});
