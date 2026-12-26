import assert from "node:assert/strict";
import test from "node:test";
import { appendInstruction, canProvideInstruction, INSTRUCTION_THREAD_CAP, instructionFeedback, instructionThreadItems } from "./domain/instruction-thread";
import type { Decision, DecisionKind, InstructionThreadEntry, Mission, MissionAttachment } from "./domain/types";
import { instructionOwner, provideInstructionResponse } from "./provide-instruction-api";
import { NotFoundError, ValidationError } from "./service";
import { createHarness, OWNER } from "./test-harness";
import { makeMission } from "./testing";

const T = "2026-10-15T08:00:00.000Z";
const FILE: MissionAttachment = { url: "https://x.public.blob.vercel-storage.com/missions/favicon-abc.png", name: "favicon.png", contentType: "image/png", size: 3174 };

const decision = (kind: DecisionKind, overrides: Partial<Decision> = {}): Decision => ({
  id: "d1",
  projectId: "p",
  missionId: "m",
  kind,
  question: "?",
  options: [{ id: "retry", label: "Retry" }, { id: "cancel", label: "Cancel the mission" }],
  allowFreeText: false,
  status: "open",
  createdAt: T,
  ...overrides,
});

const blockedOn = (decisionId = "d1"): Pick<Mission, "status" | "blocker"> => ({
  status: "blocked",
  blocker: { kind: "decision", message: "Blocked", since: T, resumeStatus: "review", decisionId },
});

const entry = (id: string, at = T): InstructionThreadEntry => ({ id, at, text: `Instruction ${id}`, decisionId: "d1", decisionKind: "agent_failure", round: 0 });

// ----- domain ----------------------------------------------------------------------------

test("the panel answers correction_limit and agent_failure, never clarification, split, cost_limit or knowledge_update", () => {
  assert.equal(canProvideInstruction(blockedOn(), decision("correction_limit")), true);
  assert.equal(canProvideInstruction(blockedOn(), decision("agent_failure")), true);
  for (const kind of ["clarification", "split", "cost_limit", "knowledge_update", "pull_request_closed", "stalled_development"] as const) {
    assert.equal(canProvideInstruction(blockedOn(), decision(kind)), false, kind);
  }
  assert.equal(canProvideInstruction(blockedOn("other"), decision("agent_failure")), false, "the mission is blocked on another decision");
  assert.equal(canProvideInstruction(blockedOn(), decision("agent_failure", { status: "resolved" })), false, "already answered");
  assert.equal(canProvideInstruction({ status: "review", blocker: undefined }, decision("agent_failure")), false, "not blocked");
});

test("the thread keeps the latest INSTRUCTION_THREAD_CAP instructions, oldest first", () => {
  let thread: InstructionThreadEntry[] | undefined;
  for (let index = 0; index < INSTRUCTION_THREAD_CAP + 3; index += 1) thread = appendInstruction(thread, entry(`e${index}`));
  assert.equal(thread!.length, INSTRUCTION_THREAD_CAP);
  assert.equal(thread![0].id, "e3");
  assert.equal(thread!.at(-1)!.id, `e${INSTRUCTION_THREAD_CAP + 2}`);
});

test("the feedback carries the instruction, and the file's link when there is one", () => {
  assert.equal(instructionFeedback("  Use the brand icon  "), "Instruction from the owner: Use the brand icon");
  const withFile = instructionFeedback("Use the attached file as the favicon", FILE);
  assert.match(withFile, /^Instruction from the owner: Use the attached file as the favicon\n\nAttached file: \[favicon\.png\]\(https:\/\/x\.public\.blob\.vercel-storage\.com\/missions\/favicon-abc\.png\) \(image, 3 KB\)/);
});

test("the thread shows the owner's instructions and Claude Code's runs reported since the first one", () => {
  const report = (commentId: number, at: string, summary?: string) => ({ commentId, url: "u", at, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...(summary ? { summary } : {}) });
  const items = instructionThreadItems({
    instructionThread: [{ ...entry("e1", "2026-10-15T08:00:00.000Z"), attachment: FILE }, entry("e2", "2026-10-15T10:00:00.000Z")],
    developerUsage: {
      reports: [report(1, "2026-10-15T07:00:00.000Z", "Before the block"), report(2, "2026-10-15T09:00:00.000Z", "Converted the favicon"), report(3, "2026-10-15T09:30:00.000Z")],
    },
  });
  assert.deepEqual(
    items.map((item) => [item.author, item.text]),
    [
      ["owner", "Instruction e1"],
      ["developer", "Converted the favicon"],
      ["owner", "Instruction e2"],
    ],
  );
  assert.deepEqual(items[0].attachment, FILE);
  assert.deepEqual(instructionThreadItems({ developerUsage: { reports: [report(1, T, "x")] } }), [], "no thread before the first instruction");
});

// ----- service and orchestrator ---------------------------------------------------------

