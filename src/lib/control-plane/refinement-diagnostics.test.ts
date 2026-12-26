import assert from "node:assert/strict";
import test from "node:test";
import { ModelCallError, ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import type { AgentProvider } from "./agents/contracts";
import { createLanguageModelProvider } from "./agents/language-model";
import { createSimulationProvider } from "./agents/simulation";
import { diagnosticSummary, refinementFailureKind, runDiagnostics, runSummaryText, storeFailureDiagnostics, type RefinementDiagnostics } from "./domain/run-diagnostics";
import { createHarness, simulationTeam } from "./test-harness";
import { makeMission, makeProject } from "./testing";

const REFINEMENT = { title: "Export notes", type: "feature", priority: "normal", summary: "s", acceptanceCriteria: ["The export button downloads a .md file"], impactedAreas: [], designRequired: false, strategy: "x", outOfScope: [], questions: [], dependsOn: [], duplicateKind: "none", duplicateNumber: 0, duplicateReason: "" };

/** Answers each call with the next output, or throws the next error; validates the way the real adapters do. */
class ScriptedAdapter implements ModelAdapter {
  readonly provider = "anthropic" as const;
  constructor(private readonly script: unknown[]) {}
  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    const next = this.script.shift();
    if (next instanceof Error) throw next;
    const output = (request.response?.validate ? request.response.validate(next) : next) as T;
    return { output, rawText: "", provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: { inputTokens: 1200, outputTokens: 800 } };
  }
}

async function refine(script: unknown[], onLog: (log: RefinementDiagnostics) => void = () => {}) {
  const registry = new ModelRegistry([{ id: "opus", label: "Opus", provider: "anthropic", model: "claude-opus-5-5", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }]);
  const provider = createLanguageModelProvider(new ModelGateway(registry, [new ScriptedAdapter(script)]));
  return provider.refine!(
    { project: makeProject(), assignment: { role: "product_owner", agentId: "claude" }, model: "opus", diagnostics: { attempt: 2, onLog } },
    { mission: makeMission(7), answers: [], otherMissions: [], openIssues: [], openPullRequests: [], repositoryPaths: [] },
  );
}

async function failedLog(error: unknown): Promise<RefinementDiagnostics> {
  let log: RefinementDiagnostics | undefined;
  await assert.rejects(refine([error], (entry) => (log = entry)));
  assert.ok(log, "the failed run reports its diagnostics");
  return log;
}

test("a succeeded refinement reports prompt_built, model_called with its tokens, output_parsed and validation, with the model, attempt and mission number", async () => {
  let log: RefinementDiagnostics | undefined;
  const output = await refine([REFINEMENT], (entry) => (log = entry));
  assert.equal(output.title, "Export notes");
  assert.ok(log);
  assert.equal(log.status, "succeeded");
  assert.equal(log.model, "opus");
  assert.equal(log.attempt, 2);
  assert.equal(log.missionNumber, 7);
  assert.deepEqual(log.steps.map((step) => `${step.step}:${step.status}`), ["prompt_built:ok", "model_called:ok", "output_parsed:ok", "validation:ok"]);
  const called = log.steps.find((step) => step.step === "model_called")!;
  assert.equal(called.inputTokens, 1200);
  assert.equal(called.outputTokens, 800);
  assert.equal(called.call, 1);
  assert.equal(called.purpose, "first");
  assert.ok(log.steps.every((step) => !Number.isNaN(Date.parse(step.at))));
});

test("a response that is not JSON fails at output_parsed as output_format; a rejected field fails at validation as schema", async () => {
  const format = await failedLog(new ModelCallError("Model returned invalid structured output: Unexpected token '`'", { code: "structured_output_invalid" }));
  assert.equal(format.failureKind, "output_format");
  assert.deepEqual(format.steps.map((step) => `${step.step}:${step.status}`), ["prompt_built:ok", "model_called:ok", "output_parsed:failed"]);
  assert.match(format.steps.at(-1)!.error ?? "", /Unexpected token/);

  const schema = await failedLog({ ...REFINEMENT, acceptanceCriteria: "not a list" });
  assert.equal(schema.status, "failed");
  assert.equal(schema.failureKind, "schema");
  assert.deepEqual(schema.steps.map((step) => `${step.step}:${step.status}`), ["prompt_built:ok", "model_called:ok", "output_parsed:ok", "validation:failed"]);
  assert.match(schema.steps.at(-1)!.error ?? "", /acceptanceCriteria: expected an array/);
});

