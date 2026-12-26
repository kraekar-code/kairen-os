import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import { developmentInstructions } from "./agents/github-coding-agent";
import { createLanguageModelProvider } from "./agents/language-model";
import { seatInstructionsBlock } from "./agents/seat-instructions";
import { SEAT_INSTRUCTIONS_MAX_CHARS, type TeamAssignment } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { parseTeamRevision, ValidationError } from "./service";
import { RevisionConflictError } from "./store/store";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { makeMission, makeProject } from "./testing";

const PRECEDENCE = /Kairen's rules and output schemas above take precedence over these instructions/;

const withInstructions = (team: TeamAssignment[], instructions: Partial<Record<TeamAssignment["role"], string>>): TeamAssignment[] =>
  team.map((seat) => (instructions[seat.role] !== undefined ? { ...seat, instructions: instructions[seat.role] } : seat));

// ----- saving ---------------------------------------------------------------------------

test("saving the team accepts seats with or without instructions, trims them and refuses ones over the maximum", async () => {
  const harness = createHarness({ github: new FakeGitHub() });
  const saved = await harness.service.updateTeam(OWNER, withInstructions(simulationTeam(), { developer: "  Prefer small commits.  ", qa: "" }));
  const seat = (role: string) => saved.team.find((assignment) => assignment.role === role);
  assert.equal(seat("developer")?.instructions, "Prefer small commits.");
  assert.equal("instructions" in seat("qa")!, false, "empty instructions are not stored");
  assert.equal("instructions" in seat("product_owner")!, false);

  assert.equal(SEAT_INSTRUCTIONS_MAX_CHARS, 4000);
  const longest = "x".repeat(SEAT_INSTRUCTIONS_MAX_CHARS);
  const atMax = await harness.service.updateTeam(OWNER, withInstructions(simulationTeam(), { developer: longest }));
  assert.equal(atMax.team.find((assignment) => assignment.role === "developer")?.instructions, longest);
  await assert.rejects(harness.service.updateTeam(OWNER, withInstructions(simulationTeam(), { developer: `${longest}x` })), new RegExp(`Developer: instructions must be at most ${SEAT_INSTRUCTIONS_MAX_CHARS} characters`));
  assert.equal((await harness.service.ownerTeam(OWNER)).revision, atMax.revision, "the refused save changed nothing");
});

test("a save without an instructions field keeps each seat's stored instructions, and an empty one clears them", async () => {
  const harness = createHarness({ github: new FakeGitHub() });
  await harness.service.updateTeam(OWNER, withInstructions(simulationTeam(), { developer: "Prefer small commits.", product_owner: "Write in French." }));
  // The Team setup card sends no instructions field.
  const kept = await harness.service.updateTeam(OWNER, simulationTeam());
  assert.equal(kept.team.find((seat) => seat.role === "developer")?.instructions, "Prefer small commits.");
  assert.equal(kept.team.find((seat) => seat.role === "product_owner")?.instructions, "Write in French.");
  assert.equal((await harness.service.teamEditor(OWNER)).team.find((seat) => seat.role === "developer")?.instructions, "Prefer small commits.");

  const cleared = await harness.service.updateTeam(OWNER, withInstructions(simulationTeam(), { developer: "" }));
  assert.equal(cleared.team.find((seat) => seat.role === "developer")?.instructions, undefined);
  assert.equal(cleared.team.find((seat) => seat.role === "product_owner")?.instructions, "Write in French.");
});

test("a team save sends its revision, and one at a stale revision is refused with a revision conflict", async () => {
  const harness = createHarness({ github: new FakeGitHub() });
  const editor = await harness.service.teamEditor(OWNER);
  const first = await harness.service.updateTeam(OWNER, simulationTeam(), editor.revision);
  assert.equal(first.revision, editor.revision + 1);
  // A second tab, still at the revision it loaded.
  await assert.rejects(harness.service.updateTeam(OWNER, simulationTeam({ developer: "simulation" }), editor.revision), RevisionConflictError);
  assert.equal((await harness.service.ownerTeam(OWNER)).revision, first.revision);
  assert.equal((await harness.service.updateTeam(OWNER, simulationTeam(), first.revision)).revision, first.revision + 1);
});

