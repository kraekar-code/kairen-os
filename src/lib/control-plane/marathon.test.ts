import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import { createLanguageModelProvider } from "./agents/language-model";
import { marathonInstructions } from "./agents/github-coding-agent";
import { launchRefusal, lineDiff, MARATHON_MAX_TURNS, overTimeBudget, MARATHON_SECTIONS, marathonPaths, marathonSpec, normalizeSections, normalizeSettings, progressDone, renderBrief } from "./domain/marathon";
import { modeChangeRefusal } from "./autopilot";
import { FakeGitHub } from "./github/fake";
import { RestGitHubClient } from "./github/rest-client";
import { ValidationError } from "./service";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";
import { makeMission, makeProject, makePullRequest } from "./testing";
import { planMerges } from "./domain/merge-planner";
import type { Mission, Project } from "./domain/types";

// Off by default in the public copy (`oss/overrides/feature-flags/`).
process.env.FEATURE_FLAG_MARATHON = "true";

const SECTIONS = [
  { key: "vision", body: "A notes app for students.\n\nOffline first." },
  { key: "milestones", body: "### 1. Skeleton\n- Verify: `npm test`" },
  { key: "definition_of_done", body: "- The home page answers 200\n- [ ] `npm test` exits 0" },
  { key: "out_of_scope", body: "- Payments" },
  { key: "unknown", body: "dropped" },
];

