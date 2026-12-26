import assert from "node:assert/strict";
import test from "node:test";
import type { Mission, Project } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import type { ProjectSettingsInput } from "./service";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";

/** Phase 3 of the tracks plan: a split feature whose parts ship together, from a feature branch. */

const REQUEST = ["Build the client area. Ship together.", "Part: Add the client area data model and API", "Part: Add the client area screens (after part 1)"].join("\n");

async function saveSettings(harness: Harness, project: Project, changes: Partial<ProjectSettingsInput>): Promise<Project> {
  const current = (await harness.store.getProject(project.id))!;
  const repository = current.repository ? `${current.repository.owner}/${current.repository.name}` : "";
  return harness.service.updateProject(OWNER, current.slug, { ...current, repository, previewUrl: "", productionUrl: "", techStack: "", ...changes });
}

async function missions(harness: Harness, project: Project): Promise<Mission[]> {
  return harness.store.listMissions(project.id);
}

test("parts that ship together are built on a feature branch, and reach production in one pull request with their feature", async () => {
  const harness = createHarness();
  const created = await harness.createProject();
  const project = await saveSettings(harness, created, { defaultTrack: "autopilot" });
  const { result } = await harness.service.submitRequest(OWNER, project.slug, REQUEST);
  assert.ok(result.kind === "mission");
  const feature = result.mission;

  // Autopilot accepts the split; the parts are built and merged on the feature branch one after the other.
  await harness.settle(project);
  await harness.settle(project);
  const all = await missions(harness, project);
  const parent = all.find((mission) => mission.id === feature.id)!;
  const parts = all.filter((mission) => mission.splitFrom?.id === feature.id);
  assert.equal(parts.length, 2);
  const branch = parent.feature!.branch;
  assert.equal(branch, "feature/mission-1-build-the-client-area");
  for (const part of parts) assert.equal(part.baseBranch, branch);
  assert.deepEqual(parent.feature?.parts.sort(), parts.map((part) => part.id).sort());
  assert.notEqual(parent.status, "cancelled");

  // Once every part is in, the feature itself merges and ships: parts and feature in one release, a minor.
  assert.equal(parent.status, "released");
  for (const part of parts) assert.equal(part.status, "released", `Mission #${part.number}`);
  const releases = (await harness.store.listReleases(project.id)).filter((candidate) => candidate.status === "released");
  assert.equal(releases.length, 1);
  const [release] = releases;
  assert.equal(release.version, "0.2.0");
  assert.deepEqual([...release.missionIds].sort(), [parent.id, ...parts.map((part) => part.id)].sort());
  const activity = (await harness.store.listActivity([project.id])).map((entry) => entry.message);
  assert.ok(activity.some((message) => message.startsWith(`Feature complete: ${branch} opened against main`)));
});

test("a part merged on its feature branch waits for the feature before it is released", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const number = await harness.request(project, REQUEST);
  const [decision] = await harness.store.listDecisions([project.id], { status: "open" });
  assert.equal(decision.kind, "split");
  assert.match(decision.context ?? "", /reach production together/);
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "split" });
  await harness.settle(project);

  const parent = (await harness.store.getMissionByNumber(project.id, number))!;
  const parts = (await missions(harness, project)).filter((mission) => mission.splitFrom?.id === parent.id);
  assert.equal(parent.status, "ready");
  assert.match(parent.waiting?.message ?? "", /to be merged first/);

  // The first part merges (on the feature branch): it is not released on its own, and the release does not wait on it.
  const first = parts.find((part) => part.status === "ready_to_merge")!;
  await harness.service.executeMerge(OWNER, project.slug, first.id);
  await harness.settle(project);
  assert.equal((await harness.store.getMission(first.id))?.status, "merged");
  assert.deepEqual((await harness.store.listDecisions([project.id], { status: "open" })).map((open) => open.kind), []);

  // The second part merges: the feature opens its pull request, CI validates it, it waits in the queue.
  const second = parts.find((part) => part.id !== first.id)!;
  await harness.service.executeMerge(OWNER, project.slug, second.id);
  await harness.settle(project);
  const ready = (await harness.store.getMission(parent.id))!;
  assert.equal(ready.status, "ready_to_merge");
  assert.equal(ready.qa, undefined);
  assert.equal(ready.pullRequest?.branch, parent.feature!.branch);

  await harness.service.executeMerge(OWNER, project.slug, parent.id);
  await harness.settle(project);
  for (const mission of [parent, ...parts]) assert.equal((await harness.store.getMission(mission.id))?.status, "ready_for_release", `Mission #${mission.number}`);
  const [approval] = await harness.store.listDecisions([project.id], { status: "open" });
  assert.equal(approval.kind, "release_approval");
});

