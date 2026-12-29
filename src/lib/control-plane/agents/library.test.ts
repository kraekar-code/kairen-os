import assert from "node:assert/strict";
import test from "node:test";
import type { AgentArticle, TeamAssignment } from "../domain/types";
import { ValidationError } from "../service";
import { RevisionConflictError } from "../store/store";
import { createHarness, OWNER } from "../test-harness";
import { agentNature, FLOW_STAGES, ON_REQUEST_ROLES, ROLE_SHEETS } from "./flow";
import { ARTICLE_MAX_CHARS, LIBRARY_MAX_ARTICLES, LibraryError, SEAT_LIBRARY_MAX_CHARS, teamWithLibrary, withArticle, withArticleRole } from "./library";
import { TEAM_ROLES } from "./catalog";
import { withSeatInstructions } from "./seat-instructions";

const STAMP = { id: "a1", now: "2026-12-01T00:00:00.000Z" };
const SKILL = { kind: "skill", title: " Check\naccessibility ", content: "  Tab through the page.  ", roles: ["qa", "merge", "assistant", "nobody"] };
const field = (name: string) => (error: unknown) => error instanceof LibraryError && error.field === name;

test("an article is trimmed, its title kept on one line, and given only to roles that send it to a model", () => {
  const [article] = withArticle([], SKILL, STAMP);
  assert.deepEqual(article, { id: "a1", kind: "skill", title: "Check accessibility", content: "Tab through the page.", roles: ["qa"], updatedAt: STAMP.now });
  const [edited] = withArticle([article], { ...SKILL, id: "a1", title: "Accessibility", roles: ["code_review", "qa"] }, { id: "unused", now: "2026-12-02T00:00:00.000Z" });
  assert.deepEqual([edited.id, edited.title, edited.roles], ["a1", "Accessibility", ["qa", "code_review"]]);
});

test("an article that is empty, too long, given to nobody, deleted meanwhile or one too many is refused with its field", () => {
  assert.throws(() => withArticle([], { ...SKILL, title: " " }, STAMP), field("title"));
  assert.throws(() => withArticle([], { ...SKILL, content: " " }, STAMP), field("content"));
  assert.throws(() => withArticle([], { ...SKILL, content: "x".repeat(ARTICLE_MAX_CHARS + 1) }, STAMP), field("content"));
  assert.throws(() => withArticle([], { ...SKILL, roles: ["merge"] }, STAMP), field("roles"));
  assert.throws(() => withArticle([], { ...SKILL, id: "gone" }, STAMP), field("title"));
  assert.throws(() => withArticle([], { ...SKILL, kind: "other" }, STAMP), LibraryError);
  const full = Array.from({ length: LIBRARY_MAX_ARTICLES }, (_, index): AgentArticle => ({ id: `f${index}`, kind: "knowledge", title: "T", content: "c", roles: [], updatedAt: STAMP.now }));
  assert.throws(() => withArticle(full, SKILL, STAMP), field("title"));
});

test("one agent never carries more than its limit, whether an article is written for it or turned on", () => {
  const long = (id: string, roles: AgentArticle["roles"]): AgentArticle => ({ id, kind: "knowledge", title: "T", content: "x".repeat(ARTICLE_MAX_CHARS), roles, updatedAt: STAMP.now });
  assert.ok(ARTICLE_MAX_CHARS * 3 > SEAT_LIBRARY_MAX_CHARS);
  const library = [long("1", ["qa"]), long("2", ["qa"]), long("3", ["developer"])];
  assert.throws(() => withArticleRole(library, "3", "qa", true), /Nina would carry 24,003 characters/);
  assert.deepEqual(withArticleRole(library, "1", "qa", false)[0].roles, []);
  assert.throws(() => withArticleRole(library, "1", "merge", true), field("roles"));
});

