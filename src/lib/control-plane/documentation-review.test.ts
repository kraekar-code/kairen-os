import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import type { AgentCallContext, DocumentationReviewInput } from "./agents/contracts";
import { createLanguageModelProvider, DOCUMENTATION_REVIEW_PROMPT_CHARS } from "./agents/language-model";
import { createSimulationProvider } from "./agents/simulation";
import { makeProject } from "./testing";

const REGISTRY = [{ id: "anthropic.opus", label: "Claude Opus", provider: "anthropic" as const, model: "claude-opus", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }];

function scripted(output: unknown) {
  const requests: ModelRequest<unknown>[] = [];
  const adapter: ModelAdapter = {
    provider: "anthropic",
    async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
      requests.push(request as ModelRequest<unknown>);
      const parsed = request.response?.validate ? request.response.validate(output) : (output as T);
      return { output: parsed, rawText: JSON.stringify(output), provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: {} };
    },
  };
  return { provider: createLanguageModelProvider(new ModelGateway(new ModelRegistry(REGISTRY), [adapter])), requests };
}

const BRIEF = "# Snapnotes\n\nSnapnotes keeps notes for small teams.\n\n## Features\n- Write notes\n- Share notes by link";
const KNOWLEDGE = "- Use server actions.\n- Dates are stored in UTC.";

function context(): AgentCallContext {
  return { project: makeProject({ brief: BRIEF, knowledge: KNOWLEDGE }), assignment: { role: "product_owner", agentId: "claude" }, model: "anthropic.opus" };
}

function input(overrides: Partial<DocumentationReviewInput> = {}): DocumentationReviewInput {
  return {
    brief: BRIEF,
    knowledge: KNOWLEDGE,
    missions: [
      {
        number: 7,
        title: "Export notes as PDF",
        type: "feature",
        spec: { summary: "Notes can be exported as PDF.", acceptanceCriteria: ["An Export button downloads a PDF"], impactedAreas: ["src/export/"], designRequired: false, strategy: "", outOfScope: ["Word export"] },
        pullRequest: { number: 41, title: "Export notes as PDF", url: "https://github.com/o/r/pull/41", files: ["src/export/pdf.ts", "src/export/button.tsx"] },
      },
    ],
    ...overrides,
  };
}

// ----- simulation --------------------------------------------------------------------

test("the simulated documentation review leaves the documents as they are in the common case", async () => {
  const provider = createSimulationProvider();
  const output = await provider.reviewProjectDocumentation!(context(), input());
  assert.equal(output.changed, false);
  assert.equal(output.brief, undefined);
  assert.equal(output.knowledge, undefined);
  assert.match(output.summary, /^Simulated documentation review: 1 delivered mission read/);
});

test("the simulated documentation review appends a spec's Knowledge lines, once", async () => {
  const provider = createSimulationProvider();
  const delivered = input();
  delivered.missions[0].spec!.summary = "Notes can be exported as PDF.\nKnowledge: PDFs are rendered on the server.";
  const output = await provider.reviewProjectDocumentation!(context(), delivered);
  assert.equal(output.changed, true);
  assert.equal(output.brief, undefined);
  assert.equal(output.knowledge, `${KNOWLEDGE}\n- PDFs are rendered on the server.`);
  // Already known: nothing to add.
  const again = await provider.reviewProjectDocumentation!(context(), { ...delivered, knowledge: output.knowledge! });
  assert.equal(again.changed, false);
});

// ----- language model ---------------------------------------------------------------