async function blockedMission(kind: DecisionKind, overrides: Partial<Mission> = {}) {
  const harness = createHarness();
  const project = await harness.createProject();
  const mission: Mission = {
    ...makeMission(1, { status: "blocked", projectId: project.id, id: "m-blocked" }),
    blocker: { kind: "decision", message: "Blocked", since: T, resumeStatus: "review", decisionId: "d1" },
    corrections: 3,
    feedback: ["Round 3 finding"],
    ...overrides,
  };
  await harness.store.createMission(mission);
  await harness.store.saveDecision(decision(kind, { projectId: project.id, missionId: mission.id }));
  return { harness, project, mission };
}

test("an instruction on correction_limit answers retry and becomes the round's feedback, with the file attached", async () => {
  const { harness, mission } = await blockedMission("correction_limit");
  const { result } = await harness.service.provideInstruction(OWNER, mission.id, { decisionId: "d1", text: "  Use the attached file as the favicon source  ", attachment: FILE });
  assert.equal(result.ok, true);
  assert.match(result.message, /Sent to Claude Code/);

  const answered = await harness.store.getDecision("d1");
  assert.equal(answered?.status, "resolved");
  assert.equal(answered?.answer?.optionId, "retry");
  const resumed = (await harness.store.getMission(mission.id))!;
  assert.equal(resumed.status, "in_progress", "a new development round starts");
  assert.equal(resumed.corrections, 4);
  assert.equal(resumed.feedback[0], "Round 3 finding");
  assert.equal(resumed.feedback[1], instructionFeedback("Use the attached file as the favicon source", FILE));
  assert.deepEqual(resumed.attachments, [FILE], "the run gets the file with the task's attached files");
  assert.equal(resumed.instructionThread?.length, 1);
  assert.equal(resumed.instructionThread?.[0].text, "Use the attached file as the favicon source");
  assert.equal(resumed.instructionThread?.[0].decisionKind, "correction_limit");
  assert.equal(resumed.instructionThread?.[0].round, 3);
  assert.deepEqual(resumed.instructionThread?.[0].attachment, FILE);
});

test("an instruction on agent_failure after a hand-over starts a new round from the pull request with it as feedback", async () => {
  const { harness, mission } = await blockedMission("agent_failure", {
    blocker: { kind: "decision", message: "Developer failed", since: T, resumeStatus: "in_progress", decisionId: "d1" },
    corrections: 0,
    feedback: [],
    dispatch: { round: 0, at: T, mode: "external", feedback: [] },
  });
  await harness.service.provideInstruction(OWNER, mission.id, { decisionId: "d1", text: "The icon is attached" });
  const resumed = (await harness.store.getMission(mission.id))!;
  assert.equal(resumed.status, "in_progress");
  assert.equal(resumed.corrections, 1, "a new round, so the developer is handed the task again");
  assert.equal(resumed.correctionAllowance, 1, "granted past the correction limit");
  assert.deepEqual(resumed.feedback, ["Instruction from the owner: The icon is attached"]);
  assert.equal(resumed.attachments, undefined, "no file, none added");
});

test("a retry of agent_failure without an instruction is unchanged: no feedback, no new round", async () => {
  const { harness, mission } = await blockedMission("agent_failure", {
    blocker: { kind: "decision", message: "Developer failed", since: T, resumeStatus: "in_progress", decisionId: "d1" },
    corrections: 0,
    feedback: [],
    dispatch: { round: 0, at: T, mode: "external", feedback: [] },
  });
  await harness.service.answerDecision(OWNER, "d1", { optionId: "retry" });
  const resumed = (await harness.store.getMission(mission.id))!;
  assert.equal(resumed.corrections, 0);
  assert.deepEqual(resumed.feedback, []);
});

test("the panel refuses an empty instruction, another kind of decision, a stale block and another owner's mission", async () => {
  const { harness, mission } = await blockedMission("agent_failure");
  await assert.rejects(harness.service.provideInstruction(OWNER, mission.id, { decisionId: "d1", text: "   " }), ValidationError);
  await assert.rejects(harness.service.provideInstruction("someone_else", mission.id, { decisionId: "d1", text: "Go" }), NotFoundError);
  await assert.rejects(harness.service.provideInstruction(OWNER, "missing", { decisionId: "d1", text: "Go" }), NotFoundError);

  const clarification = await blockedMission("clarification");
  await assert.rejects(clarification.harness.service.provideInstruction(OWNER, clarification.mission.id, { decisionId: "d1", text: "Go" }), ValidationError);
  assert.equal((await clarification.harness.store.getDecision("d1"))?.status, "open");
  assert.equal((await clarification.harness.store.getMission(clarification.mission.id))?.instructionThread, undefined);

  await harness.service.provideInstruction(OWNER, mission.id, { decisionId: "d1", text: "Go" });
  await assert.rejects(harness.service.provideInstruction(OWNER, mission.id, { decisionId: "d1", text: "Again" }), ValidationError, "the block was answered already");
});

