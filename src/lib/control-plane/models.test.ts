import assert from "node:assert/strict";
import test from "node:test";
import { modelRegistryFromEnv, ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import { withModelLine } from "./agents/github-coding-agent";
import type { ValidationInput } from "./agents/contracts";
import { createLanguageModelProvider } from "./agents/language-model";
import { agentModelRegistry, modelOptions, supportsEffort } from "./agents/models";
import { FakeGitHub } from "./github/fake";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { makeMission, makeProject } from "./testing";

// ----- which models a seat may run on ----------------------------------------------------

const env = (values: Record<string, string>): NodeJS.ProcessEnv => ({ NODE_ENV: "test", ...values });

test("the agents see the built-in Claude and OpenAI models once each key is set, after the declared ones", () => {
  const both = env({ ANTHROPIC_API_KEY: "k", COUNCIL_ANTHROPIC_MODEL: "claude-sonnet-5", OPENAI_API_KEY: "o", COUNCIL_OPENAI_MODEL: "gpt-x" });
  const options = modelOptions(agentModelRegistry(both));
  // Declared models first (they stay the default), then the built-ins not already declared.
  assert.deepEqual(options.map((option) => `${option.id}:${option.effort}`), [
    "openai.primary:true",
    "anthropic.primary:true",
    "claude.opus-5-5:true",
    "claude.sonnet-5-5:true",
    "claude.haiku-4-5:false",
    "claude.haiku-5-5:true",
    "openai.gpt-6-astra:true",
    "openai.gpt-6-sol:true",
    "openai.gpt-6-luna:true",
  ]);
  assert.deepEqual(modelRegistryFromEnv(both).list().map((model) => model.id), ["openai.primary", "anthropic.primary"]);

  // The API keys alone are enough: no model variable at all.
  const keysOnly = modelOptions(agentModelRegistry(env({ ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "o" })));
  assert.deepEqual(keysOnly.map((option) => option.id), [
    "claude.opus-5-5",
    "claude.sonnet-5-5",
    "claude.sonnet-5",
    "claude.haiku-4-5",
    "claude.haiku-5-5",
    "openai.gpt-6-astra",
    "openai.gpt-6-sol",
    "openai.gpt-6-luna",
  ]);
  assert.deepEqual(keysOnly.find((option) => option.id === "openai.gpt-6-sol"), { id: "openai.gpt-6-sol", label: "GPT-6 Sol", provider: "openai", model: "gpt-6-sol", effort: true });

  // A declared OpenAI model that is a built-in is not listed twice.
  assert.deepEqual(modelOptions(agentModelRegistry(env({ OPENAI_API_KEY: "o", COUNCIL_OPENAI_MODEL: "gpt-6-sol" }))).map((option) => option.id), ["openai.primary", "openai.gpt-6-astra", "openai.gpt-6-luna"]);
  assert.deepEqual(modelOptions(agentModelRegistry(env({ COUNCIL_OPENAI_MODEL: "gpt-x" }))).map((option) => option.id), [], "no key, no model");

  // A declared built-in under the default label takes the built-in's name; a label set by the deployment stays.
  const sonnet = modelOptions(agentModelRegistry(env({ ANTHROPIC_API_KEY: "k", COUNCIL_ANTHROPIC_MODEL: "claude-sonnet-5-5" })));
  assert.deepEqual(sonnet.map((option) => `${option.id}:${option.label}`), ["anthropic.primary:Claude Sonnet 5.5", "claude.opus-5-5:Claude Opus 5.5", "claude.sonnet-5:Claude Sonnet 5", "claude.haiku-4-5:Claude Haiku 4.5", "claude.haiku-5-5:Claude Haiku 5.5"]);
  assert.equal(modelOptions(agentModelRegistry(env({ ANTHROPIC_API_KEY: "k", COUNCIL_ANTHROPIC_MODEL: "claude-sonnet-5-5", COUNCIL_ANTHROPIC_LABEL: "Ours" })))[0].label, "Ours");
  assert.equal(modelOptions(agentModelRegistry(env({ OPENAI_API_KEY: "o", COUNCIL_OPENAI_MODEL: "gpt-6-sol" })))[0].label, "GPT-6 Sol");
  assert.equal(modelOptions(agentModelRegistry(both))[1].label, "Claude Sonnet 5");
});

test("effort is only offered for models that take it", () => {
  const model = (provider: "anthropic" | "openai", id: string, reasoningEffort = true) => ({ provider, model: id, capabilities: { structuredOutput: true, reasoningEffort, temperature: true } });
  assert.equal(supportsEffort(model("anthropic", "claude-opus-5-5")), true);
  assert.equal(supportsEffort(model("anthropic", "claude-sonnet-5")), true);
  assert.equal(supportsEffort(model("anthropic", "claude-sonnet-5-5")), true);
  assert.equal(supportsEffort(model("anthropic", "claude-sonnet-4-6")), true);
  assert.equal(supportsEffort(model("anthropic", "claude-haiku-4-5")), false);
  assert.equal(supportsEffort(model("anthropic", "claude-opus-4-20250514")), false);
  assert.equal(supportsEffort(model("anthropic", "claude-3-5-sonnet-20241022")), false);
  assert.equal(supportsEffort(model("openai", "gpt-x")), true);
  assert.equal(supportsEffort(model("openai", "gpt-x", false)), false);

  const declaredHaiku = agentModelRegistry(env({ ANTHROPIC_API_KEY: "k", COUNCIL_ANTHROPIC_MODEL: "claude-haiku-4-5" }));
  assert.equal(declaredHaiku.get("anthropic.primary")?.capabilities.reasoningEffort, false);
});

// ----- the effort reaches the model --------------------------------------------------------

class RecordingAdapter implements ModelAdapter {
  readonly provider = "anthropic" as const;
  readonly requests: ModelRequest<unknown>[] = [];
  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.requests.push(request as ModelRequest<unknown>);
    const output = { notes: "Shipped." };
    return { output: (request.response?.validate ? request.response.validate(output) : output) as T, rawText: "", provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: {} };
  }
}