test("the language-model documentation review sends the documents and delivered missions, and returns no change when none is proposed", async () => {
  const { provider, requests } = scripted({ changed: false, summary: "The release changes nothing the documents say.", briefEdits: [], knowledgeEdits: [] });
  const output = await provider.reviewProjectDocumentation!(context(), input());
  assert.deepEqual(output, { changed: false, summary: "The release changes nothing the documents say." });
  const [request] = requests;
  assert.equal(request.response?.name, "documentation_review");
  assert.match(request.system ?? "", /Targeted edits, never a rewrite/);
  assert.match(request.user, /## Current brief\n```markdown\n# Snapnotes/);
  assert.match(request.user, /## Current knowledge\n```markdown\n- Use server actions\./);
  assert.match(request.user, /### Mission #7 \[feature\]: Export notes as PDF\nPull request #41: Export notes as PDF\nFiles: src\/export\/pdf\.ts, src\/export\/button\.tsx\nSummary: Notes can be exported as PDF\./);
  assert.match(request.user, /- An Export button downloads a PDF/);
  // The prompt shows the documents: the context does not repeat them.
  assert.doesNotMatch(request.context ?? "", /Use server actions|## Brief/);
});

test("the language-model documentation review applies targeted edits and returns only the documents that changed", async () => {
  const { provider } = scripted({
    changed: true,
    summary: "Added PDF export to the features.",
    briefEdits: [{ find: "- Share notes by link", replace: "- Share notes by link\n- Export notes as PDF" }],
    knowledgeEdits: [],
  });
  const output = await provider.reviewProjectDocumentation!(context(), input());
  assert.equal(output.changed, true);
  assert.equal(output.brief, "# Snapnotes\n\nSnapnotes keeps notes for small teams.\n\n## Features\n- Write notes\n- Share notes by link\n- Export notes as PDF");
  assert.equal(output.knowledge, undefined);
  assert.equal(output.summary, "Added PDF export to the features.");

  // find "" appends to the document.
  const appended = await scripted({ changed: true, summary: "s", briefEdits: [], knowledgeEdits: [{ find: "", replace: "- PDFs are rendered on the server." }] }).provider.reviewProjectDocumentation!(context(), input());
  assert.equal(appended.knowledge, `${KNOWLEDGE}\n\n- PDFs are rendered on the server.`);
  assert.equal(appended.brief, undefined);

  // Edits that change nothing are no change.
  const same = await scripted({ changed: true, summary: "s", briefEdits: [{ find: "Write notes", replace: "Write notes" }], knowledgeEdits: [] }).provider.reviewProjectDocumentation!(context(), input());
  assert.deepEqual(same, { changed: false, summary: "s" });
});

test("the language-model documentation review refuses edits it cannot place and documents over the limit", async () => {
  const review = (briefEdits: unknown[]) => scripted({ changed: true, summary: "s", briefEdits, knowledgeEdits: [] }).provider.reviewProjectDocumentation!(context(), input());
  await assert.rejects(review([{ find: "Not in the brief", replace: "x" }]), /passage not found/);
  await assert.rejects(review([{ find: "notes", replace: "x" }]), /passage not unique/);
  await assert.rejects(review(Array.from({ length: 11 }, () => ({ find: "", replace: "y".repeat(3900) }))), /exceed 40000 characters/);
});

test("the documentation review prompt stays within its budget whatever the documents and missions weigh", async () => {
  const { provider, requests } = scripted({ changed: false, summary: "s", briefEdits: [], knowledgeEdits: [] });
  const huge = "x".repeat(39_000);
  const missions = Array.from({ length: 40 }, (_, index) => ({ ...input().missions[0], number: index + 1, spec: { ...input().missions[0].spec!, summary: "y".repeat(5000) } }));
  await provider.reviewProjectDocumentation!(context(), { brief: huge, knowledge: huge, missions });
  const [request] = requests;
  assert.ok(request.user.length <= DOCUMENTATION_REVIEW_PROMPT_CHARS, `prompt is ${request.user.length} characters`);
  assert.ok(DOCUMENTATION_REVIEW_PROMPT_CHARS < 40_000);
  assert.match(request.user, /## Current brief \(truncated: first 8000 of 39000 characters\)/);
  assert.match(request.user, /### Mission #40 \[feature\]/);
});
