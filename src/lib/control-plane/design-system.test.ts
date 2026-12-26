import assert from "node:assert/strict";
import test from "node:test";
import { designSystemStatusLine, isStyleFile, leavesDesignSystemStale, normalizeDesignSystemPath } from "./design-system";
import { designSystemNotice } from "./overview";
import { DESIGN_SYSTEM_MAX_CHARS, type Project } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { ValidationError, type ProjectSettingsInput } from "./service";
import { RevisionConflictError } from "./store/store";
import { createHarness, OWNER, simulationTeam } from "./test-harness";

/** The project's design system, read from its repository (Kairen Mission #89). */

function settingsOf(project: Project, extra: Partial<ProjectSettingsInput> = {}): ProjectSettingsInput {
  const repository = project.repository ? `${project.repository.owner}/${project.repository.name}` : "";
  return { repository, defaultBranch: project.repository?.defaultBranch, name: project.name, description: project.description, brief: project.brief, knowledge: project.knowledge, techStack: project.techStack.join(", "), currentVersion: project.currentVersion, ...extra };
}

test("a path is normalized to a directory with a trailing slash; empty is design/; escapes are refused", () => {
  assert.equal(normalizeDesignSystemPath(""), "design/");
  assert.equal(normalizeDesignSystemPath(undefined), "design/");
  assert.equal(normalizeDesignSystemPath(" ./docs/ui "), "docs/ui/");
  assert.equal(normalizeDesignSystemPath("/brand//"), "brand/");
  assert.equal(normalizeDesignSystemPath("../secrets"), undefined);
  assert.equal(normalizeDesignSystemPath("a/../b"), undefined);
  assert.equal(normalizeDesignSystemPath("a?b"), undefined);
});

test("a project stored without the setting loads with design/ and no snapshot", async () => {
  const harness = createHarness({ github: new FakeGitHub() });
  const project = await harness.createProject();
  const stored = await harness.store.getProject(project.id);
  assert.equal(stored?.settings.designSystemPath, undefined);
  assert.equal(stored?.designSystem, undefined);
  assert.equal(designSystemStatusLine(stored!), "Not read yet: press Refresh");

  // Saving without the field keeps design/ and reads it.
  const saved = await harness.service.updateProject(OWNER, project.slug, settingsOf(project));
  assert.equal(saved.settings.designSystemPath, "design/");
  assert.equal(saved.designSystem?.status, "absent");
});