test("a seat's effort is sent to models that take it, with room to think, and never to the others", async () => {
  const capabilities = (reasoningEffort: boolean) => ({ structuredOutput: true, reasoningEffort, temperature: true });
  const registry = new ModelRegistry([
    { id: "opus", label: "Opus", provider: "anthropic", model: "claude-opus-5-5", family: "anthropic", capabilities: capabilities(true) },
    { id: "haiku", label: "Haiku", provider: "anthropic", model: "claude-haiku-4-5", family: "anthropic", capabilities: capabilities(false) },
  ]);
  const adapter = new RecordingAdapter();
  const provider = createLanguageModelProvider(new ModelGateway(registry, [adapter]));
  const input = { release: { version: "1.0.0" }, missions: [makeMission(1)] } as Parameters<NonNullable<typeof provider.releaseNotes>>[1];
  const project = makeProject();

  await provider.releaseNotes!({ project, assignment: { role: "release_manager", agentId: "claude", effort: "high" }, model: "opus" }, input);
  await provider.releaseNotes!({ project, assignment: { role: "release_manager", agentId: "claude", effort: "high" }, model: "haiku" }, input);
  await provider.releaseNotes!({ project, assignment: { role: "release_manager", agentId: "claude" }, model: "opus" }, input);

  assert.deepEqual(
    adapter.requests.map((request) => [request.model, request.reasoningEffort, request.maxOutputTokens]),
    [
      ["claude-opus-5-5", "high", 16000],
      ["claude-haiku-4-5", undefined, 4000],
      ["claude-opus-5-5", undefined, 4000],
    ],
  );
});

// ----- QA and review --------------------------------------------------------------------

class ScriptedAdapter implements ModelAdapter {
  readonly provider = "anthropic" as const;
  readonly requests: ModelRequest<unknown>[] = [];
  constructor(readonly outputs: unknown[]) {}
  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.requests.push(request as ModelRequest<unknown>);
    const output = this.outputs.shift();
    return { output: (request.response?.validate ? request.response.validate(output) : output) as T, rawText: "", provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: {} };
  }
}