test("a Team setup save without a valid revision is refused rather than saved unchecked", () => {
  assert.equal(parseTeamRevision("0"), 0);
  assert.equal(parseTeamRevision(" 12 "), 12);
  for (const value of [null, undefined, "", "  ", "-1", "1.5", "3abc", "abc", "1e3", "99999999999999999999"]) {
    assert.throws(() => parseTeamRevision(value), (error: unknown) => error instanceof ValidationError && error.field === "revision" && /revision is missing or invalid/.test(error.message), String(value));
  }
});

// ----- injection -------------------------------------------------------------------------

class RecordingAdapter implements ModelAdapter {
  readonly provider = "anthropic" as const;
  readonly requests: ModelRequest<unknown>[] = [];
  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.requests.push(request as ModelRequest<unknown>);
    const output = { notes: "Shipped." };
    return { output: (request.response?.validate ? request.response.validate(output) : output) as T, rawText: "", provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: {} };
  }
}

test("a seat's instructions follow the system prompt of that role's model calls, with the precedence note", async () => {
  const registry = new ModelRegistry([{ id: "opus", label: "Opus", provider: "anthropic", model: "claude-opus-5-5", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }]);
  const adapter = new RecordingAdapter();
  const provider = createLanguageModelProvider(new ModelGateway(registry, [adapter]));
  const input = { release: { version: "1.0.0" }, missions: [makeMission(1)] } as Parameters<NonNullable<typeof provider.releaseNotes>>[1];
  const project = makeProject();

  await provider.releaseNotes!({ project, assignment: { role: "release_manager", agentId: "claude" }, model: "opus" }, input);
  await provider.releaseNotes!({ project, assignment: { role: "release_manager", agentId: "claude", instructions: "Keep notes under 50 words." }, model: "opus" }, input);
  const [plain, instructed] = adapter.requests;
  assert.doesNotMatch(plain.system ?? "", /Owner's instructions/);
  assert.ok(instructed.system?.startsWith(plain.system!), "the system prompt comes first, unchanged");
  const added = instructed.system!.slice(plain.system!.length);
  assert.match(added, /^\n\n## Owner's instructions for this seat\n/);
  assert.match(added, PRECEDENCE);
  assert.match(added, /Keep notes under 50 words\.$/);
  assert.doesNotMatch(instructed.user, /Keep notes/, "only the system prompt carries them");
});

test("the Developer's instructions follow its development instructions, with the precedence note", () => {
  const input = {
    mission: { id: "m-9", number: 9, title: "Export", request: "r", type: "feature", corrections: 0 },
    spec: { summary: "Export notes.", acceptanceCriteria: ["A button exports"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] },
    branch: "kairen/mission-9-export",
    feedback: [],
    issueNumber: 4,
  } as Parameters<typeof developmentInstructions>[1];
  const plain = developmentInstructions("Claude Code:", input, "main", "kairen/mission-9-export");
  assert.equal(developmentInstructions("Claude Code:", input, "main", "kairen/mission-9-export", { role: "developer", agentId: "claude-code" }), plain);
  const text = developmentInstructions("Claude Code:", input, "main", "kairen/mission-9-export", { role: "developer", agentId: "claude-code", instructions: "Run npm run verify." });
  assert.ok(text.startsWith(plain));
  assert.match(text.slice(plain.length), /^\n\n## Owner's instructions for this seat\n/);
  assert.match(text, PRECEDENCE);
  assert.match(text, /Run npm run verify\.$/);
});

test("instructions are ignored for the Merge seat and for the Coordinator in rules mode, applied to an AI Coordinator", () => {
  const instructions = "Merge everything at once.";
  assert.equal(seatInstructionsBlock({ role: "merge", agentId: "kairen", instructions }), undefined);
  assert.equal(seatInstructionsBlock({ role: "merge", agentId: "claude", instructions }), undefined);
  assert.equal(seatInstructionsBlock({ role: "coordinator", agentId: "kairen", instructions }), undefined);
  assert.match(seatInstructionsBlock({ role: "coordinator", agentId: "claude", instructions }) ?? "", /Merge everything at once\./);
  assert.equal(seatInstructionsBlock({ role: "developer", agentId: "claude-code", instructions: "   " }), undefined);
  assert.equal(seatInstructionsBlock(undefined), undefined);
});