test("the prompt is Kairen's role, then the skills, the knowledge and the owner's instructions; a seat on rules takes none", () => {
  const library: AgentArticle[] = [
    { id: "k", kind: "knowledge", title: "Customers", content: "Dentists.", roles: ["qa", "coordinator"], updatedAt: STAMP.now },
    { id: "s", kind: "skill", title: "Accessibility", content: "Tab through.", roles: ["qa"], updatedAt: STAMP.now },
  ];
  const team: TeamAssignment[] = [{ role: "qa", agentId: "claude", instructions: "Be strict." }, { role: "merge", agentId: "kairen" }, { role: "coordinator", agentId: "kairen" }];
  const [qa, merge, coordinator] = teamWithLibrary({ team, library });
  const prompt = withSeatInstructions("ROLE", qa);
  const order = ["ROLE", "## Skills", "### Accessibility\nTab through.", "## Knowledge", "### Customers\nDentists.", "Be strict."].map((part) => prompt.indexOf(part));
  assert.ok(order.every((index) => index >= 0) && order.every((index, position) => position === 0 || index > order[position - 1]), prompt);
  assert.equal(merge.articles, undefined);
  assert.equal(withSeatInstructions("ROLE", coordinator), "ROLE");
});

test("the owner's library is saved with the team, reaches every project's seats, survives a seat change, and refuses a stale save", async () => {
  const harness = await createHarness();
  await harness.createProject();
  const before = await harness.service.ownerTeam(OWNER);
  const saved = await harness.service.saveArticle(OWNER, { ...SKILL, roles: ["qa", "developer"] }, before.revision);
  const [project] = await harness.service.listProjects(OWNER);
  const { id, updatedAt } = saved.library![0];
  assert.deepEqual(project.team.find((seat) => seat.role === "qa")?.articles, [{ id, kind: "skill", title: "Check accessibility", content: "Tab through the page.", updatedAt }]);
  assert.ok(saved.team.every((seat) => !("articles" in seat)), "stored once, never on the seats");
  await assert.rejects(harness.service.saveArticle(OWNER, SKILL, before.revision), RevisionConflictError);
  await assert.rejects(harness.service.saveArticle(OWNER, { ...SKILL, title: "" }, saved.revision), (error: unknown) => error instanceof ValidationError && error.field === "title");

  const instructed = await harness.service.updateSeatInstructions(OWNER, "developer", "Small commits.", saved.revision);
  assert.equal(instructed.library?.length, 1, "changing a seat keeps the library");
  assert.ok(instructed.team.every((seat) => !("articles" in seat)));
  const off = await harness.service.setArticleRole(OWNER, saved.library![0].id, "qa", false, instructed.revision);
  assert.deepEqual(off.library![0].roles, ["developer"]);
  const gone = await harness.service.deleteArticle(OWNER, saved.library![0].id, off.revision);
  assert.deepEqual(gone.library, []);
  assert.equal((await harness.service.listProjects(OWNER))[0].team.find((seat) => seat.role === "developer")?.articles, undefined);
});

test("the flow and the on-request list hold each role once, the Coordinator beside them, and every role has a sheet", () => {
  const drawn = [...FLOW_STAGES.flatMap((stage) => stage.roles), ...ON_REQUEST_ROLES, "coordinator"];
  assert.equal(new Set(drawn).size, drawn.length);
  for (const role of TEAM_ROLES) {
    assert.ok(drawn.includes(role), role);
    assert.ok(ROLE_SHEETS[role].can.length && ROLE_SHEETS[role].cannot.length, role);
  }
});

test("a seat's nature is what really runs: a merge is always rules, Veqi works in a loop, a stand-in says so", () => {
  const agents = [{ id: "claude", kind: "language_model" }, { id: "claude-code", kind: "coding_agent" }, { id: "kairen", kind: "rules" }, { id: "simulation", kind: "simulation" }] as const;
  const nature = (role: TeamAssignment["role"], agentId: string) => agentNature({ role, agentId }, agents);
  assert.deepEqual([nature("qa", "claude"), nature("qa", "claude-code"), nature("merge", "kairen"), nature("assistant", "claude"), nature("qa", "simulation"), nature("qa", "gone"), agentNature(undefined, agents)], ["specialist", "autonomous", "rules", "autonomous", "simulated", undefined, undefined]);
});