test("saving a new path stores it with the revision check and reads the design system there", async () => {
  const github = new FakeGitHub();
  github.setFile("docs/ui/README.md", "# Tokens\nUse the accent.");
  github.setFile("docs/ui/responsive.md", "Breakpoints: 640, 1024.");
  const harness = createHarness({ github });
  const project = await harness.createProject();

  const saved = await harness.service.updateProject(OWNER, project.slug, settingsOf(project, { designSystemPath: "docs/ui" }));
  assert.equal(saved.revision, project.revision + 1);
  assert.equal(saved.settings.designSystemPath, "docs/ui/");
  assert.equal(saved.designSystem?.status, "found");
  assert.equal(saved.designSystem?.path, "docs/ui/");
  assert.equal(saved.designSystem?.text, "# Tokens\nUse the accent.\n\nBreakpoints: 640, 1024.");
  assert.equal(saved.designSystem?.chars, saved.designSystem?.text.length);
  assert.match(designSystemStatusLine(saved), /^Found: 49 characters, read \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
  assert.deepEqual((await harness.store.getProject(project.id))?.designSystem, saved.designSystem);

  // A stale revision is refused by the store, as for every project write.
  await assert.rejects(harness.store.updateProject({ ...saved, revision: project.revision }), RevisionConflictError);
  await assert.rejects(harness.service.updateProject(OWNER, project.slug, settingsOf(project, { designSystemPath: "../x" })), ValidationError);
});

test("README.md alone is found; without README.md the design system is absent at the path", async () => {
  const github = new FakeGitHub();
  github.setFile("design/responsive.md", "orphan");
  const harness = createHarness({ github });
  const project = await harness.createProject();

  const absent = await harness.service.refreshDesignSystem(OWNER, project.slug);
  assert.equal(absent.designSystem?.status, "absent");
  assert.equal(absent.designSystem?.text, "");
  assert.equal(designSystemStatusLine(absent), "No design system found at design/");

  github.setFile("design/README.md", "# Design");
  const found = await harness.service.refreshDesignSystem(OWNER, project.slug);
  assert.equal(found.designSystem?.status, "found");
  assert.equal(found.designSystem?.text, "# Design\n\norphan");
});

test("a design system over 16,000 characters is stored capped at 16,000 and reported truncated", async () => {
  const github = new FakeGitHub();
  github.setFile("design/README.md", "a".repeat(10_000));
  github.setFile("design/responsive.md", "b".repeat(10_000));
  const harness = createHarness({ github });
  const project = await harness.createProject();

  const read = await harness.service.refreshDesignSystem(OWNER, project.slug);
  assert.equal(read.designSystem?.status, "truncated");
  assert.equal(read.designSystem?.truncated, true);
  assert.equal(read.designSystem?.text.length, DESIGN_SYSTEM_MAX_CHARS);
  assert.equal(read.designSystem?.chars, DESIGN_SYSTEM_MAX_CHARS);
  assert.match(designSystemStatusLine(read), /truncated/);
});

test("without a repository the status asks to connect one", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  assert.equal(project.repository, undefined);

  const saved = await harness.service.updateProject(OWNER, project.slug, settingsOf(project));
  assert.equal(saved.designSystem?.status, "no_repository");
  assert.equal(designSystemStatusLine(saved), "Connect a repository to use a design system");
  assert.equal(designSystemStatusLine({ ...saved, designSystem: undefined }), "Connect a repository to use a design system");
});

test("a failed read keeps the snapshot of the same repository but never shows it for another one", async () => {
  const github = new FakeGitHub();
  github.setFile("design/README.md", "# Design of A");
  const harness = createHarness({ github });
  const project = await harness.createProject();
  const read = await harness.service.refreshDesignSystem(OWNER, project.slug);
  assert.equal(read.designSystem?.status, "found");

  github.getFile = async () => {
    throw new Error("GitHub unreachable");
  };
  const same = await harness.service.updateProject(OWNER, project.slug, settingsOf(read));
  assert.equal(same.designSystem?.text, "# Design of A");

  const switched = await harness.service.updateProject(OWNER, project.slug, settingsOf(same, { repository: "acme/other" }));
  assert.equal(switched.repository?.name, "other");
  assert.equal(switched.designSystem, undefined);
});

test("isStyleFile recognizes stylesheets, Tailwind configs and components only", () => {
  for (const file of ["src/app/globals.css", "styles/main.css", "tailwind.config.ts", "tailwind.config.js", "web/tailwind.config.mjs", "src/components/control/ui.tsx"]) assert.equal(isStyleFile(file), true, file);
  for (const file of ["src/lib/service.ts", "README.md", "design/README.md", "src/app/page.tsx", "tailwind.config.ts.bak.txt", "src/componentsx/a.ts", "css"]) assert.equal(isStyleFile(file), false, file);
});

test("leavesDesignSystemStale needs a style file and no file under the design system folder", () => {
  assert.equal(leavesDesignSystemStale(["src/app/globals.css"], "design/"), true);
  assert.equal(leavesDesignSystemStale(["src/app/globals.css", "design/tokens.json"], "design/"), false);
  assert.equal(leavesDesignSystemStale(["src/lib/service.ts", "design/README.md"], "design/"), false);
  assert.equal(leavesDesignSystemStale(["src/lib/service.ts"], "design/"), false);
  assert.equal(leavesDesignSystemStale([], "design/"), false);
  assert.equal(leavesDesignSystemStale(["src/components/a.tsx", "design/x.md"], "styleguide/"), true);
  assert.equal(leavesDesignSystemStale(["src/components/a.tsx", "designs/x.md"], "design"), true);
});

