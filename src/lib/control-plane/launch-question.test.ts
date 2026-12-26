import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import { attentionItems, itemMobileActions } from "./attention";
import { parseLaunchQuestion, type AgentProvider, type DevelopmentInput } from "./agents/contracts";
import { developmentInstructions } from "./agents/github-coding-agent";
import { createLanguageModelProvider } from "./agents/language-model";
import { createSimulationProvider, simulateLaunchQuestion } from "./agents/simulation";
import type { Mission, Project } from "./domain/types";
import { ValidationError, type ProjectSettingsInput } from "./service";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";
import { makeProject } from "./testing";

/** Mission #430: before an Autopilot mission's first Developer run, one critical question for the owner. */

const BUDGET_REQUEST = "Add an export of notes to Markdown files, within our budget for this quarter";

/** A harness whose simulated Developer records the inputs it receives. */
function recordingHarness(): { harness: Harness; developed: DevelopmentInput[] } {
  const developed: DevelopmentInput[] = [];
  const simulation = createSimulationProvider();
  const provider: AgentProvider = {
    ...simulation,
    develop: (context, input) => {
      developed.push(input);
      return simulation.develop!(context, input);
    },
  };
  return { harness: createHarness({ providers: { simulation: provider } }), developed };
}

/** A project whose new requests start on Autopilot. */
async function project(harness: Harness): Promise<Project> {
  const created = await harness.createProject({}, simulationTeam());
  const repository = created.repository ? `${created.repository.owner}/${created.repository.name}` : "";
  const settings: Partial<ProjectSettingsInput> = { defaultTrack: "autopilot" };
  return harness.service.updateProject(OWNER, created.slug, { ...created, repository, previewUrl: "", productionUrl: "", techStack: "", ...settings });
}

async function mission(harness: Harness, project: Project, number: number): Promise<Mission> {
  const found = await harness.store.getMissionByNumber(project.id, number);
  assert.ok(found);
  return found;
}

async function launchQuestions(harness: Harness, project: Project) {
  return (await harness.store.listDecisions([project.id])).filter((decision) => decision.kind === "autopilot_question");
}

test("an Autopilot mission with a critical question halts on an open decision instead of dispatching its Developer", async () => {
  const { harness, developed } = recordingHarness();
  const autopilot = await project(harness);
  const number = await harness.request(autopilot, BUDGET_REQUEST);

  const current = await mission(harness, autopilot, number);
  assert.equal(current.status, "blocked");
  assert.equal(developed.length, 0, "no Developer run");
  assert.equal(current.pullRequest, undefined);
  const [decision] = await launchQuestions(harness, autopilot);
  assert.equal(decision.status, "open");
  assert.equal(current.blocker?.decisionId, decision.id);
  assert.match(decision.question, /How much may this mission cost/);
  assert.equal(decision.allowFreeText, true);
  assert.deepEqual(
    decision.options.map((option) => option.id),
    ["answer", "cancel"],
  );
  assert.equal(current.launchQuestion?.question?.topic, "budget");

  // Kairen never answers it on the owner's behalf: it stays open across ticks.
  await harness.settle(autopilot);
  assert.equal((await launchQuestions(harness, autopilot)).length, 1);
  assert.equal((await launchQuestions(harness, autopilot))[0].status, "open");

  // In Needs your attention: the question, a field to answer and Cancel.
  const [item] = attentionItems({ slug: autopilot.slug, missions: [current], openDecisions: [decision] });
  assert.equal(item.title, decision.question);
  assert.equal(item.decision?.kind, "autopilot_question");
  assert.ok(item.decision?.options.some((option) => option.id === "cancel" && option.label === "Cancel mission"));
  assert.equal(itemMobileActions(item).freeText, true);
});

