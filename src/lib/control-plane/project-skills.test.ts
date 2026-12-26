import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { isDesignSkillName, parseSkill } from "./design-skills";
import { FakeGitHub } from "./github/fake";
import { GitHubError } from "./github/port";
import { frontendDesignSkill, isManagedSkill, MANAGED_SKILL_MARKER, projectSkills, SKILLS_BRANCH, syncProjectSkills, uiStyleExplorerSkill } from "./github/project-skills";
import { createHarness } from "./test-harness";

/** Kairen keeps its Claude Code skills in every project's repository. */

const PATH = ".claude/skills/frontend-design/SKILL.md";

test("the frontend-design template starts with its frontmatter, is marked as Kairen's and points at the project's design system", () => {
  const skill = frontendDesignSkill("docs/ui/");
  assert.match(skill, /^---\nname: frontend-design\ndescription: .+\n---\n<!-- Managed by Kairen: /);
  assert.ok(isManagedSkill(skill));
  assert.ok(skill.includes("`docs/ui/README.md`") && skill.includes("`docs/ui/responsive.md`") && skill.includes("`docs/ui/tokens.json`"));
  assert.doesNotMatch(skill, /ui\.tsx|buttonClass|Kairen's screens/, "nothing of Kairen's own UI");
  assert.equal(isManagedSkill("---\nname: frontend-design\n---\nOur own rules."), false);
  // Product Design reads the skill without the marker line.
  assert.doesNotMatch(parseSkill("frontend-design", skill).text, new RegExp(MANAGED_SKILL_MARKER));
});

test("every project gets the ui-style-explorer skill, which Product Design reads and Kairen's own repository carries word for word", () => {
  const skill = uiStyleExplorerSkill();
  assert.match(skill, /^---\nname: ui-style-explorer\ndescription: .+\n---\n<!-- Managed by Kairen: /);
  assert.ok(isManagedSkill(skill));
  assert.ok(isDesignSkillName("ui-style-explorer"));
  assert.ok(["Claymorphism", "Neo-Brutalism", "Glassmorphism", "Swiss Design", "Wabi-Sabi"].every((style) => skill.includes(style)));
  assert.deepEqual(
    projectSkills("design/").map((entry) => entry.path),
    [".claude/skills/frontend-design/SKILL.md", ".claude/skills/ui-style-explorer/SKILL.md"],
  );
  assert.equal(readFileSync(".claude/skills/ui-style-explorer/SKILL.md", "utf8"), skill);
});

test("a missing skill is committed on the default branch, then left alone while it is up to date", async () => {
  const github = new FakeGitHub();
  const skills = projectSkills("design/").slice(0, 1);
  const [added] = await syncProjectSkills(github, skills);
  assert.equal(added.status, "installed");
  assert.equal((await github.getFile(PATH, "main"))?.content, skills[0].content);
  assert.deepEqual(github.fileCommits.map((commit) => [commit.path, commit.branch]), [[PATH, "main"]]);

  assert.deepEqual(await syncProjectSkills(github, skills), [{ name: "frontend-design", status: "ready" }]);
  assert.equal(github.fileCommits.length, 1, "no commit when nothing changed");
});

test("Kairen's outdated skill is updated; the owner's own skill, without the marker, is never touched", async () => {
  const github = new FakeGitHub();
  const skills = projectSkills("design/").slice(0, 1);
  github.setFile(PATH, skills[0].content.replace("One focus per screen", "An older rule"));
  const [updated] = await syncProjectSkills(github, skills);
  assert.equal(updated.status, "updated");
  assert.equal((await github.getFile(PATH, "main"))?.content, skills[0].content);

  const own = "---\nname: frontend-design\ndescription: Ours\n---\nOur own rules.";
  const mine = new FakeGitHub();
  mine.setFile(PATH, own);
  assert.deepEqual(await syncProjectSkills(mine, skills), [{ name: "frontend-design", status: "ready" }]);
  assert.equal((await mine.getFile(PATH, "main"))?.content, own);
  assert.equal(mine.fileCommits.length, 0);
});

test("an empty repository is skipped; a protected branch gets a pull request Kairen merges; a refused write is blocked", async () => {
  const empty = new FakeGitHub();
  empty.empty = true;
  assert.deepEqual(await syncProjectSkills(empty, projectSkills("design/").slice(0, 1)), [{ name: "frontend-design", status: "skipped" }]);
  assert.equal(empty.fileCommits.length, 0);

  const protectedRepo = new FakeGitHub();
  protectedRepo.protectedBranches.add("main");
  const [proposed] = await syncProjectSkills(protectedRepo, projectSkills("design/").slice(0, 1));
  assert.equal(proposed.status, "installed");
  assert.deepEqual(protectedRepo.fileCommits.map((commit) => commit.branch), [SKILLS_BRANCH]);
  assert.equal(protectedRepo.merges.length, 1);
  assert.ok(await protectedRepo.getFile(PATH, "main"), "the merged pull request put the skill on main");

  const forbidden = new FakeGitHub();
  forbidden.putFile = async () => {
    throw new GitHubError("GitHub PUT /repos/acme/snapnotes/contents/x failed: 403 Resource not accessible by integration", 403);
  };
  const [blocked] = await syncProjectSkills(forbidden, projectSkills("design/").slice(0, 1));
  assert.equal(blocked.status, "blocked");
  assert.match(blocked.status === "blocked" ? blocked.message : "", /Contents: Read and write/);
});

test("syncing a project writes the skill and says so in the activity feed; a refused write is shown only on a sync the human asked for", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const created = await harness.createProject();
  const project = await harness.store.updateProject({ ...created, settings: { ...created.settings, designSystemPath: "docs/ui/" } });
  await harness.orchestrator.syncProject(project, true);
  const skill = await github.getFile(PATH, "main");
  assert.ok(skill?.content.includes("`docs/ui/README.md`"), "the template follows the project's design system path");
  const messages = (await harness.store.listActivity([project.id])).map((activity) => activity.message);
  assert.ok(messages.includes(`Added the frontend-design skill for Claude Code (${PATH})`), messages.join("\n"));

  const refused = new FakeGitHub();
  refused.putFile = async () => {
    throw new GitHubError("GitHub PUT /repos/acme/snapnotes/contents/x failed: 403 Resource not accessible by integration", 403);
  };
  const other = createHarness({ github: refused });
  const blocked = await other.createProject();
  await other.orchestrator.syncProject((await other.store.getProject(blocked.id))!, false);
  const quiet = (await other.store.listActivity([blocked.id])).filter((activity) => activity.message.includes("frontend-design skill"));
  assert.equal(quiet.length, 0, "a background sync only logs it");
  await other.orchestrator.syncProject((await other.store.getProject(blocked.id))!, true);
  const shown = (await other.store.listActivity([blocked.id])).filter((activity) => activity.message.includes("frontend-design skill"));
  assert.equal(shown.length, 1);
  assert.match(shown[0].message, /^Could not keep the frontend-design skill up to date: /);
  assert.equal(shown[0].tone, "warning");
});
