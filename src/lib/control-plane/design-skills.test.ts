import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import type { DesignInput, MockupInput } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import { createLanguageModelProvider } from "./agents/language-model";
import { DESIGN_SKILLS_MAX, DESIGN_SKILLS_MAX_CHARS, designSkillsFor, isDesignSkillName, parseSkill, readDesignSkills } from "./design-skills";
import { FakeGitHub } from "./github/fake";
import { createHarness } from "./test-harness";
import { makeMission, makeProject } from "./testing";

/** Product Design follows the repository's Claude Code design skills. */

const SKILL = `---
name: frontend-design
description: "Distinctive interfaces, not generic ones"
---

# Frontend design
Pick one bold direction and keep it.`;

test("a skill is a design skill when a design, ui or ux word is in its name", () => {
  for (const name of ["frontend-design", "design-system", "ui-guidelines", "ux-copy", "UI", "web_ui"]) assert.equal(isDesignSkillName(name), true, name);
  for (const name of ["update-openai-prices", "build", "guide", "luxury", "designer-notes"]) assert.equal(isDesignSkillName(name), false, name);
});

test("SKILL.md gives its frontmatter's name and description and the body without the frontmatter", () => {
  assert.deepEqual(parseSkill("dir", SKILL), { name: "frontend-design", description: "Distinctive interfaces, not generic ones", text: "# Frontend design\nPick one bold direction and keep it." });
  assert.deepEqual(parseSkill("ui-rules", "Use 8 px spacing."), { name: "ui-rules", description: "", text: "Use 8 px spacing." });
});

test("only the design skills on the default branch are read, in name order, without the other skills", async () => {
  const github = new FakeGitHub();
  github.setFile(".claude/skills/ui-rules/SKILL.md", "Use 8 px spacing.");
  github.setFile(".claude/skills/frontend-design/SKILL.md", SKILL);
  github.setFile(".claude/skills/frontend-design/reference.md", "not read");
  github.setFile(".claude/skills/update-openai-prices/SKILL.md", "Refresh the prices.");
  github.setFile(".claude/skills/ux-empty/SKILL.md", "---\nname: ux-empty\n---\n");
  github.setFile(".claude/skills/design-other/SKILL.md", "On another branch.", "feature");
  const skills = await readDesignSkills(github, "main");
  assert.deepEqual(skills.map((skill) => skill.name), ["frontend-design", "ui-rules"]);
  assert.ok(!skills.some((skill) => skill.text.includes("not read")));
  assert.deepEqual(await readDesignSkills(undefined, "main"), []);
});

test(`at most ${DESIGN_SKILLS_MAX} skills and ${DESIGN_SKILLS_MAX_CHARS} characters reach the prompt`, async () => {
  const github = new FakeGitHub();
  for (let index = 0; index < DESIGN_SKILLS_MAX + 2; index += 1) github.setFile(`.claude/skills/design-${index}/SKILL.md`, "x".repeat(DESIGN_SKILLS_MAX_CHARS / 2 + 1));
  const skills = await readDesignSkills(github, "main");
  assert.equal(skills.length, 2);
  assert.equal(skills[0].text.length, DESIGN_SKILLS_MAX_CHARS / 2 + 1);
  assert.match(skills[1].text, /\(truncated\)$/);
  assert.equal(skills[1].text.length, DESIGN_SKILLS_MAX_CHARS / 2 - 1 + "\n(truncated)".length);

  const many = new FakeGitHub();
  for (let index = 0; index < DESIGN_SKILLS_MAX + 2; index += 1) many.setFile(`.claude/skills/design-${index}/SKILL.md`, `Rule ${index}`);
  assert.equal((await readDesignSkills(many, "main")).length, DESIGN_SKILLS_MAX);
});

test("a failed read is reported and the call goes ahead without skills", async () => {
  const github = new FakeGitHub();
  github.listDirectory = async () => {
    throw new Error("GitHub GET failed: 500");
  };
  const errors: string[] = [];
  assert.deepEqual(await designSkillsFor(makeProject(), github, (message) => errors.push(message)), {});
  assert.deepEqual(errors, ["GitHub GET failed: 500"]);
});

class RecordingAdapter implements ModelAdapter {
  readonly provider = "anthropic" as const;
  readonly requests: ModelRequest<unknown>[] = [];
  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.requests.push(request as ModelRequest<unknown>);
    throw new Error("recorded");
  }
}

test("the design and drawMockup prompts hold '## Design skills' with each skill, and none without skills", async () => {
  const registry = new ModelRegistry([{ id: "opus", label: "Opus", provider: "anthropic", model: "claude-opus-5-5", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }]);
  const spec = { summary: "Restyle the card", acceptanceCriteria: ["The card shows the title"], impactedAreas: ["src/Card.tsx"], designRequired: true, strategy: "", outOfScope: [] };
  const prompts = async (skills: MockupInput["skills"]) => {
    const adapter = new RecordingAdapter();
    const provider = createLanguageModelProvider(new ModelGateway(registry, [adapter]));
    const context = { project: makeProject(), assignment: { role: "product_design" as const, agentId: "claude" }, model: "opus" };
    const extra = skills ? { skills } : {};
    await provider.design!(context, { mission: makeMission(7), spec, ...extra }).catch(() => undefined);
    await provider.drawMockup!(context, { exploration: { number: 1, title: "t" }, messages: [{ author: "explorer", content: "answer" }], brief: "A card", answer: "answer", files: [], ...extra } as MockupInput).catch(() => undefined);
    return adapter.requests.map((request) => request.user);
  };
  const withSkills = await prompts([parseSkill("frontend-design", SKILL)]);
  assert.equal(withSkills.length, 2);
  for (const prompt of withSkills) {
    assert.match(prompt, /## Design skills\n/);
    assert.match(prompt, /### frontend-design\nDistinctive interfaces, not generic ones\n\n# Frontend design\nPick one bold direction/);
  }
  for (const prompt of await prompts(undefined)) assert.doesNotMatch(prompt, /Design skills/);
});

test("a mission's design pass gets the repository's design skills", async () => {
  const github = new FakeGitHub();
  github.setFile(".claude/skills/ui-rules/SKILL.md", "Use 8 px spacing.");
  const designs: DesignInput[] = [];
  const simulation = createSimulationProvider();
  const harness = createHarness({
    github,
    providers: {
      simulation: {
        ...simulation,
        async design(context, input) {
          designs.push(input);
          return simulation.design!(context, input);
        },
      },
    },
  });
  const project = await harness.createProject();
  await harness.request(project, "Redesign the settings screen so the save button sits at the bottom of the page");
  assert.equal(designs.length, 1);
  // Kairen's own frontend-design skill, written by the project's sync, comes along, without its marker line.
  assert.deepEqual(designs[0].skills?.map((skill) => skill.name), ["frontend-design", "ui-rules", "ui-style-explorer"]);
  assert.deepEqual(designs[0].skills?.[1], { name: "ui-rules", description: "", text: "Use 8 px spacing." });
  assert.doesNotMatch(designs[0].skills?.[0].text ?? "", /Managed by Kairen/);
});
