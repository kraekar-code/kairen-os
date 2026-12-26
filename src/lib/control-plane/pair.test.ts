import assert from "node:assert/strict";
import test from "node:test";
import type { Mission, Project } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { GitHubError } from "./github/port";
import type { ProjectSettingsInput } from "./service";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";

/** The Pair track. */

async function mission(harness: Harness, project: Project, number: number): Promise<Mission> {
  const found = await harness.store.getMissionByNumber(project.id, number);
  assert.ok(found, `Mission #${number} exists`);
  return found;
}

async function saveSettings(harness: Harness, project: Project, changes: Partial<ProjectSettingsInput>): Promise<Project> {
  const current = (await harness.store.getProject(project.id))!;
  const repository = current.repository ? `${current.repository.owner}/${current.repository.name}` : "";
  return harness.service.updateProject(OWNER, current.slug, { ...current, repository, previewUrl: "", productionUrl: "", techStack: "", ...changes });
}

async function pairRequest(harness: Harness, project: Project, text: string): Promise<number> {
  const { result } = await harness.service.submitRequest(OWNER, project.slug, text, [], "pair");
  assert.ok(result.kind === "mission");
  await harness.settle(project);
  return result.mission.number;
}

test("a Pair mission gets its issue with how to deliver, and nothing is dispatched", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await pairRequest(harness, project, "Fix the crash when a screenshot is empty");

  const current = await mission(harness, project, number);
  assert.equal(current.track, "pair");
  assert.equal(current.status, "in_progress");
  assert.equal(current.dispatch?.mode, "human");
  assert.equal(current.waiting?.message, `Waiting for your pull request: build issue #${current.issue!.number} in your Claude Code session`);
  const body = github.issues.get(current.issue!.number)?.body ?? "";
  assert.match(body, /## How to deliver/);
  assert.match(body, new RegExp(`\`Kairen-Mission: ${current.id}\``));
  assert.doesNotMatch(body, /@claude|@codex/);
  // No hand-over: no comment on the issue, no developer run.
  assert.deepEqual(github.comments, []);
  assert.deepEqual((await harness.store.listRuns(project.id, { missionId: current.id })).filter((run) => run.role === "developer"), []);
});

test("the human's pull request is attached from any branch, gated on CI only, and never merged by Kairen", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const created = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  // Even under the automatic merge policy, a Pair mission is the human's to merge.
  const project = await saveSettings(harness, created, { mergePolicy: "auto" });
  const number = await pairRequest(harness, project, "Fix the crash when a screenshot is empty");
  const issue = (await mission(harness, project, number)).issue!.number;

  const pr = github.openPullRequest({ title: "Fix the empty screenshot crash", body: `Closes #${issue}`, branch: "claude/fix-empty-x1y2", files: ["src/upload.ts"], checks: "pending" });
  await harness.settle(project);
  let current = await mission(harness, project, number);
  assert.equal(current.pullRequest?.number, pr);
  assert.equal(current.status, "testing");
  assert.equal(current.waiting?.message, `Waiting for CI on PR #${pr}`);

  // Red CI: the human is told, no correction round is sent.
  github.setChecks(pr, "failing");
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(current.status, "testing");
  assert.equal(current.corrections, 0);
  assert.equal(current.waiting?.message, `CI is failing on PR #${pr}: fix it in your session`);
  assert.deepEqual(github.comments, []);

  // Green: validated, out of the merge queue, waiting for the human's merge.
  github.pushCommits(pr);
  github.setChecks(pr, "passing");
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(current.status, "ready_to_merge");
  assert.equal(current.pullRequest?.validatedSha, current.pullRequest?.headSha);
  assert.equal(current.qa, undefined);
  assert.equal(current.review, undefined);
  assert.equal(current.waiting?.message, `Validated by CI — merge PR #${pr} on GitHub when you are happy with it`);
  assert.deepEqual((await harness.orchestrator.mergePlan(project)).steps, []);
  assert.deepEqual(github.merges, []);

  // Merged on GitHub: Kairen records it.
  await github.mergePullRequest(pr);
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.ok(["merged", "ready_for_release"].includes(current.status), current.status);
});

test("a Pair pull request without any CI is validated after a while", async () => {
  let time = Date.parse("2026-09-29T10:00:00.000Z");
  const github = new FakeGitHub();
  const harness = createHarness({ github, now: () => new Date(time) });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await pairRequest(harness, project, "Fix the crash when a screenshot is empty");
  const issue = (await mission(harness, project, number)).issue!.number;
  github.openPullRequest({ title: "Fix", body: `Closes #${issue}`, branch: "fix", files: ["src/upload.ts"], checks: "none" });
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).status, "testing");
  time += 11 * 60_000;
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).status, "ready_to_merge");
});

test("a Pair mission starts at once: it neither waits for capacity nor takes a developer's place", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const created = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const project = await saveSettings(harness, created, { maxParallelDevelopment: 1 });
  const first = await harness.request(project, "Fix the crash when a screenshot is empty");
  assert.equal((await mission(harness, project, first)).status, "in_progress");
  const pair = await pairRequest(harness, project, "Add a footer with the version number");
  assert.equal((await mission(harness, project, pair)).status, "in_progress");
  // With the Pair mission in development, Kairen's own developer still has its one place.
  const second = await harness.request(project, "Show the upload date on each note");
  assert.equal((await mission(harness, project, second)).waiting?.reason, "capacity");
  const busy = (await mission(harness, project, second)).waiting?.relatedMissionIds ?? [];
  assert.ok(!busy.includes((await mission(harness, project, pair)).id));
});

test("a Pair mission whose issue cannot be written waits on a decision instead of going on without one", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const createIssue = github.createIssue.bind(github);
  github.createIssue = async () => {
    throw new GitHubError("GitHub POST /issues failed: 410 Issues are disabled for this repository", 410);
  };
  const number = await pairRequest(harness, project, "Fix the crash when a screenshot is empty");
  let current = await mission(harness, project, number);
  assert.equal(current.status, "blocked");
  const [decision] = await harness.store.listDecisions([project.id], { status: "open" });
  assert.equal(decision.kind, "agent_failure");
  assert.match(decision.context ?? "", /the GitHub issue could not be written/);

  github.createIssue = createIssue;
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "retry" });
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.ok(current.issue);
});
