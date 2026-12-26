import assert from "node:assert/strict";
import test from "node:test";
import { buildAttentionCard, type AttentionCard } from "./attention-card";
import { FakeGitHub } from "./github/fake";
import { createIdeaSession } from "./idea-sessions";
import { EMPTY_PROJECT_LAUNCH } from "./project-launch";
import { linkedIdeaSession, postToVeqiThread, veqiThreadMessage } from "./veqi-thread";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";
import type { Project } from "./domain/types";

const CARD: AttentionCard = {
  key: "decision:d1",
  category: "blocked_mission",
  missionNumber: 4,
  title: "The Developer could not work on Mission #4",
  explanation: "Fix the cause, then retry.",
  decision: { id: "d1", kind: "agent_failure", options: [{ id: "retry", label: "Retry" }, { id: "cancel", label: "Cancel the mission" }] },
  merge: null,
  kind: "mobile",
  href: "/projects/notes/missions/4",
};

/** An idea session the project was launched from, as the launch pipeline leaves it. */
async function launchedSession(harness: Harness, project: Project, id = "idea-1") {
  await createIdeaSession(harness.store, OWNER, { title: "Notes app" }, { newId: () => id });
  await harness.store.saveIdeaSessionLaunch(OWNER, id, { status: "launched", repository: "acme/notes", state: { ...EMPTY_PROJECT_LAUNCH, project: { id: project.id, slug: project.slug } }, updatedAt: new Date().toISOString() }, new Date().toISOString());
  return id;
}

async function veqiMessages(harness: Harness, id: string) {
  return ((await harness.store.getIdeaSession(OWNER, id))?.messages ?? []).filter((message) => message.author === "ren");
}

// ----- event → message ------------------------------------------------------------------------

test("a merged milestone becomes a Veqi message naming the milestone and linking its pull request", () => {
  const message = veqiThreadMessage({ kind: "milestone_merged", mission: { number: 7, title: "Login with email" }, pullRequest: { number: 42, url: "https://github.com/acme/notes/pull/42" } });
  assert.equal(message.author, "ren");
  assert.match(message.content, /Login with email/);
  assert.match(message.content, /\(https:\/\/github\.com\/acme\/notes\/pull\/42\)/);
  assert.equal(message.attention, undefined);
});

test("a blocker becomes a Veqi message carrying its attention card, buttons included", () => {
  const message = veqiThreadMessage({ kind: "blocker", card: CARD });
  assert.equal(message.author, "ren");
  assert.match(message.content, /Mission #4 is blocked/);
  assert.deepEqual(message.attention, CARD);
});

test("a deployed preview and a release ready to approve become Veqi messages with their link and card", () => {
  assert.match(veqiThreadMessage({ kind: "preview_deployed", url: "https://notes-git-main.vercel.app" }).content, /\(https:\/\/notes-git-main\.vercel\.app\)/);
  const release = veqiThreadMessage({ kind: "release_ready", version: "0.2.0", card: { ...CARD, category: "approval" } });
  assert.match(release.content, /v0\.2\.0/);
  assert.equal(release.attention?.category, "approval");
});

test("an event on a project no session was launched from posts nothing", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await createIdeaSession(harness.store, OWNER, { title: "Another idea" }, { newId: () => "idea-other" });
  assert.equal(await linkedIdeaSession(harness.store, project), undefined);
  assert.equal(await postToVeqiThread(harness.store, project, { kind: "preview_deployed", url: "https://x.vercel.app" }), undefined);
  assert.deepEqual((await harness.store.getIdeaSession(OWNER, "idea-other"))?.messages, []);
});

// ----- the orchestrator posts -----------------------------------------------------------------

test("a merged milestone adds exactly one Veqi message to the launched session, with the milestone's name and the PR's link", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const id = await launchedSession(harness, project);
  const number = await harness.request(project, "Users cannot upload several screenshots. Fix this and make sure image processing stays efficient.");
  const simulated = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(simulated.status, "ready_to_merge");
  // A simulated pull request has no address: give it the one GitHub would.
  const mission = await harness.store.updateMission({ ...simulated, pullRequest: { ...simulated.pullRequest!, url: `https://github.com/acme/notes/pull/${simulated.pullRequest!.number}` } });
  assert.deepEqual(await veqiMessages(harness, id), []);

  assert.equal((await harness.service.executeMerge(OWNER, project.slug, mission.id)).result.ok, true);
  await harness.settle(project);

  const milestones = (await veqiMessages(harness, id)).filter((message) => message.content.startsWith("Milestone merged"));
  assert.equal(milestones.length, 1);
  assert.ok(milestones[0].content.includes(mission.title));
  assert.ok(milestones[0].content.includes(`(${mission.pullRequest!.url})`));
});

test("a blocker awaiting the owner adds a Veqi message reproducing its attention card's buttons", async () => {
  const harness = createHarness({ github: new FakeGitHub() });
  const project = await harness.createProject({ repository: "", defaultBranch: "" }, simulationTeam({ developer: "claude-code" }));
  const id = await launchedSession(harness, project);
  const number = await harness.request(project, "Add dark mode that follows the system setting");
  assert.equal((await harness.store.getMissionByNumber(project.id, number))?.status, "blocked");
  const [decision] = await harness.store.listDecisions([project.id], { status: "open" });
  assert.equal(decision.kind, "agent_failure");

  const blockers = (await veqiMessages(harness, id)).filter((message) => message.attention);
  assert.equal(blockers.length, 1);
  const card = blockers[0].attention!;
  // The card the Overview and Veqi's dock show for this decision, with the same buttons.
  const shown = buildAttentionCard(await harness.service.workspace(OWNER, project.slug), `decision:${decision.id}`, new Date().toISOString());
  assert.ok(shown.found);
  assert.equal(card.key, shown.card.key);
  assert.deepEqual(card.decision, shown.card.decision);
  assert.deepEqual(card.decision?.options.map((option) => option.label), ["Retry", "Cancel the mission"]);
  assert.equal(card.href, shown.card.href);
});
