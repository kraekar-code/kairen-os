import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import type { DevelopmentInput, MockupInput, RefinementInput, ValidationInput } from "./agents/contracts";
import { developmentInstructions } from "./agents/github-coding-agent";
import { createLanguageModelProvider } from "./agents/language-model";
import { designSystemOf } from "./design-system";
import { makeMission, makeProject, makePullRequest } from "./testing";

class RecordingAdapter implements ModelAdapter {
  readonly provider = "anthropic" as const;
  readonly requests: ModelRequest<unknown>[] = [];
  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.requests.push(request as ModelRequest<unknown>);
    // The output is not the point: the request is recorded before anything is validated.
    throw new Error("recorded");
  }
}

const registry = new ModelRegistry([{ id: "opus", label: "Opus", provider: "anthropic", model: "claude-opus-5-5", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }]);
const DESIGN_TEXT = "# Kairen design\nTokens: accent-strong, surface. Radii: rounded-card.\n\n# Responsive\nMobile first.";
const spec = { summary: "Restyle the card", acceptanceCriteria: ["It looks right"], impactedAreas: ["src/Card.tsx"], designRequired: true, strategy: "", outOfScope: [] };

async function prompts(designSystem: { path: string; text: string } | undefined) {
  const adapter = new RecordingAdapter();
  const provider = createLanguageModelProvider(new ModelGateway(registry, [adapter]));
  const project = makeProject();
  const mission = makeMission(7);
  const context = (role: "product_owner" | "product_design") => ({ project, assignment: { role, agentId: "claude" }, model: "opus" });
  const refinement: RefinementInput = {
    mission,
    answers: [],
    otherMissions: [],
    openIssues: [],
    openPullRequests: [],
    repositoryPaths: ["src/Card.tsx"],
    ...(designSystem ? { designSystem } : {}),
  };
  const mockup = { exploration: { number: 1, title: "t" }, messages: [{ author: "explorer", content: "answer" }], brief: "A card", answer: "answer", files: [], ...(designSystem ? { designSystem } : {}) } as MockupInput;
  await provider.refine!(context("product_owner"), refinement).catch(() => undefined);
  await provider.design!(context("product_design"), { mission, spec, ...(designSystem ? { designSystem } : {}) }).catch(() => undefined);
  await provider.drawMockup!(context("product_design"), mockup).catch(() => undefined);
  // The refinement's design system sits in the cached context; the others' in the request.
  return adapter.requests.map((request) => [request.context, request.user].filter(Boolean).join("\n\n"));
}

test("with a design system, the refine, design and drawMockup prompts hold '## Design system' and the stored text", async () => {
  const [refine, design, mockup] = await prompts({ path: "design/", text: DESIGN_TEXT });
  for (const prompt of [refine, design, mockup]) {
    assert.match(prompt, /## Design system\n/);
    assert.ok(prompt.includes(DESIGN_TEXT));
  }
  assert.match(design, /uiRequirements/);
  assert.match(refine, /uiRequirements/);
  assert.match(mockup, /colors, radii, spacing and mobile rules/);
});

test("without a design system, those prompts carry no design system section", async () => {
  const withNone = await prompts(undefined);
  assert.equal(withNone.length, 3);
  for (const prompt of withNone) assert.doesNotMatch(prompt, /Design system/);
  const withEmpty = await prompts({ path: "design/", text: "  " });
  assert.deepEqual(withEmpty, withNone);
});

test("only a design system that was read reaches the agents", () => {
  const base = makeProject();
  const snapshot = { path: "design/", text: DESIGN_TEXT, chars: DESIGN_TEXT.length, truncated: false, readAt: "2026-01-01T00:00:00Z" };
  assert.deepEqual(designSystemOf({ ...base, designSystem: { ...snapshot, status: "found" } }), { path: "design/", text: DESIGN_TEXT });
  assert.ok(designSystemOf({ ...base, designSystem: { ...snapshot, status: "truncated", truncated: true } }));
  assert.equal(designSystemOf({ ...base, designSystem: { ...snapshot, text: "", chars: 0, status: "absent" } }), undefined);
  assert.equal(designSystemOf(base), undefined);
});

const development = (designSystem?: { path: string }): DevelopmentInput => ({ mission: makeMission(3), spec, branch: "kairen/mission-3", feedback: [], ...(designSystem ? { designSystem } : {}) });

test("the Developer is told to read the design system and avoid hardcoded colors only when there is one", () => {
  const with_ = developmentInstructions("Claude Code:", development({ path: "design/" }), "main", "kairen/mission-3");
  assert.match(with_, /design\/README\.md/);
  assert.match(with_, /design\/responsive\.md/);
  assert.match(with_, /Do not hardcode colors/);
  const without = developmentInstructions("Claude Code:", development(), "main", "kairen/mission-3");
  assert.doesNotMatch(without, /README\.md|responsive\.md|hardcode/);
  const custom = developmentInstructions("@claude", development({ path: "src/ds/" }), "main");
  assert.match(custom, /src\/ds\/README\.md/);
});

test("the review prompt lists the hardcoded colors as Kairen's own remarks, and the verdict's findings come from the model alone", async () => {
  const adapter = new RecordingAdapter();
  const provider = createLanguageModelProvider(new ModelGateway(registry, [adapter]));
  const input: ValidationInput = { mission: makeMission(2), spec, pullRequest: makePullRequest(1), diff: "+x", hardcodedColors: [{ file: "src/Card.tsx", line: 4, color: "#ff0000" }] };
  await provider.review!({ project: makeProject(), assignment: { role: "code_review", agentId: "claude" }, model: "opus" }, input).catch(() => undefined);
  assert.match(adapter.requests[0].user, /## Hardcoded colors added[\s\S]*#ff0000[\s\S]*src\/Card\.tsx:4/);
  const plain = new RecordingAdapter();
  await createLanguageModelProvider(new ModelGateway(registry, [plain])).review!({ project: makeProject(), assignment: { role: "code_review", agentId: "claude" }, model: "opus" }, { ...input, hardcodedColors: undefined }).catch(() => undefined);
  assert.doesNotMatch(plain.requests[0].user, /Hardcoded colors/);
});