test("QA and review keep blocking findings apart from notes, and a correction round shows what was asked", async () => {
  const registry = new ModelRegistry([{ id: "sonnet", label: "Sonnet", provider: "anthropic", model: "claude-sonnet-5", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }]);
  const adapter = new ScriptedAdapter([
    { verdict: "fail", summary: "One criterion is missing.", findings: ["Archived notes are not exported"], notes: ["Rename exportAll"] },
    // A model that leaves notes out still gives a verdict.
    { verdict: "approve", summary: "Clean.", findings: [], majorConcern: "" },
  ]);
  const provider = createLanguageModelProvider(new ModelGateway(registry, [adapter]));
  const project = makeProject();
  const input = {
    mission: makeMission(1),
    spec: { summary: "Export notes", acceptanceCriteria: ["Archived notes are exported"], outOfScope: [], areas: [], dependencies: [], openQuestions: [] },
    pullRequest: { number: 4, title: "Export", url: "u", branch: "b", state: "open", draft: false, checks: "passing", files: ["src/export.ts"] },
    diff: "",
  } as unknown as ValidationInput;

  const qa = await provider.validate!({ project, assignment: { role: "qa", agentId: "claude" }, model: "sonnet" }, input);
  assert.deepEqual([qa.verdict, qa.findings, qa.notes], ["fail", ["Archived notes are not exported"], ["Rename exportAll"]]);
  assert.doesNotMatch(adapter.requests[0].user, /Correction round/);

  const review = await provider.review!({ project, assignment: { role: "code_review", agentId: "claude" }, model: "sonnet" }, { ...input, correction: { round: 1, asked: ["Archived notes are not exported"] } });
  assert.deepEqual([review.verdict, review.findings, review.notes], ["approve", [], []]);
  assert.match(adapter.requests[1].user, /## Correction round 1\nThe developer was sent back to fix:\n- Archived notes are not exported/);
  assert.doesNotMatch(adapter.requests[1].user, /The developer's answer/);
  assert.match(adapter.requests[1].system, /Never fail the pull request for notes alone/);
  // A developer that changed nothing answers: QA and review weigh its answer.
  adapter.outputs.push({ verdict: "pass", summary: "Met.", findings: [], notes: [] });
  await provider.validate!({ project, assignment: { role: "qa", agentId: "claude" }, model: "sonnet" }, { ...input, correction: { round: 1, asked: ["Archived notes are not exported"], answer: "Archived notes are exported already.\nSee exportAll." } });
  assert.match(adapter.requests[2].user, /## The developer's answer\nThe developer changed nothing this round and answered:\n> Archived notes are exported already\.\n> See exportAll\.\nThe diff shows only what the pull request changes/);
  // A finding costs a whole developer run: what the mission never asked for waits for a mission of its own.
  for (const request of adapter.requests) assert.match(request.system, /What the mission did not ask for .* is never a finding, however worthwhile: put it in notes, for a mission of its own\./);
});

// ----- the Developer's model -------------------------------------------------------------

test("the Developer's model travels on its own line, only when it is a plain model ID", () => {
  assert.equal(withModelLine("@claude Please implement.", "claude-opus-5-5"), "@claude Please implement.\n\nKairen-Model: claude-opus-5-5");
  assert.equal(withModelLine("@claude Please implement.", undefined), "@claude Please implement.");
  // A hint saved before model IDs were checked never reaches the workflow's command line.
  assert.equal(withModelLine("@claude Please implement.", "opus; rm -rf /"), "@claude Please implement.");
});

test("the handed-off task names the Developer's model", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }).map((seat) => (seat.role === "developer" ? { ...seat, model: "claude-sonnet-5" } : seat)));
  await harness.request(project, "Export notes as markdown");
  const handoff = github.comments.find((comment) => comment.body.startsWith("@claude"));
  assert.ok(handoff, "the task was handed to Claude Code");
  assert.match(handoff.body, /\n\nKairen-Model: claude-sonnet-5$/);
});

// ----- saving the team ---------------------------------------------------------------------

test("saving the team keeps an effort the model takes, drops one it does not, and checks the Developer's model ID", async () => {
  const harness = createHarness({
    github: new FakeGitHub(),
    models: [
      { id: "opus", label: "Opus", provider: "anthropic", effort: true },
      { id: "haiku", label: "Haiku", provider: "anthropic", effort: false },
    ],
    // Saving only checks the agent is wired, never calls it.
    providers: { anthropic: {} },
  });
  const project = await harness.createProject();
  const team = simulationTeam({ product_owner: "claude", release_manager: "claude", developer: "claude-code" }).map((seat) =>
    seat.role === "product_owner"
      ? { ...seat, model: "opus", effort: "high" as const }
      : seat.role === "release_manager"
        ? { ...seat, model: "haiku", effort: "high" as const }
        : seat.role === "developer"
          ? { ...seat, model: " claude-opus-5-5 " }
          : seat,
  );
  const saved = await harness.service.updateTeam(OWNER, team);
  assert.deepEqual((await harness.store.getProject(project.id))?.team, saved.team);
  const seat = (role: string) => saved.team.find((assignment) => assignment.role === role);
  assert.deepEqual(seat("product_owner"), { role: "product_owner", agentId: "claude", model: "opus", effort: "high" });
  assert.deepEqual(seat("release_manager"), { role: "release_manager", agentId: "claude", model: "haiku" });
  assert.deepEqual(seat("developer"), { role: "developer", agentId: "claude-code", model: "claude-opus-5-5" });

  const invalid = team.map((assignment) => (assignment.role === "developer" ? { ...assignment, model: "Opus please" } : assignment));
  await assert.rejects(harness.service.updateTeam(OWNER, invalid), /not a model ID/);
});