test("a brief keeps its sections in order, refuses to launch without vision, milestones or definition of done, and renders as BRIEF.md", () => {
  const sections = normalizeSections(SECTIONS);
  assert.deepEqual(sections.map((section) => section.key), MARATHON_SECTIONS.map((section) => section.key), "every section once, in the fixed order; an unknown one is dropped");
  assert.equal(sections.find((section) => section.key === "risks")?.body, "");
  assert.equal(launchRefusal({ sections }), undefined);
  assert.match(launchRefusal({ sections: normalizeSections([{ key: "vision", body: "x" }]) }) ?? "", /needs milestones, definition of done/);

  const brief = renderBrief({ number: 4, title: "Notes" }, { sections });
  assert.match(brief, /^# Marathon brief: Notes\n\n_Agreed in Kairen Exploration #4\._\n\n## Vision\n\nA notes app/);
  assert.doesNotMatch(brief, /## Risks/, "an empty section is left out");

  const spec = marathonSpec({ sections }, "Notes");
  assert.equal(spec.summary, "A notes app for students.");
  assert.deepEqual(spec.acceptanceCriteria, ["The home page answers 200", "`npm test` exits 0"]);
  assert.deepEqual(spec.outOfScope, ["Payments"]);
  assert.equal(spec.size, "large");
});

test("the launch settings stay within bounds and PROGRESS.md is done only on its status line", () => {
  assert.deepEqual(normalizeSettings({ model: "claude-opus-5-5", maxTurns: 999, continuations: -2, maxMinutes: 5, maxHours: 500 }, () => true), { model: "claude-opus-5-5", maxTurns: MARATHON_MAX_TURNS, continuations: 0, maxMinutes: 10, maxHours: 72 });
  assert.deepEqual(normalizeSettings({ model: "not a model", maxMinutes: 400 }, () => false), { maxTurns: 200, continuations: 3, maxHours: 24 }, "the runner's own 150 minutes need no input");
  const started = { start: { at: "2026-10-09T00:00:00.000Z" }, settings: { maxTurns: 200, continuations: 3, maxHours: 2 } };
  assert.equal(overTimeBudget(started, "2026-10-09T01:59:00.000Z"), false);
  assert.equal(overTimeBudget(started, "2026-10-09T02:00:00.000Z"), true);
  assert.equal(overTimeBudget({ settings: started.settings }, "2026-10-12T00:00:00.000Z"), false, "not started: no budget spent");
  assert.equal(progressDone("## Left\n- nothing\n\nStatus: done"), true);
  assert.equal(progressDone("**Status:** done"), true);
  assert.equal(progressDone("Status: in progress\nDone so far: milestone 1"), false);
  assert.equal(progressDone(undefined), false);
});

test("a marathon's run is told to read the brief, keep PLAN and PROGRESS, and a continuation merges the base branch first", () => {
  const input = {
    mission: { id: "m1", number: 12, title: "Notes app", request: "", type: "feature" as const, corrections: 0 },
    spec: marathonSpec({ sections: normalizeSections(SECTIONS) }, "Notes app"),
    branch: "kairen/marathon-12-notes-app",
    feedback: [],
    issueNumber: 3,
    marathon: { paths: marathonPaths(12), maxTurns: 200 },
  };
  const first = marathonInstructions("Claude Code:", input, "main", input.branch);
  assert.match(first, /^Claude Code: Build the marathon \*\*Kairen Mission #12: Notes app\*\*/);
  assert.match(first, /docs\/marathon\/12\/BRIEF\.md/);
  assert.match(first, /docs\/marathon\/12\/PLAN\.md/);
  assert.match(first, /`Status: done`/);
  assert.match(first, /opens or updates the pull request against `main` itself/);
  const next = marathonInstructions("Claude Code:", { ...input, marathon: { ...input.marathon, continuation: { number: 2, of: 3 } } }, "main", input.branch);
  assert.match(next, /continuation 2 of at most 3/);
  assert.match(next, /Merge `main` into this branch first/);
});

async function exploredProject(harness: Harness, team = simulationTeam()): Promise<Project> {
  const project = await harness.createProject({}, team);
  await harness.service.startExploration(OWNER, project.slug, "A notes app for students, offline first");
  await harness.service.answerExploration(OWNER, project.slug, 1);
  return project;
}

test("in an exploration: the brief is written, edited, revised and challenged; redrafting keeps the owner's sections", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await harness.service.startExploration(OWNER, project.slug, "A notes app");
  await assert.rejects(harness.service.draftMarathonBrief(OWNER, project.slug, 1), ValidationError, "not before the first answer");
  await harness.service.answerExploration(OWNER, project.slug, 1);

  const { exploration: drafted } = await harness.service.draftMarathonBrief(OWNER, project.slug, 1);
  assert.equal(drafted.marathon?.sections.length, MARATHON_SECTIONS.length);
  assert.match(drafted.marathon!.sections[0].body, /^Simulated brief for: A notes app/);

  await harness.service.saveMarathonSection(OWNER, project.slug, 1, "risks", "- The sync engine");
  const scopeBefore = drafted.marathon!.sections.find((section) => section.key === "scope")!.body;
  const { exploration: proposed } = await harness.service.reviseMarathonSection(OWNER, project.slug, 1, "scope", "Add offline sync");
  assert.equal(proposed.marathon!.sections.find((section) => section.key === "scope")!.body, scopeBefore, "a revision is proposed, not applied");
  assert.deepEqual([proposed.marathon?.revision?.key, proposed.marathon?.revision?.instruction], ["scope", "Add offline sync"]);
  assert.match(proposed.marathon!.revision!.body, /Simulated revision: Add offline sync$/);
  await assert.rejects(harness.service.acceptMarathonRevision(OWNER, project.slug, 1, "risks"), /No revision is proposed for this section/);
  const { exploration: revised } = await harness.service.acceptMarathonRevision(OWNER, project.slug, 1, "scope");
  assert.match(revised.marathon!.sections.find((section) => section.key === "scope")!.body, /Simulated revision: Add offline sync$/);
  assert.equal(revised.marathon?.revision, undefined);

  // Discarded, the section stays; saved by hand, a revision of it is dropped.
  await harness.service.reviseMarathonSection(OWNER, project.slug, 1, "vision", "Shorter");
  const { exploration: discarded } = await harness.service.discardMarathonRevision(OWNER, project.slug, 1);
  assert.equal(discarded.marathon?.revision, undefined);
  assert.match(discarded.marathon!.sections[0].body, /^Simulated brief for/);
  await harness.service.reviseMarathonSection(OWNER, project.slug, 1, "vision", "Shorter");
  const { exploration: overwritten } = await harness.service.saveMarathonSection(OWNER, project.slug, 1, "vision", "A notes app.");
  assert.equal(overwritten.marathon?.revision, undefined);
  await assert.rejects(harness.service.saveMarathonSection(OWNER, project.slug, 1, "nope", "x"), /No section/);

  const { exploration: redrafted } = await harness.service.draftMarathonBrief(OWNER, project.slug, 1);
  const byKey = new Map(redrafted.marathon!.sections.map((section) => [section.key, section]));
  assert.deepEqual([byKey.get("risks")?.body, byKey.get("risks")?.edited], ["- The sync engine", true], "an edited section survives a redraft");
  assert.match(byKey.get("scope")!.body, /Simulated revision/, "so does a revised one");

  await harness.service.saveMarathonSection(OWNER, project.slug, 1, "conventions", "");
  const { exploration: challenged } = await harness.service.challengeMarathonBrief(OWNER, project.slug, 1);
  assert.deepEqual(challenged.marathon?.challenge?.findings, ["Simulated finding: the Conventions section is empty."]);
});

test("launching a marathon creates one mission with the brief and its own specification, no Product Owner, and a second click starts nothing", async () => {
  const harness = createHarness();
  const project = await exploredProject(harness);
  await assert.rejects(harness.service.launchMarathon(OWNER, project.slug, 1, {}), /Write the marathon brief first/);
  await harness.service.draftMarathonBrief(OWNER, project.slug, 1);

  const { exploration, mission } = await harness.service.launchMarathon(OWNER, project.slug, 1, { model: "claude-opus-5-5", maxTurns: 150, continuations: 2 });
  assert.ok(mission);
  assert.equal(exploration.status, "converted");
  assert.deepEqual(exploration.marathon?.mission, { id: mission.id, number: mission.number });
  assert.deepEqual(mission.marathon?.settings, { model: "claude-opus-5-5", maxTurns: 150, continuations: 2, maxHours: 24 });
  assert.match(mission.marathon!.brief, /^# Marathon brief/);
  assert.equal(mission.spec?.size, "large");
  assert.equal(mission.track, undefined, "merged as a guided mission, whatever the project's default mode");

  const again = await harness.service.launchMarathon(OWNER, project.slug, 1, {});
  assert.equal(again.mission, undefined);
  assert.equal((await harness.store.listMissions(project.id)).length, 1);

  await harness.settle(project);
  const runs = await harness.store.listRuns(project.id, { missionId: mission.id });
  assert.ok(!runs.some((run) => run.role === "product_owner"), "the brief is the specification: no refinement");
  assert.match(modeChangeRefusal(mission, "autopilot") ?? "", /is a marathon/);
});

/** What the runner does at the end of a run: commits on the marathon's branch, which its draft pull request carries. */
function delivered(github: FakeGitHub, marathon: Mission, checks: "passing" | "failing"): number {
  const pr = marathon.marathon!.draft!.number;
  github.pushCommits(pr);
  const open = github.pulls.get(pr)!;
  open.files = [{ filename: "src/app/page.tsx", status: "modified", additions: 3, deletions: 1 }];
  github.setChecks(pr, checks);
  return pr;
}

async function marathonOnGitHub(continuations = 2) {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await exploredProject(harness, simulationTeam({ developer: "claude-code" }));
  await harness.service.draftMarathonBrief(OWNER, project.slug, 1);
  const { mission } = await harness.service.launchMarathon(OWNER, project.slug, 1, { maxTurns: 180, continuations });
  await harness.settle(project);
  return { github, harness, project, number: mission!.number };
}

test("a marathon starts on its own branch with BRIEF.md committed, ignoring the other missions' areas and the development capacity", async () => {
  const { github, harness, project, number } = await marathonOnGitHub();
  const current = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(current.status, "in_progress");
  assert.match(current.branch ?? "", /^kairen\/marathon-1-/);
  const brief = await github.getFile(marathonPaths(number).brief, current.branch!);
  assert.equal(brief?.content, current.marathon!.brief);
  assert.equal(current.marathon?.briefCommitted, true);
  const draft = github.pulls.get(current.marathon!.draft!.number)!;
  assert.equal(draft.draft, true, "its pull request is open from the start, as a draft");
  assert.equal(draft.branch, current.branch);
  assert.match(draft.body, new RegExp(`Closes #${current.issue!.number}[\\s\\S]*Kairen-Mission: ${current.id}`));
  assert.equal(current.pullRequest?.number, draft.number, "attached to the marathon");
  assert.equal(current.marathon!.draft!.headSha, draft.headSha);
  assert.match(github.comments.at(-1)?.body ?? "", /^@claude Build the marathon \*\*Kairen Mission #1/);
  assert.match(github.comments.at(-1)?.body ?? "", /docs\/marathon\/1\/BRIEF\.md/);
});

test("while PROGRESS.md is not done, each run's end starts a continuation; then the final reconciliation, and CI validates it for the merge queue", async () => {
  const { github, harness, project, number } = await marathonOnGitHub(1);
  const current = (await harness.store.getMissionByNumber(project.id, number))!;
  const pr = delivered(github, current, "passing");
  github.setFile(marathonPaths(number).progress, "Milestone 1 done.\n\nStatus: in progress", current.branch!);
  await harness.settle(project);

  let state = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(state.marathon?.continuationsUsed, 1);
  assert.equal(state.status, "in_progress");
  assert.equal(state.corrections, 1);
  assert.equal(state.correctionAllowance, 1, "a continuation does not count towards the correction limit");
  assert.match(github.comments.at(-1)?.body ?? "", /^@claude Continue the marathon \*\*Kairen Mission #1/);
  assert.match(github.comments.at(-1)?.body ?? "", /continuation 1 of at most 1/);
  assert.equal(github.comments.at(-1)?.number, pr, "on the pull request");

  // The continuation pushes; PROGRESS.md is still not done, and no continuation is left: the final reconciliation, said once.
  github.pushCommits(pr);
  await harness.settle(project);
  state = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(state.status, "in_progress");
  assert.ok(state.marathon?.reconciliation);
  assert.match(github.comments.at(-1)?.body ?? "", /is done\. Reconcile it with `main` before it merges/);

  // The reconciliation pushes: CI alone validates it for the merge queue.
  github.pushCommits(pr);
  await harness.settle(project);
  state = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(state.status, "ready_to_merge");
  assert.equal(github.pulls.get(pr)?.draft, false, "validated: no longer a draft, so the merge plan takes it");
  assert.equal(state.qa, undefined, "no QA pass");
  assert.equal(state.corrections, 2);
  assert.equal(state.correctionAllowance, 2, "neither the continuation nor the reconciliation counts as a correction round");
  const activity = await harness.store.listActivity([project.id]);
  assert.equal(activity.filter((entry) => /used its 1 continuations and docs\/marathon\/1\/PROGRESS\.md is not done/.test(entry.message)).length, 1);
  assert.ok(activity.some((entry) => entry.message === `Marathon #${number} passed CI on PR #${pr} — it joins the merge queue`));
});

test("a marathon whose PROGRESS.md is done but whose CI is red goes back to its developer as a correction first", async () => {
  const { github, harness, project, number } = await marathonOnGitHub();
  const current = (await harness.store.getMissionByNumber(project.id, number))!;
  const pr = delivered(github, current, "failing");
  github.setFile(marathonPaths(number).progress, "Status: done", current.branch!);
  await harness.settle(project);
  const state = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(state.marathon?.continuationsUsed, 0);
  assert.equal(state.status, "in_progress");
  assert.match(github.comments.at(-1)?.body ?? "", /CI is failing on PR #/);
  assert.equal(github.comments.at(-1)?.number, pr);
});

test("one marathon at a time per project; the other missions are not held back by it", async () => {
  const { harness, project } = await marathonOnGitHub();
  await harness.service.startExploration(OWNER, project.slug, "Another big thing");
  await harness.service.answerExploration(OWNER, project.slug, 2);
  await harness.service.draftMarathonBrief(OWNER, project.slug, 2);
  const { mission: second } = await harness.service.launchMarathon(OWNER, project.slug, 2, {});
  const number = await harness.request(project, "Fix the crash when a screenshot is empty");
  const waiting = (await harness.store.getMissionByNumber(project.id, second!.number))!;
  assert.equal(waiting.status, "ready");
  assert.match(waiting.waiting?.message ?? "", /Waiting for marathon #1 to finish: one marathon at a time/);
  assert.equal((await harness.store.getMissionByNumber(project.id, number))?.status, "in_progress", "an ordinary mission starts beside the marathon");
});

class SequencedAdapter implements ModelAdapter {
  readonly provider = "anthropic" as const;
  readonly requests: ModelRequest<unknown>[] = [];
  constructor(private readonly outputs: unknown[]) {}
  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.requests.push(request as ModelRequest<unknown>);
    const output = this.outputs[this.requests.length - 1];
    const parsed = request.response?.validate ? request.response.validate(output) : (output as T);
    return { provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, output: parsed, rawText: JSON.stringify(output), usage: { inputTokens: 10, outputTokens: 5 } };
  }
}

test("the language-model Explorer writes the brief from the layout and the conversation, revises one section and challenges it", async () => {
  const adapter = new SequencedAdapter([{ sections: SECTIONS.slice(0, 3) }, { body: "New scope" }, { findings: ["Milestones: the second is too big for one run."] }]);
  const registry = [{ id: "anthropic.sonnet", label: "Claude Sonnet", provider: "anthropic" as const, model: "claude-sonnet", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }];
  const provider = createLanguageModelProvider(new ModelGateway(new ModelRegistry(registry), [adapter]));
  const context = { project: makeProject(), assignment: { role: "explorer" as const, agentId: "claude" }, model: "anthropic.sonnet" };
  const brief = await provider.draftMarathonBrief!(context, { exploration: { number: 2, title: "Notes" }, messages: [{ author: "human", content: "A notes app." }], otherMissions: [], repositoryPaths: [] });
  assert.equal(brief.sections.length, 3);
  const sections = normalizeSections(brief.sections);
  assert.deepEqual(await provider.reviseMarathonSection!(context, { exploration: { number: 2, title: "Notes" }, sections, key: "scope", instruction: "Shorter" }), { body: "New scope" });
  assert.deepEqual(await provider.challengeMarathonBrief!(context, { exploration: { number: 2, title: "Notes" }, sections }), { findings: ["Milestones: the second is too big for one run."] });
  const [draft, revision, challenge] = adapter.requests;
  assert.equal(draft.response?.name, "marathon_brief");
  assert.match(draft.user, /## Repository layout\n\(empty repository\)/);
  assert.match(draft.system, /make the first milestone set up the skeleton/);
  assert.equal(draft.maxOutputTokens, 32_000);
  assert.match(revision.user, /## Section to rewrite\nscope\n\n## Owner's instruction\nShorter/);
  assert.match(challenge.system, /milestones too big for one run/);
});

test("the final reconciliation is told what reached the base branch since the start: its commits and the missions merged meanwhile, once", async () => {
  const { github, harness, project, number } = await marathonOnGitHub(0);
  const marathon = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.ok(marathon.marathon?.start?.at, "the start is recorded");

  // Meanwhile, an ordinary mission is built and merged on main.
  const other = await harness.request(project, "Fix the crash when a screenshot is empty");
  const otherIssue = (await harness.store.getMissionByNumber(project.id, other))!.issue!.number;
  const otherPr = github.openPullRequest({ title: "Fix", body: `Closes #${otherIssue}`, branch: "fix-empty", files: ["src/fix.ts"] });
  await harness.settle(project);
  const queued = (await harness.store.getMissionByNumber(project.id, other))!;
  await harness.service.executeMerge(OWNER, project.slug, queued.id);
  assert.equal(github.pulls.get(otherPr)?.state, "merged");
  github.branches.set("main", [{ sha: "c0ffee1234", message: "Fix the crash when a screenshot is empty (#2)", url: "", at: new Date(Date.now() + 1000).toISOString() }]);

  const pr = delivered(github, marathon, "passing");
  github.setFile(marathonPaths(number).progress, "Status: done", marathon.branch!);
  await harness.settle(project);
  const body = github.comments.at(-1)?.body ?? "";
  assert.equal(github.comments.at(-1)?.number, pr);
  assert.match(body, /Merge `main` into this branch first/);
  assert.match(body, /Delete `docs\/marathon\/1\/PLAN\.md` and `docs\/marathon\/1\/PROGRESS\.md`; keep `docs\/marathon\/1\/BRIEF\.md`/);
  assert.match(body, /- `c0ffee1` Fix the crash when a screenshot is empty \(#2\)/);
  assert.match(body, new RegExp(`Mission #${other}: [^\\n]+\\n  Its acceptance criteria, which must still hold:`));
  assert.match(body, /Files it changed: `src\/fix\.ts`/);
  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => entry.message.startsWith(`Marathon #${number} is done: its final round reconciles it with main — 1 mission merged meanwhile (#${other})`)));

  // Done after the reconciliation, even though PROGRESS.md is gone: no continuation, no second reconciliation.
  github.files.get(marathon.branch!)?.delete(marathonPaths(number).progress);
  github.pushCommits(pr);
  await harness.settle(project);
  const state = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(state.status, "ready_to_merge");
  assert.equal(state.marathon?.continuationsUsed, 0);
});

test("the merge window: from its reconciliation to its merge, a marathon goes first and the pull requests sharing its files wait", () => {
  const ready = (number: number, files: string[], overrides: Partial<Mission> = {}) =>
    makeMission(number, { status: "ready_to_merge", priority: "high", pullRequest: makePullRequest(100 + number, { files }), ...overrides });
  const marathon = (status: Mission["status"], reconciled = true) =>
    makeMission(9, {
      status,
      priority: "low",
      pullRequest: makePullRequest(109, { files: ["src/app/page.tsx", "src/lib/db.ts"] }),
      marathon: { exploration: { id: "e1", number: 1 }, settings: { maxTurns: 200, continuations: 0 }, brief: "", continuationsUsed: 0, ...(reconciled ? { reconciliation: { at: "2026-10-09T00:00:00.000Z" } } : {}) },
    });
  const overlapping = ready(1, ["src/lib/db.ts"]);
  const apart = ready(2, ["src/other.ts"]);

  const reconciling = planMerges([overlapping, apart, marathon("in_progress")]);
  assert.deepEqual(reconciling.steps.map((step) => step.missionNumber), [2], "only what shares none of its files merges meanwhile");
  assert.deepEqual(reconciling.held.map((entry) => [entry.missionNumber, entry.reason, entry.message]), [[1, "marathon", "Waiting for Marathon #9 to merge first: it changes src/lib/db.ts too"]]);

  const validated = planMerges([overlapping, apart, marathon("ready_to_merge")]);
  assert.deepEqual(validated.steps.map((step) => [step.missionNumber, step.kind]), [[9, "merge"], [2, "merge"], [1, "update_then_merge"]], "first, whatever its priority; what overlaps it is updated after it");

  assert.deepEqual(planMerges([overlapping, apart, marathon("in_progress", false)]).steps.map((step) => step.missionNumber).sort(), [1, 2], "before its reconciliation it holds nothing back");
});

test("once a marathon merges, the missions in development that share its files get one extra correction round", async () => {
  const { github, harness, project, number } = await marathonOnGitHub(0);
  const marathon = (await harness.store.getMissionByNumber(project.id, number))!;
  const pr = delivered(github, marathon, "passing");
  github.setFile(marathonPaths(number).progress, "Status: done", marathon.branch!);
  await harness.settle(project);
  github.pushCommits(pr);
  await harness.settle(project);
  assert.equal((await harness.store.getMissionByNumber(project.id, number))?.status, "ready_to_merge");

  const other = await harness.request(project, "Fix the crash when a screenshot is empty");
  const issue = (await harness.store.getMissionByNumber(project.id, other))!.issue!.number;
  github.openPullRequest({ title: "Fix", body: `Closes #${issue}`, branch: "fix-page", files: ["src/app/page.tsx"] });
  await harness.settle(project);
  const before = (await harness.store.getMissionByNumber(project.id, other))!;
  const plan = await harness.orchestrator.mergePlan(project);
  assert.equal(plan.steps[0]?.missionNumber, number, "the marathon is at the head of the queue");

  await harness.service.executeMerge(OWNER, project.slug, marathon.id);
  await harness.settle(project);
  const after = (await harness.store.getMissionByNumber(project.id, other))!;
  assert.equal((after.correctionAllowance ?? 0) - (before.correctionAllowance ?? 0), 1);
  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => entry.message === `Marathon #${number} merged: #${other} shares its files and gets one extra correction round for what it may have broken`));
});

test("the REST client opens a draft pull request and marks it ready for review through GraphQL", async () => {
  const requests: Array<{ method: string; path: string; body?: unknown }> = [];
  let draft = true;
  const client = new RestGitHubClient({ owner: "acme", name: "snapnotes", defaultBranch: "main" }, "t", (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace("https://api.github.com", "");
    const method = init?.method ?? "GET";
    requests.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === "POST" && path === "/repos/acme/snapnotes/pulls") return new Response(JSON.stringify({ number: 7, html_url: "https://github.com/acme/snapnotes/pull/7" }), { status: 201 });
    if (path === "/repos/acme/snapnotes/pulls/7") return new Response(JSON.stringify({ node_id: "PR_node7", draft }));
    if (path === "/graphql") return new Response(JSON.stringify({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }));
    return new Response("{}", { status: 404 });
  }) as typeof fetch);

  assert.deepEqual(await client.createPullRequest({ title: "T", body: "B", head: "kairen/marathon-1", base: "main", draft: true }), { number: 7, url: "https://github.com/acme/snapnotes/pull/7" });
  assert.deepEqual((requests.at(-1)?.body as { draft?: boolean }).draft, true);
  await client.markReadyForReview(7);
  const graphql = requests.at(-1)!;
  assert.equal(graphql.path, "/graphql");
  assert.match((graphql.body as { query: string }).query, /markPullRequestReadyForReview/);
  assert.deepEqual((graphql.body as { variables: unknown }).variables, { id: "PR_node7" });
  draft = false;
  const count = requests.length;
  await client.markReadyForReview(7);
  assert.equal(requests.length, count + 1, "already ready: no mutation");
});

test("each run's time limit and turn ceiling reach Kairen's runner; the runner's own limit sends no input", async () => {
  const github = new FakeGitHub();
  const runner = new FakeGitHub({ owner: "acme", name: "kairen", defaultBranch: "main" });
  runner.setFile(".github/workflows/kairen-developer.yml", "name: Kairen developer\non:\n  workflow_dispatch:\n");
  for (const secret of ["ANTHROPIC_API_KEY", "KAIREN_GITHUB_APP_ID", "KAIREN_GITHUB_APP_PRIVATE_KEY"]) runner.secrets.add(secret);
  const harness = createHarness({ github, runner });
  const project = await exploredProject(harness, simulationTeam({ developer: "claude-code" }));
  await harness.service.draftMarathonBrief(OWNER, project.slug, 1);
  await harness.service.launchMarathon(OWNER, project.slug, 1, { model: "claude-opus-5-5", maxTurns: 120, maxMinutes: 90 });
  await harness.settle(project);
  const [dispatch] = runner.dispatches;
  assert.equal(dispatch.inputs.max_turns, "120");
  assert.equal(dispatch.inputs.max_minutes, "90");
  assert.equal(dispatch.inputs.model, "claude-opus-5-5");
  // A marathon is bounded by its turns and minutes, not by a mission's ceiling in dollars.
  assert.equal(dispatch.inputs.max_budget, undefined);

  const plain = createHarness({ github: new FakeGitHub(), runner });
  const other = await exploredProject(plain, simulationTeam({ developer: "claude-code" }));
  await plain.service.draftMarathonBrief(OWNER, other.slug, 1);
  await plain.service.launchMarathon(OWNER, other.slug, 1, {});
  await plain.settle(other);
  assert.equal(runner.dispatches.at(-1)?.inputs.max_minutes, undefined);
});

test("past its hours in all, a marathon starts no continuation and goes to its reconciliation as it stands", async () => {
  let now = Date.parse("2026-10-09T08:00:00.000Z");
  const github = new FakeGitHub();
  const harness = createHarness({ github, now: () => new Date(now) });
  const project = await exploredProject(harness, simulationTeam({ developer: "claude-code" }));
  await harness.service.draftMarathonBrief(OWNER, project.slug, 1);
  const { mission } = await harness.service.launchMarathon(OWNER, project.slug, 1, { continuations: 5, maxHours: 3 });
  await harness.settle(project);
  const started = (await harness.store.getMissionByNumber(project.id, mission!.number))!;
  now += 3 * 3_600_000;
  const pr = delivered(github, started, "passing");
  github.setFile(marathonPaths(started.number).progress, "Status: in progress", started.branch!);
  await harness.settle(project);
  const state = (await harness.store.getMissionByNumber(project.id, started.number))!;
  assert.equal(state.marathon?.continuationsUsed, 0, "no continuation past the budget");
  assert.ok(state.marathon?.reconciliation);
  assert.equal(github.comments.at(-1)?.number, pr);
  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => /reached its time budget of 3 hours and docs\/marathon\/1\/PROGRESS\.md is not done/.test(entry.message)));
});

test("the line diff keeps what both share and marks what the revision removed and added, in reading order", () => {
  assert.deepEqual(lineDiff("a\nb\nc", "a\nB\nc\nd"), [
    { kind: "same", text: "a" },
    { kind: "removed", text: "b" },
    { kind: "added", text: "B" },
    { kind: "same", text: "c" },
    { kind: "added", text: "d" },
  ]);
  assert.deepEqual(lineDiff("x  \r\ny", "x\ny"), [{ kind: "same", text: "x" }, { kind: "same", text: "y" }], "trailing spaces and line endings are not changes");
  assert.deepEqual(lineDiff("", "new"), [{ kind: "removed", text: "" }, { kind: "added", text: "new" }]);
  const long = Array.from({ length: 700 }, (_, index) => `line ${index}`).join("\n");
  const big = lineDiff(long, `${long}\nmore`);
  assert.equal(big.filter((line) => line.kind === "removed").length, 700, "past the bound, the whole section is replaced");
});
