import assert from "node:assert/strict";
import test from "node:test";
import type { ExplorationMockup, MissionAttachment, MockupScreen } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { GitHubError } from "./github/port";
import type { RepositoryCreator } from "./github/repository-creation";
import type { ProjectBrief } from "./project-brief";
import {
  controlServiceLaunchPorts,
  EMPTY_PROJECT_LAUNCH,
  launchMarathonSections,
  nextLaunchStep,
  projectBriefMarkdown,
  retainedScreens,
  runProjectLaunch,
  type ProjectLaunchInput,
  type ProjectLaunchPorts,
  type ProjectLaunchStep,
} from "./project-launch";
import type { ProvisioningClients, VercelProjectRef } from "./provisioning";
import { createHarness, OWNER, simulationTeam } from "./test-harness";

// Off by default in the public copy (`oss/overrides/feature-flags/`).
process.env.FEATURE_FLAG_MARATHON = "true";

const AT = "2026-10-01T09:00:00.000Z";

function readyBrief(): ProjectBrief {
  const text = (value: string) => ({ text: value, updatedAt: AT });
  const list = (items: string[]) => ({ items, updatedAt: AT });
  return {
    sections: {
      vision: text("Students turn their screenshots into searchable notes."),
      target: text("University students"),
      mvpScope: list(["Upload a screenshot", "Search the notes"]),
      outOfScope: list(["A mobile app"]),
      selectedScreens: list(["Accueil", "Recherche"]),
      longTermPlan: list(["Sharing with classmates", "Offline mode", "A paid plan"]),
    },
    proposals: [],
    stack: {
      choices: [
        { category: "framework", name: "Next.js", justification: "Server rendering for the search pages." },
        { category: "hosting", name: "Vercel", justification: "Previews for every pull request." },
      ],
      validated: true,
      validatedAt: AT,
      updatedAt: AT,
    },
  };
}

const SCREENS: ExplorationMockup[] = [
  { id: "v-accueil", title: "Accueil", html: "<!doctype html><title>Accueil</title>", width: 1280, height: 800 },
  { id: "v-recherche", title: "Recherche", html: "<!doctype html><title>Recherche</title>", width: 1280, height: 800 },
];

function launchInput(brief: ProjectBrief | undefined = readyBrief()): ProjectLaunchInput {
  return { session: { id: "session-1", title: "Snapnotes", brief }, screens: SCREENS, repository: "acme/snapnotes" };
}

/** Ports that record each call and fail the steps named in `failures`, once each. */
function fakePorts(failures: Partial<Record<ProjectLaunchStep, string>> = {}) {
  const calls: string[] = [];
  const recorded: { project?: Parameters<ProjectLaunchPorts["createProject"]>[0]; brief?: Parameters<ProjectLaunchPorts["writeMarathonBrief"]>[1]; ideas: string[] } = { ideas: [] };
  const fail = (step: ProjectLaunchStep) => {
    const failure = failures[step];
    if (failure) {
      delete failures[step];
      throw new Error(failure);
    }
  };
  const ports: ProjectLaunchPorts = {
    async createProject(input) {
      calls.push("createProject");
      fail("create_project");
      recorded.project = input;
      return { id: "project-1", slug: "snapnotes" };
    },
    async createRepository(_project, repository) {
      calls.push(`createRepository ${repository}`);
      fail("create_repo");
    },
    async provision() {
      calls.push("provision");
      fail("provision");
      return { status: "done" };
    },
    async writeMarathonBrief(_project, brief) {
      calls.push("writeMarathonBrief");
      fail("write_marathon_brief");
      recorded.brief = brief;
      return { number: 1 };
    },
    async launchMarathon() {
      calls.push("launchMarathon");
      fail("launch_marathon");
      return { id: "mission-1", number: 1 };
    },
    async addIdea(_project, idea) {
      calls.push("addIdea");
      fail("add_ideas");
      recorded.ideas.push(idea.title);
      return { id: `idea-${recorded.ideas.length}` };
    },
  };
  return { ports, calls, recorded };
}

