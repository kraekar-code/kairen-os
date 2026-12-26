import assert from "node:assert/strict";
import test from "node:test";
import { LAUNCH_INTERRUPTED, LAUNCH_STALE_MS, launchProgress, repositoryName, runIdeaSessionLaunch, startIdeaSessionLaunch } from "./idea-session-launch";
import { createIdeaSession, getIdeaSession } from "./idea-sessions";
import type { ProjectBrief } from "./project-brief";
import type { ProjectLaunchPorts, ProjectLaunchStep } from "./project-launch";
import { NotFoundError, ValidationError } from "./service";
import { MemoryControlStore } from "./store/store";

/** Mission #330: the launch of an idea session, its progress saved step by step, and a retry that resumes it. */

const OWNER = "owner-1";
const AT = "2026-10-16T09:00:00.000Z";

function readyBrief(): ProjectBrief {
  const text = (value: string) => ({ text: value, updatedAt: AT });
  const list = (items: string[]) => ({ items, updatedAt: AT });
  return {
    sections: {
      vision: text("Students turn their screenshots into searchable notes."),
      target: text("University students"),
      mvpScope: list(["Upload a screenshot", "Search the notes"]),
      selectedScreens: list(["Accueil"]),
      longTermPlan: list(["Sharing", "Offline mode", "A paid plan"]),
    },
    proposals: [],
    stack: { choices: [{ category: "framework", name: "Next.js", justification: "Server rendering." }], validated: true, validatedAt: AT, updatedAt: AT },
  };
}

async function readySession(brief: ProjectBrief = readyBrief()) {
  const store = new MemoryControlStore();
  const session = await createIdeaSession(store, OWNER, { title: "Snapnotes" }, { newId: () => "session-1", now: () => new Date(AT) });
  await store.saveIdeaSessionBrief(OWNER, session.id, brief, AT);
  return { store, id: session.id };
}

/** Fake ports recording each call and the session's saved step at that moment; `failOn` fails a step until cleared. */
function fakePorts(store: MemoryControlStore, id: string) {
  const calls: string[] = [];
  const seen: Array<{ port: string; status?: string; step?: ProjectLaunchStep; completed: string[] }> = [];
  const failing = { step: undefined as ProjectLaunchStep | undefined };
  const record = async (port: string, step: ProjectLaunchStep) => {
    const launch = (await store.getIdeaSession(OWNER, id))?.launch;
    seen.push({ port, status: launch?.status, step: launch?.step, completed: [...(launch?.state.completed ?? [])] });
    calls.push(port);
    if (failing.step === step) throw new Error("GitHub refused to create acme/snapnotes");
  };
  const ports: ProjectLaunchPorts = {
    async createProject() {
      await record("createProject", "create_project");
      return { id: "p-1", slug: "snapnotes" };
    },
    async createRepository() {
      await record("createRepository", "create_repo");
    },
    async provision() {
      await record("provision", "provision");
      return { status: "provisioned" } as never;
    },
    async writeMarathonBrief() {
      await record("writeMarathonBrief", "write_marathon_brief");
      return { number: 1 };
    },
    async launchMarathon() {
      await record("launchMarathon", "launch_marathon");
      return { id: "m-1", number: 7 };
    },
    async addIdea(_project, idea) {
      await record("addIdea", "add_ideas");
      return { id: `idea-${idea.title}` };
    },
  };
  return { ports, calls, seen, failing };
}

test("a confirmed launch saves each step as running when it starts, then marks the session launched with the project's slug", async () => {
  const { store, id } = await readySession();
  const started = await startIdeaSessionLaunch(store, OWNER, id, "acme/snapnotes", { now: () => new Date(AT) });
  assert.equal(started.status, "running");
  assert.equal(started.step, "create_project");
  const fake = fakePorts(store, id);
  const result = await runIdeaSessionLaunch(store, fake.ports, OWNER, id, { now: () => new Date(AT) });
  assert.equal(result.status, "launched");
  assert.deepEqual(
    fake.seen.slice(0, 3).map((entry) => [entry.status, entry.step, entry.completed.length]),
    [
      ["running", "create_project", 0],
      ["running", "create_repo", 1],
      ["running", "provision", 2],
    ],
  );
  const session = await getIdeaSession(store, OWNER, id);
  assert.equal(session.status, "lancée");
  assert.equal(session.launch?.status, "launched");
  assert.equal(session.launch?.state.project?.slug, "snapnotes");
  assert.equal(session.launch?.repository, "acme/snapnotes");
});