test("a timeout, an unavailable model and a truncated answer are marked as such at model_called, never as a reasoning or schema failure", async () => {
  const cases: Array<[Error, string]> = [
    [new ModelCallError("Model call timed out after 240000 ms", { code: "timeout" }), "timeout"],
    [new ModelCallError("Rate limited", { code: "rate_limited" }), "model_unavailable"],
    [new ModelCallError("Overloaded", { code: "transient_provider_error" }), "model_unavailable"],
    [new ModelCallError("Model hit its output ceiling of 32000 tokens", { code: "output_truncated" }), "truncation"],
    [new Error("fetch failed"), "model_unavailable"],
  ];
  for (const [error, kind] of cases) {
    const log = await failedLog(error);
    assert.equal(log.failureKind, kind, error.message);
    assert.deepEqual(log.steps.map((step) => `${step.step}:${step.status}`), ["prompt_built:ok", "model_called:failed"], error.message);
    assert.equal(log.steps.at(-1)!.failureKind, kind);
  }
  assert.equal(refinementFailureKind(new Error("No model is configured for this agent")), "model_unavailable");
});

test("diagnostics that throw change nothing: refine returns the same output, and a failure keeps its own error", async () => {
  const output = await refine([REFINEMENT], () => {
    throw new Error("log sink down");
  });
  assert.equal(output.spec.acceptanceCriteria[0], "The export button downloads a .md file");
  await assert.rejects(
    refine([new ModelCallError("Model call timed out", { code: "timeout" })], () => {
      throw new Error("log sink down");
    }),
    /timed out/,
  );
});

test("a run summary stored before diagnostics reads as before; one with diagnostics shows its text and keeps its chain", () => {
  assert.equal(runDiagnostics("3 acceptance criteria"), undefined);
  assert.equal(runSummaryText("3 acceptance criteria"), "3 acceptance criteria");
  assert.equal(runSummaryText(undefined), undefined);
  assert.equal(runSummaryText("{not json"), "{not json");
  assert.equal(runSummaryText('{"other":"json"}'), '{"other":"json"}');

  const log: RefinementDiagnostics = { kind: "product_owner_diagnostics", version: 1, model: "opus", attempt: 1, missionNumber: 7, status: "succeeded", steps: [] };
  assert.equal(diagnosticSummary(undefined, "3 acceptance criteria", "2026-10-27T10:00:00.000Z"), "3 acceptance criteria");
  const stored = diagnosticSummary(log, "3 acceptance criteria", "2026-10-27T10:00:00.000Z");
  assert.equal(runSummaryText(stored), "3 acceptance criteria");
  assert.deepEqual(runDiagnostics(stored)?.steps, [{ step: "stored", status: "ok", at: "2026-10-27T10:00:00.000Z" }]);

  const failed = storeFailureDiagnostics(log, new Error("connection reset"), "2026-10-27T10:00:00.000Z");
  assert.equal(failed.status, "failed");
  assert.equal(failed.failureKind, "storage");
  assert.deepEqual(failed.steps.at(-1), { step: "stored", status: "failed", failureKind: "storage", error: "connection reset", at: "2026-10-27T10:00:00.000Z" });
});

/** The simulation's Product Owner, reporting a diagnostics chain the way the language-model one does, and failing when asked. */
function reportingProvider(fail?: Error): AgentProvider {
  const simulation = createSimulationProvider({ delayMs: 0 });
  return {
    ...simulation,
    async refine(context, input) {
      const log: RefinementDiagnostics = { kind: "product_owner_diagnostics", version: 1, model: context.model, attempt: context.diagnostics?.attempt ?? 0, missionNumber: input.mission.number, status: fail ? "failed" : "succeeded", ...(fail ? { failureKind: "timeout" as const } : {}), steps: [{ step: "prompt_built", status: "ok", at: "2026-10-27T10:00:00.000Z" }] };
      context.diagnostics?.onLog(log);
      if (fail) throw fail;
      return simulation.refine!(context, input);
    },
  };
}