/** Ships one mission whose PR changed `files`, with the design system found at design/; returns the project and its mission's PR. */
async function shipPullRequest(files: string[], withDesignSystem = true) {
  const github = new FakeGitHub();
  if (withDesignSystem) github.setFile("design/README.md", "# Design");
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam());
  await harness.service.refreshDesignSystem(OWNER, project.slug);
  const number = await harness.request(project, "Users cannot upload several screenshots. Fix this.");
  const mission = (await harness.store.getMissionByNumber(project.id, number))!;
  await harness.service.executeMerge(OWNER, project.slug, mission.id);
  await harness.settle(project);
  // The simulated team's PR does not exist on GitHub: the mission's PR becomes a real one of the fake, with the files under test.
  const shipped = (await harness.store.getMissionByNumber(project.id, number))!;
  const prNumber = github.openPullRequest({ title: "Restyle the upload button", body: "", branch: "restyle", files });
  const pr = { ...shipped.pullRequest!, number: prNumber, title: "Restyle the upload button", simulated: false };
  await harness.store.updateMission({ ...shipped, pullRequest: pr });
  const [release] = await harness.store.listReleases(project.id);
  await harness.service.approveRelease(OWNER, project.slug, release.id);
  return { harness, project, pr };
}

test("a release whose PR changed globals.css without design/ marks the design system stale and the Overview shows the PR", async () => {
  const { harness, project, pr } = await shipPullRequest(["src/app/globals.css"]);
  const stored = (await harness.store.getProject(project.id))!;
  assert.deepEqual(stored.designSystemStale, [{ number: pr.number, title: pr.title }]);
  const notice = designSystemNotice(stored);
  assert.equal(notice?.title, "Design system may be out of date");
  assert.deepEqual(notice?.pullRequests, [{ number: pr.number, title: pr.title }]);
});

test("no stale mark when the PR touched design/, no style file changed, or the project has no design system", async () => {
  for (const [files, withDesignSystem] of [
    [["src/app/globals.css", "design/tokens.json"], true],
    [["src/lib/service.ts"], true],
    [["src/app/globals.css"], false],
  ] as const) {
    const { harness, project } = await shipPullRequest([...files], withDesignSystem);
    const stored = (await harness.store.getProject(project.id))!;
    assert.equal(stored.designSystemStale, undefined);
    assert.equal(designSystemNotice(stored), undefined);
  }
});

test("createDesignSystemUpdateMission creates one Design mission citing the PRs and clears the notice", async () => {
  const { harness, project, pr } = await shipPullRequest(["src/app/globals.css"]);
  const created = await harness.service.createDesignSystemUpdateMission(OWNER, project.slug);
  assert.equal(created?.mission.title, "Update the design system");
  assert.equal(created?.mission.type, "design");
  assert.ok(created?.mission.request.includes(`#${pr.number}`));
  assert.ok(created?.mission.request.includes(pr.title));
  const stored = (await harness.store.getProject(project.id))!;
  assert.equal(stored.designSystemStale, undefined);
  assert.equal(designSystemNotice(stored), undefined);
  assert.equal(await harness.service.createDesignSystemUpdateMission(OWNER, project.slug), undefined);
  assert.equal((await harness.store.listMissions(project.id)).filter((mission) => mission.title === "Update the design system").length, 1);
});

test("approving a release reads the design system again", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam());
  const refreshed = await harness.service.refreshDesignSystem(OWNER, project.slug);
  assert.equal(refreshed.designSystem?.status, "absent");

  const number = await harness.request(project, "Users cannot upload several screenshots. Fix this.");
  const mission = (await harness.store.getMissionByNumber(project.id, number))!;
  await harness.service.executeMerge(OWNER, project.slug, mission.id);
  await harness.settle(project);
  const [release] = await harness.store.listReleases(project.id);

  // The release brought the design system in.
  github.setFile("design/README.md", "# Design after the release");
  await harness.service.approveRelease(OWNER, project.slug, release.id);

  const after = await harness.store.getProject(project.id);
  assert.equal(after?.currentVersion, release.version);
  assert.equal(after?.designSystem?.status, "found");
  assert.equal(after?.designSystem?.text, "# Design after the release");
});