test("answering records the answer on the mission, closes the decision and dispatches the Developer with it in its brief", async () => {
  const { harness, developed } = recordingHarness();
  const autopilot = await project(harness);
  const number = await harness.request(autopilot, BUDGET_REQUEST);
  const [decision] = await launchQuestions(harness, autopilot);

  await assert.rejects(harness.service.answerDecision(OWNER, decision.id, { optionId: "answer", text: "  " }), ValidationError);
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "answer", text: "At most $20." });
  await harness.settle(autopilot);

  const current = await mission(harness, autopilot, number);
  assert.equal(current.launchQuestion?.answer, "At most $20.");
  assert.equal((await harness.store.getDecision(decision.id))?.status, "resolved");
  assert.equal(developed.length, 1, "one Developer run");
  assert.deepEqual(developed[0].launchAnswer, { question: decision.question, answer: "At most $20." });
  assert.notEqual(current.status, "blocked");
  assert.equal((await launchQuestions(harness, autopilot)).length, 1, "asked once");
});

test("cancelling stops the mission, closes the decision and no Developer run starts", async () => {
  const { harness, developed } = recordingHarness();
  const autopilot = await project(harness);
  const number = await harness.request(autopilot, BUDGET_REQUEST);
  const [decision] = await launchQuestions(harness, autopilot);

  await harness.service.answerDecision(OWNER, decision.id, { optionId: "cancel" });
  await harness.settle(autopilot);

  assert.equal((await mission(harness, autopilot, number)).status, "cancelled");
  assert.equal((await harness.store.getDecision(decision.id))?.status, "resolved");
  assert.equal(developed.length, 0);
});

test("with no critical question, Autopilot dispatches its first Developer run with no decision", async () => {
  const { harness, developed } = recordingHarness();
  const autopilot = await project(harness);
  const number = await harness.request(autopilot, "Add an export of notes to Markdown files");

  const current = await mission(harness, autopilot, number);
  assert.deepEqual(await launchQuestions(harness, autopilot), []);
  assert.equal(developed.length, 1);
  assert.equal(developed[0].launchAnswer, undefined);
  assert.ok(current.launchQuestion?.checkedAt, "checked once");
  assert.equal(current.launchQuestion?.question, undefined);
  assert.equal(current.status, "released");
});

test("Guided and Pair missions never raise the pre-launch question", async () => {
  const { harness, developed } = recordingHarness();
  const autopilot = await project(harness);
  const requests = { guided: BUDGET_REQUEST, pair: "Fix the crash on empty screenshots before the deadline" };
  for (const track of [null, "pair"] as const) {
    const { result } = await harness.service.submitRequest(OWNER, autopilot.slug, requests[track ?? "guided"], [], track);
    assert.ok(result.kind === "mission");
    await harness.settle(autopilot);
    const current = await mission(harness, autopilot, result.mission.number);
    assert.equal(current.track, track ?? undefined);
    assert.equal(current.launchQuestion, undefined, `${track ?? "guided"}: not checked`);
    assert.ok(!["inbox", "refining", "ready"].includes(current.status),`${track ?? "guided"}: went on to development (${current.status})`);
  }
  assert.deepEqual(await launchQuestions(harness, autopilot), []);
  assert.equal(developed.length, 1, "the Guided mission was developed without a question; Pair is the owner's to build");
});

// ----- the Product Owner's contract ---------------------------------------------------

test("a pre-launch answer is one question on a known topic, or null", () => {
  assert.deepEqual(parseLaunchQuestion({ topic: "deadline", question: "  By what date must it ship?  " }), { question: { topic: "deadline", text: "By what date must it ship?" } });
  assert.deepEqual(parseLaunchQuestion({ topic: "none", question: "" }), { question: null });
  assert.deepEqual(parseLaunchQuestion({ topic: "colour", question: "Which colour?" }), { question: null }, "only budget, priority, deadline or scope");
  assert.deepEqual(parseLaunchQuestion({ topic: "scope", question: "   " }), { question: null });
  assert.deepEqual(parseLaunchQuestion(null), { question: null });
  assert.equal(parseLaunchQuestion({ topic: "budget", question: "x".repeat(2000) }).question?.text.length, 500);
});