test("a team without a Business Coach saves as it is, and one given a Claude coach without a model runs it on Sonnet", async () => {
  const harness = createHarness({
    github: new FakeGitHub(),
    models: [
      { id: "claude.opus-5-5", label: "Claude Opus 5.5", provider: "anthropic", model: "claude-opus-5-5", effort: true },
      { id: "claude.sonnet-5", label: "Claude Sonnet 5", provider: "anthropic", model: "claude-sonnet-5", effort: true },
    ],
    providers: { anthropic: {} },
  });
  // simulationTeam has no Business Coach: a team saved before the role existed.
  const project = await harness.createProject();
  const legacy = await harness.service.updateTeam(OWNER, simulationTeam());
  assert.equal(legacy.team.some((seat) => seat.role === "business_coach"), false);
  assert.equal((await harness.service.teamEditor(OWNER)).team.some((seat) => seat.role === "business_coach"), false, "the editor adds no seat for an optional role");

  const saved = await harness.service.updateTeam(OWNER, [...simulationTeam(), { role: "business_coach", agentId: "claude" }]);
  assert.equal(saved.revision, legacy.revision + 1);
  assert.deepEqual(saved.team.find((seat) => seat.role === "business_coach"), { role: "business_coach", agentId: "claude", model: "claude.sonnet-5" });
  const opus = await harness.service.updateTeam(OWNER, [...simulationTeam(), { role: "business_coach", agentId: "claude", model: "claude.opus-5-5", effort: "high" }]);
  assert.deepEqual(opus.team.find((seat) => seat.role === "business_coach"), { role: "business_coach", agentId: "claude", model: "claude.opus-5-5", effort: "high" });
  await assert.rejects(harness.service.updateTeam(OWNER, [...simulationTeam(), { role: "business_coach", agentId: "claude-code" }]), /cannot act as Sofia · Business Coach/);

  // Seated on a provider that does not implement the coach: an explicit refusal, not another agent.
  const resolution = harness.agents.resolve((await harness.store.getProject(project.id))!, "business_coach");
  assert.equal(resolution.ok, false);
  assert.match(!resolution.ok ? resolution.reason : "", /Claude cannot act as Sofia · Business Coach/);
});

test("the team saved from the Agents screen seats every project of the owner and is what the screen shows next", async () => {
  const harness = createHarness({
    github: new FakeGitHub(),
    models: [
      { id: "opus", label: "Opus", provider: "anthropic", effort: true },
      { id: "haiku", label: "Haiku", provider: "anthropic", effort: false },
    ],
    providers: { anthropic: {} },
  });
  const snapnotes = await harness.createProject({ name: "Snapnotes" }, simulationTeam({ product_owner: "claude" }));
  const kiri = await harness.service.createProject(OWNER, { name: "Kiri", description: "", brief: "Kiri", repository: "acme/kiri", defaultBranch: "main" });

  const team = simulationTeam({ product_owner: "claude" }).map((seat) => (seat.role === "product_owner" ? { ...seat, model: "opus", effort: "high" as const } : seat));
  await harness.service.updateTeam(OWNER, team);

  const expected = { role: "product_owner", agentId: "claude", model: "opus", effort: "high" };
  for (const project of [snapnotes, kiri]) {
    // Read back from the store, as the next request would.
    const stored = await harness.store.getProject(project.id);
    assert.deepEqual(stored?.team?.find((seat) => seat.role === "product_owner"), expected, `${project.name} runs with the saved seat`);
  }
  const editor = await harness.service.teamEditor(OWNER);
  assert.deepEqual(editor.team.find((seat) => seat.role === "product_owner"), expected);
  assert.ok(editor.agents.some((agent) => agent.id === "claude"), "the catalog is offered for no project in particular");
});