test("with GitHub: the feature branch is created, parts target it, and Kairen opens the feature's pull request", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, REQUEST);
  const [decision] = await harness.store.listDecisions([project.id], { status: "open" });
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "split" });
  await harness.settle(project);

  const parent = (await harness.store.getMissionByNumber(project.id, number))!;
  const branch = parent.feature!.branch;
  assert.ok(github.branches.has(branch), "the feature branch exists on GitHub");
  // The hand-over tells the developer to open its pull request against the feature branch.
  const handOver = github.comments.find((comment) => /Please implement/.test(comment.body));
  assert.match(handOver?.body ?? "", new RegExp(`open a pull request against \`${branch.replace(/[/]/g, "\\/")}\``));

  // Both parts' pull requests arrive, pass and are merged.
  const parts = (await missions(harness, project)).filter((mission) => mission.splitFrom?.id === parent.id).sort((a, b) => a.number - b.number);
  for (const part of parts) {
    await harness.settle(project);
    const current = (await harness.store.getMission(part.id))!;
    assert.equal(current.status, "in_progress", `Mission #${current.number}`);
    const pr = github.openPullRequest({ title: current.title, body: `Closes #${current.issue!.number}`, branch: `claude/part-${current.number}`, files: [`src/part-${current.number}.ts`] });
    await harness.settle(project);
    assert.equal((await harness.store.getMission(part.id))?.status, "ready_to_merge");
    await harness.service.executeMerge(OWNER, project.slug, part.id);
    assert.ok(github.merges.includes(pr));
  }
  await harness.settle(project);
  await harness.settle(project);

  const feature = (await harness.store.getMission(parent.id))!;
  assert.equal(feature.pullRequest?.branch, branch);
  assert.equal(feature.status, "ready_to_merge");
  const opened = [...github.pulls.values()].find((pr) => pr.branch === branch)!;
  assert.match(opened.body, new RegExp(`Closes #${feature.issue!.number}`));
  assert.match(opened.body, new RegExp(`Kairen-Mission: ${feature.id}`));
});

/** The default branch is merged into a split mission's feature branch before the hand-over and when a dependency lands. */

class SpyGitHub extends FakeGitHub {
  /** How many comments existed at each mergeBranch call: the hand-over comment is not among them. */
  readonly commentsAtMerge: number[] = [];
  override async mergeBranch(base: string, head: string): Promise<void> {
    this.commentsAtMerge.push(this.comments.length);
    return super.mergeBranch(base, head);
  }
}

async function splitWithGitHub(github: FakeGitHub) {
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, REQUEST);
  const [decision] = await harness.store.listDecisions([project.id], { status: "open" });
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "split" });
  await harness.settle(project);
  const parent = (await harness.store.getMissionByNumber(project.id, number))!;
  const parts = (await missions(harness, project)).filter((mission) => mission.splitFrom?.id === parent.id).sort((a, b) => a.number - b.number);
  return { harness, project, parent, parts };
}

test("the default branch is merged into the feature branch once, before the part is handed to the developer", async () => {
  const github = new SpyGitHub();
  const { parent } = await splitWithGitHub(github);
  assert.deepEqual(github.branchMerges, [{ base: parent.feature!.branch, head: "main" }]);
  assert.deepEqual(github.commentsAtMerge, [0]);
  assert.ok(github.comments.some((comment) => /Please implement/.test(comment.body)), "the part was handed over after the merge");
});

test("a mission merged on the default branch refreshes the feature branch of the split parts that depend on it", async () => {
  const github = new FakeGitHub();
  const { harness, project, parent, parts } = await splitWithGitHub(github);
  const branch = parent.feature!.branch;
  const before = github.branchMerges.length;

  const other = await harness.request(project, "Add a logout button");
  const plain = (await harness.store.getMissionByNumber(project.id, other))!;
  const second = parts[1];
  await harness.store.updateMission({ ...(await harness.store.getMission(second.id))!, dependsOn: [...second.dependsOn, plain.id] });
  github.openPullRequest({ title: plain.title, body: `Closes #${plain.issue!.number}`, branch: "claude/logout", files: ["src/logout.ts"] });
  await harness.settle(project);
  await harness.service.executeMerge(OWNER, project.slug, plain.id);
  assert.equal((await harness.store.getMission(plain.id))?.status, "merged");
  assert.deepEqual(github.branchMerges.slice(before), [{ base: branch, head: "main" }]);
});

test("a merge conflict while refreshing the feature branch is a warning, not a block", async () => {
  const github = new FakeGitHub();
  github.mergeConflict = true;
  const { harness, project, parent, parts } = await splitWithGitHub(github);
  const branch = parent.feature!.branch;
  const warnings = (await harness.store.listActivity([project.id])).filter((entry) => entry.tone === "warning" && entry.message.includes(branch) && entry.message.includes("main"));
  assert.equal(warnings.length, 1);
  const first = (await harness.store.getMission(parts[0].id))!;
  assert.equal(first.status, "in_progress");
  assert.equal(first.blocker, undefined);
});