test("the orchestrator stores a Product Owner run's diagnostics in its summary with the step stored, and the mission advances as before", async () => {
  const harness = createHarness({ providers: { simulation: reportingProvider() } });
  const project = await harness.createProject({}, simulationTeam());
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  await harness.settle(project);

  const current = await harness.store.getMissionByNumber(project.id, number);
  assert.ok(current?.spec);
  assert.notEqual(current.status, "refining");
  const run = (await harness.store.listRuns(project.id)).find((entry) => entry.role === "product_owner");
  assert.ok(run);
  const diagnostics = runDiagnostics(run.summary);
  assert.ok(diagnostics, "the summary holds the diagnostics");
  assert.equal(diagnostics.missionNumber, number);
  assert.equal(diagnostics.attempt, 1);
  assert.deepEqual(diagnostics.steps.map((step) => `${step.step}:${step.status}`), ["prompt_built:ok", "stored:ok"]);
  assert.equal(runSummaryText(run.summary), `${current.spec.acceptanceCriteria.length} acceptance criteria`);
});

test("a Product Owner without diagnostics stores its plain summary as before", async () => {
  const harness = createHarness({});
  const project = await harness.createProject({}, simulationTeam());
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  await harness.settle(project);
  const current = await harness.store.getMissionByNumber(project.id, number);
  const run = (await harness.store.listRuns(project.id)).find((entry) => entry.role === "product_owner");
  assert.equal(run?.summary, `${current?.spec?.acceptanceCriteria.length} acceptance criteria`);
});

test("a failed Product Owner run keeps its error and stores its diagnostics; one whose result cannot be saved is still logged", async () => {
  const failing = createHarness({ providers: { simulation: reportingProvider(new Error("Model hit its output ceiling")) } });
  const project = await failing.createProject({}, simulationTeam());
  await failing.request(project, "Users should be able to export notes as Markdown");
  await failing.settle(project);
  const failed = (await failing.store.listRuns(project.id)).find((entry) => entry.role === "product_owner");
  assert.equal(failed?.status, "failed");
  assert.equal(failed?.error, "Model hit its output ceiling");
  assert.equal(runDiagnostics(failed?.summary)?.failureKind, "timeout");
  assert.deepEqual(runDiagnostics(failed?.summary)?.steps.map((step) => step.step), ["prompt_built", "stored"]);

  const logged: Array<{ event: string; fields?: Record<string, unknown> }> = [];
  const harness = createHarness({ providers: { simulation: reportingProvider() }, logger: { log: (_level, event, fields) => logged.push({ event, fields }) } });
  const other = await harness.createProject({}, simulationTeam());
  const saveRun = harness.store.saveRun.bind(harness.store);
  let refused = false;
  harness.store.saveRun = async (run) => {
    if (run.role === "product_owner" && run.status === "succeeded" && !refused) {
      refused = true;
      throw new Error("connection reset");
    }
    return saveRun(run);
  };
  await harness.request(other, "Users should be able to export notes as Markdown");
  await harness.settle(other).catch(() => undefined);
  assert.ok(refused);
  const entry = logged.find((line) => line.event === "control.product_owner_store_failed");
  assert.ok(entry, "the store failure is logged");
  const chain = JSON.parse(String(entry.fields?.diagnostics)) as RefinementDiagnostics;
  assert.equal(chain.failureKind, "storage");
  assert.deepEqual(chain.steps.at(-1)?.step, "stored");
  assert.equal(chain.steps.at(-1)?.status, "failed");
  const stored = (await harness.store.listRuns(other.id)).find((run) => run.role === "product_owner" && run.status === "failed");
  assert.equal(runDiagnostics(stored?.summary)?.failureKind, "storage");
});