test("a ready session runs every step in order: project, repository, provisioning, marathon brief, marathon, then the ideas", async () => {
  const { ports, calls, recorded } = fakePorts();
  const result = await runProjectLaunch(launchInput(), ports);
  assert.equal(result.status, "launched");
  assert.deepEqual(calls, ["createProject", "createRepository acme/snapnotes", "provision", "writeMarathonBrief", "launchMarathon", "addIdea", "addIdea", "addIdea"]);
  assert.deepEqual(result.state.completed, ["create_project", "create_repo", "provision", "write_marathon_brief", "launch_marathon", "add_ideas"]);
  assert.deepEqual(result.state.project, { id: "project-1", slug: "snapnotes" });
  assert.deepEqual(result.state.marathon, { id: "mission-1", number: 1 });
  assert.equal(nextLaunchStep(result.state), undefined);

  assert.equal(recorded.project?.name, "Snapnotes");
  assert.equal(recorded.project?.techStack, "Next.js,Vercel");
  assert.match(recorded.project?.brief ?? "", /## Vision\n\nStudents turn their screenshots into searchable notes\./);
  assert.match(recorded.project?.brief ?? "", /## MVP scope\n\n- Upload a screenshot\n- Search the notes/);
  assert.equal(recorded.brief?.mockups.length, 2);
  assert.deepEqual(recorded.ideas, ["Sharing with classmates", "Offline mode", "A paid plan"]);
});

test("a failed repository creation stops before provisioning; the retry resumes there without creating the project again", async () => {
  const { ports, calls } = fakePorts({ create_repo: "GitHub refused to create acme/snapnotes (403)" });
  const failed = await runProjectLaunch(launchInput(), ports);
  assert.deepEqual({ status: failed.status, step: failed.status === "failed" ? failed.step : undefined, retryable: failed.status === "failed" && failed.retryable }, { status: "failed", step: "create_repo", retryable: true });
  assert.equal(failed.status === "failed" && failed.message, "GitHub refused to create acme/snapnotes (403)");
  assert.deepEqual(calls, ["createProject", "createRepository acme/snapnotes"], "neither provisioning nor the marathon starts");
  assert.deepEqual(failed.state.completed, ["create_project"]);
  assert.equal(nextLaunchStep(failed.state), "create_repo");

  calls.length = 0;
  const retried = await runProjectLaunch(launchInput(), ports, failed.state);
  assert.equal(retried.status, "launched");
  assert.equal(calls[0], "createRepository acme/snapnotes");
  assert.ok(!calls.includes("createProject"));
  assert.deepEqual(retried.state.project, { id: "project-1", slug: "snapnotes" });
});

test("ideas already added are not added again when the ideas step is retried", async () => {
  const { ports, recorded } = fakePorts();
  let added = 0;
  const flaky: ProjectLaunchPorts = {
    ...ports,
    async addIdea(project, idea) {
      added += 1;
      if (added === 2) throw new Error("The store is unreachable");
      return ports.addIdea(project, idea);
    },
  };
  const failed = await runProjectLaunch(launchInput(), flaky);
  assert.equal(failed.status === "failed" && failed.step, "add_ideas");
  assert.deepEqual(failed.state.ideas?.map((idea) => idea.milestone), ["Sharing with classmates"]);
  const retried = await runProjectLaunch(launchInput(), flaky, failed.state);
  assert.equal(retried.status, "launched");
  assert.deepEqual(recorded.ideas, ["Sharing with classmates", "Offline mode", "A paid plan"]);
});

test("a brief that is not ready fails at create_project, and nothing is created", async () => {
  const { ports, calls } = fakePorts();
  const brief = readyBrief();
  brief.stack = { ...brief.stack!, validated: false };
  const result = await runProjectLaunch(launchInput(brief), ports, EMPTY_PROJECT_LAUNCH);
  assert.equal(result.status === "failed" && result.step, "create_project");
  assert.match(result.status === "failed" ? result.message : "", /not ready/);
  assert.deepEqual(calls, []);
});

test("a provisioning failure is the provision step's, with the step of M5 that failed", async () => {
  const { ports } = fakePorts();
  const result = await runProjectLaunch(launchInput(), { ...ports, provision: async () => ({ status: "failed", step: "urls", message: "Vercel has no production deployment yet" }) });
  assert.equal(result.status === "failed" && result.step, "provision");
  assert.equal(result.status === "failed" && result.message, "urls: Vercel has no production deployment yet");
  assert.deepEqual(result.state.completed, ["create_project", "create_repo"]);
});

test("the marathon brief: Vision, Scope, Out of scope, Architecture from the stack, Milestones from the MVP scope", () => {
  const sections = Object.fromEntries(launchMarathonSections(readyBrief(), SCREENS).map((section) => [section.key, section.body]));
  assert.match(sections.vision, /^Students turn their screenshots into searchable notes\./);
  assert.match(sections.scope, /^- Upload a screenshot\n- Search the notes/);
  assert.match(sections.scope, /- Accueil\n- Recherche/);
  assert.equal(sections.out_of_scope, "- A mobile app");
  assert.equal(sections.architecture, "- Framework: Next.js — Server rendering for the search pages.\n- Hosting: Vercel — Previews for every pull request.");
  assert.equal(sections.milestones, "1. Upload a screenshot\n2. Search the notes");
  assert.ok(sections.definition_of_done.length > 0, "a marathon needs a definition of done to launch");
  assert.match(projectBriefMarkdown(readyBrief()), /## Stack\n\n- Framework: Next.js/);
});

test("the retained version of each screen, and none for a screen with no version retained", () => {
  const version = (id: string, screen: string, retained: boolean) => ({ id, ownerId: OWNER, conversationId: "session-1", screen, screenKey: screen.toLowerCase(), version: 1, title: screen, html: `<p>${id}</p>`, width: 390, height: 844, retained, createdAt: AT });
  const screens: MockupScreen[] = [
    { screenKey: "accueil", screen: "Accueil", revision: 2, retainedVersionId: "a2", versions: [version("a1", "Accueil", false), version("a2", "Accueil", true)] },
    { screenKey: "profil", screen: "Profil", revision: 0, versions: [version("p1", "Profil", false)] },
  ];
  assert.deepEqual(retainedScreens(screens), [{ id: "a2", title: "Accueil", html: "<p>a2</p>", width: 390, height: 844 }]);
});

// ----- end to end, on the control plane with GitHub, Vercel and the model faked ------------------

function fakeVercel() {
  const calls: string[] = [];
  const projects = new Map<string, VercelProjectRef>();
  const clients: ProvisioningClients = {
    secrets: ["vercel-token"],
    vercel: {
      async findProject(name) {
        calls.push("findProject");
        return projects.get(name);
      },
      async createProject(input) {
        calls.push("createProject");
        const project = { id: `prj_${input.name}`, name: input.name, productionBranch: input.productionBranch };
        projects.set(input.name, project);
        return project;
      },
      async listEnvVars() {
        calls.push("listEnvVars");
        return [];
      },
      async createEnvVar() {
        calls.push("createEnvVar");
      },
      async projectUrls() {
        calls.push("projectUrls");
        return { productionUrl: "https://snapnotes.vercel.app" };
      },
    },
  };
  return { clients, calls };
}

test("on the control plane: a refused repository then a retry launches the project, its marathon with the screens, and its ideas", async () => {
  const github = new FakeGitHub();
  const creations: string[] = [];
  let refuse = true;
  const creator: RepositoryCreator = {
    async create({ owner, name }) {
      creations.push(`${owner}/${name}`);
      if (refuse) throw new GitHubError(`GitHub refused to create ${owner}/${name} (403)`, 403);
      github.empty = true;
      return { status: "created", url: `https://github.com/${owner}/${name}` };
    },
  };
  const hosting = fakeVercel();
  const published: string[] = [];
  const publishMockup = async (mockup: ExplorationMockup): Promise<MissionAttachment> => {
    published.push(mockup.title);
    return { url: `https://abc123.public.blob.vercel-storage.com/missions/${mockup.id}.html`, name: `${mockup.title}.html`, contentType: "text/html", size: mockup.html.length };
  };
  const harness = createHarness({ github, repositoryCreator: creator, provisioning: hosting.clients, publishMockup });
  await harness.service.updateTeam(OWNER, simulationTeam());
  const ports = controlServiceLaunchPorts(harness.service, OWNER, true);

  const failed = await runProjectLaunch(launchInput(), ports);
  assert.equal(failed.status === "failed" && failed.step, "create_repo");
  assert.match(failed.status === "failed" ? failed.message : "", /refused to create acme\/snapnotes/);
  assert.equal(hosting.calls.length, 0, "provisioning has not started");
  const [project] = await harness.store.listProjects(OWNER);
  assert.equal(project.repository, undefined);
  assert.deepEqual(await harness.store.listMissions(project.id), [], "no marathon");

  refuse = false;
  const launched = await runProjectLaunch(launchInput(), ports, failed.state);
  assert.equal(launched.status, "launched");
  assert.equal((await harness.store.listProjects(OWNER)).length, 1, "the project is not created again");
  assert.deepEqual(creations, ["acme/snapnotes", "acme/snapnotes"], "through the repository-creation flow");

  const saved = (await harness.store.getProject(project.id))!;
  assert.match(saved.brief, /Students turn their screenshots into searchable notes\./);
  assert.match(saved.brief, /- Upload a screenshot\n- Search the notes/);
  assert.deepEqual(saved.techStack, ["Next.js", "Vercel"]);
  assert.deepEqual(saved.repository, { owner: "acme", name: "snapnotes", defaultBranch: "main" });
  assert.equal(github.empty, false, "Kairen made the repository's first commit");
  assert.ok(hosting.calls.includes("createProject"));
  assert.equal(saved.productionUrl, "https://snapnotes.vercel.app", "provisioning is done");

  const missions = await harness.store.listMissions(project.id);
  assert.equal(missions.length, 1, "the marathon is the only mission: milestones are ideas");
  const [marathon] = missions;
  assert.deepEqual(launched.state.marathon, { id: marathon.id, number: marathon.number });
  assert.ok(marathon.marathon);
  assert.deepEqual(marathon.attachments?.map((attachment) => attachment.name), ["Accueil.html", "Recherche.html"]);
  assert.deepEqual(published, ["Accueil", "Recherche"]);
  for (const heading of ["Vision", "Scope", "Out of scope", "Architecture", "Milestones"]) assert.match(marathon.marathon.brief, new RegExp(`## ${heading}\\n`));
  assert.match(marathon.marathon.brief, /1\. Upload a screenshot\n2\. Search the notes/);

  const ideas = (await harness.service.ideas(OWNER)).filter((idea) => idea.projectSlug === saved.slug);
  assert.deepEqual(ideas.map((idea) => idea.title).sort(), ["A paid plan", "Offline mode", "Sharing with classmates"]);
});

test("on the control plane without marathons: the launch reaches its end, with the MVP in an open exploration and no mission", async () => {
  const github = new FakeGitHub();
  const creator: RepositoryCreator = {
    async create({ owner, name }) {
      github.empty = true;
      return { status: "created", url: `https://github.com/${owner}/${name}` };
    },
  };
  const harness = createHarness({ github, repositoryCreator: creator, provisioning: fakeVercel().clients });
  await harness.service.updateTeam(OWNER, simulationTeam());
  process.env.FEATURE_FLAG_MARATHON = "false";
  try {
    // As long as a brief can be: its question still fits an exploration's message.
    const brief = readyBrief();
    brief.sections.mvpScope!.items!.push(...Array.from({ length: 18 }, (_, index) => `${index} `.padEnd(300, "x")));
    brief.sections.outOfScope!.items = Array.from({ length: 20 }, (_, index) => `${index} `.padEnd(300, "y"));
    const launched = await runProjectLaunch(launchInput(brief), controlServiceLaunchPorts(harness.service, OWNER, false));
    assert.equal(launched.status, "launched", launched.status === "failed" ? launched.message : "");
    assert.equal(launched.state.withoutMarathon, true);
    assert.equal(launched.state.marathon, undefined);
    const { project, exploration } = launched.state;
    assert.deepEqual(await harness.store.listMissions(project!.id), []);
    const saved = (await harness.store.listExplorations(project!.id)).find((candidate) => candidate.number === exploration!.number);
    assert.equal(saved?.status, "open");
    assert.match(saved!.messages[0].content, /- Upload a screenshot\n- Search the notes/, "the brief is in the conversation a mission or a plan is drafted from");
    assert.match(saved!.messages[0].content, /the whole brief is in the project's settings/);
    assert.ok(saved!.messages.some((entry) => entry.mockups?.length === 2), "with the screens");
    assert.equal((await harness.service.ideas(OWNER)).length, 3);
  } finally {
    process.env.FEATURE_FLAG_MARATHON = "true";
  }
});