test("a failed step is saved with its message; a retry resumes from it without creating the project again", async () => {
  const { store, id } = await readySession();
  const fake = fakePorts(store, id);
  fake.failing.step = "create_repo";
  await startIdeaSessionLaunch(store, OWNER, id, "acme/snapnotes");
  const failed = await runIdeaSessionLaunch(store, fake.ports, OWNER, id);
  assert.equal(failed.status, "failed");
  let session = await getIdeaSession(store, OWNER, id);
  assert.equal(session.launch?.status, "failed");
  assert.equal(session.launch?.step, "create_repo");
  assert.match(session.launch?.message ?? "", /GitHub refused/);
  assert.equal(session.status, "en_cours");
  assert.ok(!fake.calls.includes("provision"), "provisioning is not started");
  assert.ok(!fake.calls.includes("launchMarathon"), "the marathon is not launched");

  fake.failing.step = undefined;
  // The repository confirmed first is kept: the retry passes none.
  const retried = await startIdeaSessionLaunch(store, OWNER, id, "");
  assert.equal(retried.step, "create_repo");
  assert.equal(retried.repository, "acme/snapnotes");
  const result = await runIdeaSessionLaunch(store, fake.ports, OWNER, id);
  assert.equal(result.status, "launched");
  assert.equal(fake.calls.filter((call) => call === "createProject").length, 1, "the project is created once");
  session = await getIdeaSession(store, OWNER, id);
  assert.equal(session.status, "lancée");
});

test("starting refuses a brief that is not ready, a bad repository, a run under way and a launched session", async () => {
  const notReady = readyBrief();
  notReady.stack = { ...notReady.stack!, validated: false };
  const unready = await readySession(notReady);
  await assert.rejects(startIdeaSessionLaunch(unready.store, OWNER, unready.id, "acme/snapnotes"), ValidationError);

  const { store, id } = await readySession();
  await assert.rejects(startIdeaSessionLaunch(store, OWNER, id, "snapnotes"), (error: unknown) => error instanceof ValidationError && error.field === "repository");
  await startIdeaSessionLaunch(store, OWNER, id, "https://github.com/acme/snapnotes");
  await assert.rejects(startIdeaSessionLaunch(store, OWNER, id, "acme/snapnotes"), /already running/);
  await runIdeaSessionLaunch(store, fakePorts(store, id).ports, OWNER, id);
  await assert.rejects(startIdeaSessionLaunch(store, OWNER, id, "acme/snapnotes"), /already launched/);
  await assert.rejects(startIdeaSessionLaunch(store, "owner-2", id, "acme/snapnotes"), NotFoundError);
});

test("a run silent for LAUNCH_STALE_MS reads as failed at its step, and can be retried", async () => {
  const { store, id } = await readySession();
  const started = await startIdeaSessionLaunch(store, OWNER, id, "acme/snapnotes", { now: () => new Date(AT) });
  const later = Date.parse(AT) + LAUNCH_STALE_MS;
  assert.equal(launchProgress(started, Date.parse(AT) + 1000)?.status, "running");
  assert.deepEqual(launchProgress(started, later), { ...started, status: "failed", message: LAUNCH_INTERRUPTED });
  const retried = await startIdeaSessionLaunch(store, OWNER, id, "", { now: () => new Date(later) });
  assert.equal(retried.status, "running");
});

test("repositoryName makes a GitHub name of the session's title", () => {
  assert.equal(repositoryName("Snapnotes : notes d'écran"), "snapnotes-notes-d-ecran");
  assert.equal(repositoryName("!!!"), "project");
});