test("the simulated Product Owner asks only about a budget or deadline left open, and never after an answer", () => {
  const input = (request: string, answers: Array<{ question: string; answer: string }> = []) => ({
    mission: { id: "m", number: 1, title: "T", request, type: "feature" as const, priority: "normal" as const },
    spec: { summary: "", acceptanceCriteria: [], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] },
    answers,
  });
  assert.equal(simulateLaunchQuestion(input("Ship before the deadline")).question?.topic, "deadline");
  assert.equal(simulateLaunchQuestion(input("Keep it within budget")).question?.topic, "budget");
  assert.equal(simulateLaunchQuestion(input("Add a dark mode")).question, null);
  assert.equal(simulateLaunchQuestion(input("Keep it within budget", [{ question: "q", answer: "a" }])).question, null);
});

class OneAnswerAdapter implements ModelAdapter {
  readonly provider = "anthropic" as const;
  readonly requests: ModelRequest<unknown>[] = [];
  constructor(private readonly output: unknown) {}
  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.requests.push(request as ModelRequest<unknown>);
    const parsed = request.response?.validate ? request.response.validate(this.output) : (this.output as T);
    return { provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, output: parsed, rawText: JSON.stringify(this.output), usage: { inputTokens: 10, outputTokens: 5 } };
  }
}

test("the language-model Product Owner is shown the mission and earlier answers, and returns its question or null", async () => {
  const registry = [{ id: "anthropic.sonnet", label: "Claude Sonnet", provider: "anthropic" as const, model: "claude-sonnet", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }];
  const context = { project: makeProject(), assignment: { role: "product_owner" as const, agentId: "claude" }, model: "anthropic.sonnet" };
  const input = {
    mission: { id: "m", number: 7, title: "Export", request: "Export notes before the launch", type: "feature" as const, priority: "high" as const },
    spec: { summary: "Export notes to Markdown", acceptanceCriteria: ["A Markdown file downloads"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: ["PDF"] },
    answers: [{ question: "Which notes?", answer: "All of them" }],
  };

  const asking = new OneAnswerAdapter({ topic: "deadline", question: "Which launch date must this meet?" });
  const output = await createLanguageModelProvider(new ModelGateway(new ModelRegistry(registry), [asking])).launchQuestion!(context, input);
  assert.deepEqual(output, { question: { topic: "deadline", text: "Which launch date must this meet?" } });
  const [request] = asking.requests;
  assert.equal(request.response?.name, "launch_question");
  assert.match(request.system, /budget .*priority .*deadline .*scope/);
  assert.match(request.user, /## Mission #7: Export/);
  assert.match(request.user, /Q: Which notes\?\n {2}A: All of them/);

  const silent = new OneAnswerAdapter({ topic: "none", question: "" });
  assert.deepEqual(await createLanguageModelProvider(new ModelGateway(new ModelRegistry(registry), [silent])).launchQuestion!(context, input), { question: null });
});

test("the Developer's brief carries the owner's pre-launch answer", () => {
  const input: DevelopmentInput = {
    mission: { id: "m", number: 3, title: "Export", request: "Export notes", type: "feature", corrections: 0 },
    spec: { summary: "Export notes", acceptanceCriteria: ["A file downloads"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] },
    branch: "kairen/mission-3",
    feedback: [],
    launchAnswer: { question: "How much may it cost?", answer: "At most $20." },
  };
  const brief = developmentInstructions("Claude Code:", input, "main");
  assert.match(brief, /\*\*The owner's answer before launch\*\*: Kairen asked “How much may it cost\?”/);
  assert.match(brief, /> At most \$20\./);
  assert.doesNotMatch(developmentInstructions("Claude Code:", { ...input, launchAnswer: undefined }, "main"), /answer before launch/);
});