test("the thread survives a later block answered another way, and further instructions add to it", async () => {
  const { harness, project, mission } = await blockedMission("correction_limit");
  await harness.service.provideInstruction(OWNER, mission.id, { decisionId: "d1", text: "First" });
  // Blocked again, then retried through the decision's own buttons (as a diagnosis's plan does).
  const again = (await harness.store.getMission(mission.id))!;
  await harness.store.updateMission({ ...again, status: "blocked", blocker: { kind: "decision", message: "Blocked", since: T, resumeStatus: "review", decisionId: "d2" } });
  await harness.store.saveDecision({ ...decision("correction_limit", { id: "d2", projectId: project.id, missionId: mission.id }) });
  await harness.service.answerDecision(OWNER, "d2", { optionId: "retry" });
  assert.deepEqual((await harness.store.getMission(mission.id))?.instructionThread?.map((item) => item.text), ["First"]);

  const third = (await harness.store.getMission(mission.id))!;
  await harness.store.updateMission({ ...third, status: "blocked", blocker: { kind: "decision", message: "Failed", since: T, resumeStatus: "in_progress", decisionId: "d3" } });
  await harness.store.saveDecision({ ...decision("agent_failure", { id: "d3", projectId: project.id, missionId: mission.id }) });
  await harness.service.provideInstruction(OWNER, mission.id, { decisionId: "d3", text: "Second" });
  const thread = (await harness.store.getMission(mission.id))?.instructionThread ?? [];
  assert.deepEqual(thread.map((item) => [item.text, item.decisionId]), [["First", "d1"], ["Second", "d3"]]);
});

// ----- API --------------------------------------------------------------------------------

const post = (body: unknown) => new Request("http://localhost/api/missions/m/provide-instruction", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

test("the route refuses a body without an instruction or decision, and a file that is not an uploaded attachment", async () => {
  let called = 0;
  const service = {
    provideInstruction: async () => {
      called += 1;
      return { project: { id: "p" }, mission: {}, result: { ok: true, message: "ok" } } as never;
    },
  };
  const verify = async () => [FILE];
  assert.equal((await provideInstructionResponse(service, OWNER, "m", post("not json"), verify)).response.status, 400);
  assert.equal((await provideInstructionResponse(service, OWNER, "m", post({ decisionId: "d1", instruction: "  " }), verify)).response.status, 400);
  assert.equal((await provideInstructionResponse(service, OWNER, "m", post({ instruction: "Go" }), verify)).response.status, 400);
  const forged = await provideInstructionResponse(service, OWNER, "m", post({ decisionId: "d1", instruction: "Go", attachment: { url: "https://evil.example/x.png", name: "x.png" } }), verify);
  assert.equal(forged.response.status, 400);
  assert.equal(called, 0);

  const sent = await provideInstructionResponse(service, OWNER, "m", post({ decisionId: "d1", instruction: "Go", attachment: { url: FILE.url, name: FILE.name } }), verify);
  assert.equal(sent.response.status, 200);
  assert.equal(sent.projectId, "p");
  assert.equal(called, 1);
});

test("the route passes the verified file on, and answers 404 and 409 for a missing mission or a stale block", async () => {
  const harnessed = await blockedMission("correction_limit");
  const verify = async () => [FILE];
  const ok = await provideInstructionResponse(harnessed.harness.service, OWNER, harnessed.mission.id, post({ decisionId: "d1", instruction: "Use it", attachment: { url: FILE.url, name: FILE.name } }), verify);
  assert.equal(ok.response.status, 200);
  assert.deepEqual((await harnessed.harness.store.getMission(harnessed.mission.id))?.instructionThread?.[0].attachment, FILE);
  assert.equal((await provideInstructionResponse(harnessed.harness.service, OWNER, harnessed.mission.id, post({ decisionId: "d1", instruction: "Again" }), verify)).response.status, 409);
  assert.equal((await provideInstructionResponse(harnessed.harness.service, OWNER, "missing", post({ decisionId: "d1", instruction: "Go" }), verify)).response.status, 404);
});

test("an API caller sends instructions with the bearer token and acts as the API owner; the session is never consulted", async () => {
  const config = { token: "s3cret-token", ownerId: OWNER };
  let consulted = 0;
  const session = async () => {
    consulted += 1;
    return "signed-in";
  };
  assert.deepEqual(await instructionOwner("Bearer s3cret-token", config, session), { owner: OWNER });
  const denied = await instructionOwner("Bearer wrong", config, session);
  assert.ok("response" in denied && denied.response.status === 401);
  const unconfigured = await instructionOwner("Bearer s3cret-token", undefined, session);
  assert.ok("response" in unconfigured && unconfigured.response.status === 503);
  assert.equal(consulted, 0);
  assert.deepEqual(await instructionOwner(null, config, session), { owner: "signed-in" });
  const anonymous = await instructionOwner(null, config, async () => undefined);
  assert.ok("response" in anonymous && anonymous.response.status === 401);
});
