import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { ExplorationInput } from "./agents/contracts";
import { UNBLOCK_PLAN_SCHEMA } from "./agents/language-model";
import { createSimulationProvider } from "./agents/simulation";
import type { Decision, DecisionKind, Mission } from "./domain/types";
import { isFeatureEnabled, UNBLOCK_PLAN_FLAG } from "@/lib/feature-flags";
import { ValidationError } from "./service";
import { createHarness, OWNER } from "./test-harness";
import { makeMission } from "./testing";
import { hasApplyButton, latestUnblockPlan, manualMergeNote, parseUnblockPlan, UNBLOCK_ACTIONS, UNBLOCK_PLAN_FIELDS, unblockPlanApplicability, unblockPlanView, type UnblockPlan } from "./unblock-plan";

const T = "2026-10-05T10:00:00.000Z";
const BASIS = { decisionId: "d1", headSha: "abc1234def" };
const FLAG = "FEATURE_FLAG_UNBLOCK_PLAN";

function raw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rootCause: "The fitting still runs for ordinary releases. The guard checks the wrong list.",
    evidence: ["src/lib/release-notes.ts:42 checks plan.missions", "Review round 6 repeats the finding"],
    confidence: "high",
    action: "another_round",
    rationale: "One targeted fix closes the finding.",
    instructions: "Only fit notes when the plan holds dark missions or completing deliverables.",
    questions: [],
    ...overrides,
  };
}

function plan(overrides: Partial<UnblockPlan> = {}): UnblockPlan {
  const parsed = parseUnblockPlan(raw(), BASIS);
  assert.ok(parsed.ok);
  return { ...parsed.plan, ...overrides };
}

const decision = (overrides: Partial<Decision> = {}): Decision => ({
  id: "d1",
  projectId: "p",
  missionId: "m",
  kind: "correction_limit",
  question: "?",
  options: [
    { id: "retry", label: "Give the developer another round" },
    { id: "cancel", label: "Cancel the mission" },
  ],
  allowFreeText: true,
  status: "open",
  createdAt: T,
  ...overrides,
});

const blocked = (headSha = BASIS.headSha): Pick<Mission, "status" | "blocker" | "pullRequest"> => ({
  status: "blocked",
  blocker: { kind: "decision", message: "Correction limit", since: T, resumeStatus: "review", decisionId: "d1" },
  pullRequest: { number: 543, url: "u", branch: "b", title: "t", headSha, state: "open", draft: false, mergeable: true, behind: false, checks: "passing", files: [] },
});

// ----- parser --------------------------------------------------------------------------

test("parseUnblockPlan accepts every catalogue action with valid fields, and stamps the decision and head it was made against", () => {
  for (const action of UNBLOCK_ACTIONS) {
    const parsed = parseUnblockPlan(raw({ action, questions: ["Is the finding right?"] }), BASIS);
    assert.ok(parsed.ok, action);
    assert.equal(parsed.plan.action, action);
    assert.equal(parsed.plan.decisionId, "d1");
    assert.equal(parsed.plan.headSha, "abc1234def");
    assert.equal(parsed.plan.instructions !== undefined, action === "another_round" || action === "follow_up_mission", `${action} keeps instructions only when it uses them`);
    assert.equal(parsed.plan.questions !== undefined, action === "needs_human", `${action} keeps questions only for needs_human`);
  }
});

test("the model schema asks exactly the fields the parser accepts, all required, and never decisionId or headSha", () => {
  const schema = UNBLOCK_PLAN_SCHEMA as { properties: Record<string, unknown>; required: string[]; additionalProperties: boolean };
  assert.deepEqual(Object.keys(schema.properties).sort(), [...UNBLOCK_PLAN_FIELDS].sort());
  assert.deepEqual([...schema.required].sort(), [...UNBLOCK_PLAN_FIELDS].sort());
  assert.equal(schema.additionalProperties, false);
  assert.equal("decisionId" in schema.properties || "headSha" in schema.properties, false);
});

test("every schema-shaped output round-trips: unused instructions/questions are accepted, and a stored plan re-parses to itself", () => {
  for (const action of UNBLOCK_ACTIONS) {
    // What the strict schema makes the model send: every field, "" and [] where the action uses none.
    const output = raw({
      action,
      instructions: action === "another_round" || action === "follow_up_mission" ? "Do the targeted fix" : "",
      questions: action === "needs_human" ? ["Is the finding right?"] : [],
    });
    const parsed = parseUnblockPlan(output, BASIS);
    assert.ok(parsed.ok, action);
    const { decisionId, headSha, ...written } = parsed.plan;
    assert.deepEqual({ decisionId, headSha }, BASIS, `${action}: stamped by Kairen`);
    const again = parseUnblockPlan({ instructions: "", questions: [], ...written }, BASIS);
    assert.ok(again.ok, action);
    assert.deepEqual(again.plan, parsed.plan, `${action}: the stored plan is stable`);
    // Filled-in fields the action does not use are ignored rather than rejected.
    const extra = parseUnblockPlan(raw({ action, instructions: "x", questions: ["y"] }), BASIS);
    assert.ok(extra.ok, `${action} with unused fields filled`);
  }
});

test("parseUnblockPlan rejects an action outside the catalogue, and any invalid field", () => {
  const cases: Array<[string, unknown]> = [
    ["merge", raw({ action: "merge" })],
    ["approve", raw({ action: "approve" })],
    ["empty action", raw({ action: "" })],
    ["no action", raw({ action: undefined })],
    ["unknown field", raw({ autoMerge: true })],
    ["confidence", raw({ confidence: "certain" })],
    ["empty rootCause", raw({ rootCause: "  " })],
    ["overlong rootCause", raw({ rootCause: "x".repeat(1201) })],
    ["no evidence", raw({ evidence: [] })],
    ["evidence not strings", raw({ evidence: [1, 2] })],
    ["too much evidence", raw({ evidence: Array.from({ length: 11 }, (_, index) => `fact ${index}`) })],
    ["empty rationale", raw({ rationale: "" })],
    ["another_round without instructions", raw({ instructions: "" })],
    ["follow_up_mission without instructions", raw({ action: "follow_up_mission", instructions: "" })],
    ["needs_human without questions", raw({ action: "needs_human", questions: [] })],
    ["not an object", "another_round"],
    ["an array", [raw()]],
    ["null", null],
  ];
  for (const [name, value] of cases) assert.equal(parseUnblockPlan(value, BASIS).ok, false, name);
});

// ----- applicability -------------------------------------------------------------------

test("an open decision, the mission still blocked on it and the same head: the plan applies with its option and text", () => {
  assert.deepEqual(unblockPlanApplicability(plan(), { decision: decision(), mission: blocked() }), {
    ok: true,
    application: { kind: "answer", optionId: "retry", text: "Only fit notes when the plan holds dark missions or completing deliverables." },
  });
  assert.deepEqual(unblockPlanApplicability(plan({ action: "cancel", instructions: undefined }), { decision: decision(), mission: blocked() }), { ok: true, application: { kind: "answer", optionId: "cancel" } });
  const failure = decision({ kind: "agent_failure", options: [{ id: "retry", label: "Retry" }, { id: "cancel", label: "Cancel" }] });
  assert.deepEqual(unblockPlanApplicability(plan({ action: "retry_agent", instructions: undefined }), { decision: failure, mission: blocked() }), { ok: true, application: { kind: "answer", optionId: "retry" } });
  assert.deepEqual(unblockPlanApplicability(plan({ action: "follow_up_mission", instructions: "Split the notes fix" }), { decision: decision(), mission: blocked() }), {
    ok: true,
    application: { kind: "draft", direction: "Split the notes fix" },
  });
});

test("a closed decision or a changed PR head makes the plan stale, with its reason", () => {
  const closed = unblockPlanApplicability(plan(), { decision: decision({ status: "resolved" }), mission: blocked() });
  assert.ok(!closed.ok);
  assert.match(closed.reason, /already been settled/);
  const moved = unblockPlanApplicability(plan(), { decision: decision(), mission: blocked("fff9999aaa") });
  assert.ok(!moved.ok);
  assert.match(moved.reason, /pull request head changed.*abc1234 → fff9999.*run Unblock again/);
  const unblocked = unblockPlanApplicability(plan(), { decision: decision(), mission: { ...blocked(), status: "review", blocker: undefined } });
  assert.ok(!unblocked.ok);
  assert.ok(!unblockPlanApplicability(plan(), { mission: blocked() }).ok, "the decision is gone");
});

test("a plan whose option the decision does not offer, or whose action does not fit the decision kind, does not apply", () => {
  assert.ok(!unblockPlanApplicability(plan({ action: "refresh_base", instructions: undefined }), { decision: decision(), mission: blocked() }).ok, "refresh_base is not offered");
  assert.ok(!unblockPlanApplicability(plan({ action: "another_round" }), { decision: decision({ kind: "agent_failure" }), mission: blocked() }).ok);
  assert.ok(!unblockPlanApplicability(plan({ action: "retry_agent", instructions: undefined }), { decision: decision(), mission: blocked() }).ok, "retry_agent answers no correction_limit");
});

test("merge_as_is and needs_human have no Appliquer button; merge_as_is points to the manual merge", () => {
  assert.deepEqual(
    UNBLOCK_ACTIONS.filter((action) => hasApplyButton({ action })),
    ["another_round", "refresh_base", "retry_agent", "follow_up_mission", "cancel"],
  );
  const view = unblockPlanView({ number: 3 }, { messageId: "msg", plan: plan({ action: "merge_as_is", instructions: undefined }) }, { decision: decision(), mission: blocked() });
  assert.equal(view.stale, undefined);
  assert.equal(view.mergeNote, manualMergeNote(blocked()));
  assert.match(view.mergeNote!, /merge PR #543 on GitHub yourself/);
});

test("latestUnblockPlan picks the most recent message carrying a plan", () => {
  const first = plan();
  const second = plan({ action: "cancel" });
  assert.deepEqual(latestUnblockPlan([{ id: "a", unblockPlan: first }, { id: "b" }, { id: "c", unblockPlan: second }, { id: "d" }]), { messageId: "c", plan: second });
  assert.equal(latestUnblockPlan([{ id: "a" }]), undefined);
});

// ----- the flag ------------------------------------------------------------------------

// A release activates the flag by flipping its file, so these tests read the
// registered value instead of assuming the flag is still off.
function registeredUnblockPlan(): unknown {
  return JSON.parse(readFileSync(path.join(process.cwd(), "feature-flags", "unblock-plan.json"), "utf8")).enabled;
}

test("the unblock-plan flag is registered, and FEATURE_FLAG_UNBLOCK_PLAN wins over feature-flags.json", () => {
  assert.equal(typeof registeredUnblockPlan(), "boolean");
  assert.equal(isFeatureEnabled(UNBLOCK_PLAN_FLAG, {}), registeredUnblockPlan());
  assert.equal(isFeatureEnabled(UNBLOCK_PLAN_FLAG, { [FLAG]: "true" }), true);
  assert.equal(isFeatureEnabled(UNBLOCK_PLAN_FLAG, { [FLAG]: "false" }), false);
  assert.equal(isFeatureEnabled("cockpit-overview", { FEATURE_FLAG_COCKPIT_OVERVIEW: "false" }), false, "the override turns a registered flag off");
  assert.equal(isFeatureEnabled("not-registered", {}), false);
});

test("the flag's own feature-flags/<name>.json wins over the legacy feature-flags.json, and the override wins over both", () => {
  assert.equal(typeof registeredUnblockPlan(), "boolean", "registered in its own file");
  assert.equal(isFeatureEnabled(UNBLOCK_PLAN_FLAG, {}, () => ({ enabled: true })), true, "the own file decides");
  assert.equal(isFeatureEnabled("cockpit-overview", {}, () => ({ enabled: false })), false, "the own file wins over the legacy entry");
  assert.equal(isFeatureEnabled("cockpit-overview", {}, () => null), true, "without an own file, the legacy entry decides");
  assert.equal(isFeatureEnabled(UNBLOCK_PLAN_FLAG, { [FLAG]: "false" }, () => ({ enabled: true })), false);
  assert.equal(isFeatureEnabled(UNBLOCK_PLAN_FLAG, { [FLAG]: "true" }, () => ({ enabled: false })), true);
});

// ----- end to end through the service --------------------------------------------------

async function withFlag<T>(value: string | undefined, run: () => Promise<T>): Promise<T> {
  const previous = process.env[FLAG];
  if (value === undefined) delete process.env[FLAG];
  else process.env[FLAG] = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[FLAG];
    else process.env[FLAG] = previous;
  }
}

async function diagnosed(answerPlan: unknown, kind: DecisionKind = "correction_limit") {
  const seen: ExplorationInput[] = [];
  const explorer = { ...createSimulationProvider() };
  explorer.explore = async (_context, input) => {
    seen.push(input);
    return { answer: "The guard checks the wrong list.", files: [], ...(input.unblockPlan ? { unblockPlan: answerPlan } : {}) };
  };
  const harness = createHarness({ providers: { simulation: explorer } });
  const project = await harness.createProject();
  const mission: Mission = {
    ...makeMission(1, { status: "blocked", projectId: project.id, id: "m-blocked" }),
    blocker: { kind: "decision", message: "Correction limit reached", since: T, resumeStatus: "review", decisionId: "d1" },
    corrections: 3,
    feedback: ["Round 3 finding"],
  };
  await harness.store.createMission(mission);
  const options = kind === "correction_limit" ? [{ id: "retry", label: "Give the developer another round" }, { id: "cancel", label: "Cancel the mission" }] : [{ id: "retry", label: "Retry" }, { id: "cancel", label: "Cancel the mission" }];
  await harness.store.saveDecision({ id: "d1", projectId: project.id, missionId: mission.id, kind, question: "What now?", options, allowFreeText: false, status: "open", createdAt: T });
  const { exploration: started } = await harness.service.diagnoseBlocker(OWNER, project.slug, "d1");
  const { exploration } = await harness.service.answerExploration(OWNER, project.slug, started.number);
  return { harness, project, mission, exploration, seen, message: exploration.messages.at(-1)! };
}

test("with the flag off, no plan is asked for or stored and explorations render as before", async () => {
  await withFlag("false", async () => {
    const { harness, project, exploration, seen, message } = await diagnosed(raw());
    assert.equal(seen[0].unblockPlan, undefined);
    assert.equal(message.unblockPlan, undefined);
    const view = await harness.service.exploration(OWNER, project.slug, exploration.number);
    assert.equal(view.unblock, undefined);
    await assert.rejects(harness.service.applyUnblockPlan(OWNER, project.slug, exploration.number, message.id), ValidationError);
  });
});

test("a plan with an action outside the catalogue is ignored: the answer stands with no plan", async () => {
  await withFlag("true", async () => {
    const { harness, project, exploration, seen, message } = await diagnosed(raw({ action: "merge_now" }));
    assert.equal(seen[0].unblockPlan, true, "asked for on a diagnosis");
    assert.equal(message.content, "The guard checks the wrong list.");
    assert.equal(message.unblockPlan, undefined);
    assert.equal((await harness.service.exploration(OWNER, project.slug, exploration.number)).unblock, undefined);
  });
});

test("an ordinary exploration never asks for a plan, flag on", async () => {
  await withFlag("true", async () => {
    const seen: ExplorationInput[] = [];
    const explorer = { ...createSimulationProvider() };
    explorer.explore = async (_context, input) => {
      seen.push(input);
      return { answer: "Yes.", files: [] };
    };
    const harness = createHarness({ providers: { simulation: explorer } });
    const project = await harness.createProject();
    const { exploration } = await harness.service.startExploration(OWNER, project.slug, "Can we add dark mode?");
    await harness.service.answerExploration(OWNER, project.slug, exploration.number);
    assert.equal(seen[0].unblockPlan, undefined);
  });
});

test("Appliquer on another_round answers the decision with retry, and its instructions reach the developer as feedback", async () => {
  await withFlag("true", async () => {
    const { harness, project, mission, exploration, message } = await diagnosed(raw());
    assert.equal(message.unblockPlan?.action, "another_round");
    const view = await harness.service.exploration(OWNER, project.slug, exploration.number);
    assert.equal(view.unblock?.messageId, message.id);
    assert.equal(view.unblock?.stale, undefined);
    const missionView = await harness.service.missionView(OWNER, project.slug, mission.number);
    assert.equal(missionView.unblockPlans?.d1?.messageId, message.id, "summarised under the decision on the mission page");
    const { result } = await harness.service.applyUnblockPlan(OWNER, project.slug, exploration.number, message.id);
    assert.equal(result.ok, true);
    const answered = await harness.store.getDecision("d1");
    assert.equal(answered?.status, "resolved");
    assert.deepEqual(answered?.answer, { optionId: "retry", text: raw().instructions });
    const resumed = await harness.store.getMission(mission.id);
    assert.equal(resumed?.status, "in_progress");
    assert.deepEqual(resumed?.feedback, ["Round 3 finding", raw().instructions]);
  });
});

test("answerDecision forwards a correction_limit answer's text to the developer as feedback", async () => {
  const { harness, mission } = await withFlag("false", () => diagnosed(raw()));
  await harness.service.answerDecision(OWNER, "d1", { optionId: "retry", text: "Check the release list, not the plan" });
  assert.deepEqual((await harness.store.getMission(mission.id))?.feedback, ["Round 3 finding", "Check the release list, not the plan"]);
});

test("a plan whose decision closed, or whose PR head moved, shows the reason and cannot be applied", async () => {
  await withFlag("true", async () => {
    const { harness, project, mission, exploration, message } = await diagnosed(raw());
    await harness.store.updateMission({ ...(await harness.store.getMission(mission.id))!, pullRequest: blocked("fff9999aaa").pullRequest });
    const view = await harness.service.exploration(OWNER, project.slug, exploration.number);
    assert.match(view.unblock?.stale ?? "", /pull request head changed/);
    await assert.rejects(harness.service.applyUnblockPlan(OWNER, project.slug, exploration.number, message.id), (error) => error instanceof ValidationError && /pull request head/.test(error.message));
    assert.equal((await harness.store.getDecision("d1"))?.status, "open");

    await harness.store.saveDecision({ ...(await harness.store.getDecision("d1"))!, status: "resolved", resolvedAt: T });
    const closed = await harness.service.exploration(OWNER, project.slug, exploration.number);
    assert.match(closed.unblock?.stale ?? "", /already been settled/);
    await assert.rejects(harness.service.applyUnblockPlan(OWNER, project.slug, exploration.number, message.id), ValidationError);
  });
});

test("follow_up_mission is not applied: it drafts the mission, and only the owner's conversion of the draft creates it", async () => {
  await withFlag("true", async () => {
    const { harness, project, mission, exploration, message } = await diagnosed(raw({ action: "follow_up_mission", instructions: "Move the notes fitting to its own mission" }));
    await assert.rejects(harness.service.applyUnblockPlan(OWNER, project.slug, exploration.number, message.id), ValidationError, "no generic Appliquer");
    assert.equal((await harness.store.getExploration(exploration.id))?.draft, undefined);

    const { exploration: drafted } = await harness.service.draftUnblockFollowUp(OWNER, project.slug, exploration.number, message.id);
    assert.ok(drafted.draft, "a draft waits for the owner");
    assert.equal((await harness.service.exploration(OWNER, project.slug, exploration.number)).unblock?.drafted, true, "the card says the draft waits");
    assert.equal((await harness.store.listMissions(project.id)).length, 1, "no mission until the owner converts the draft");
    assert.equal((await harness.store.getDecision("d1"))?.status, "open");
    assert.equal((await harness.store.getMission(mission.id))?.status, "blocked");
    // From here the draft is the ordinary exploration draft: the owner's `convertExploration` creates the mission (explorations.test.ts).
    assert.equal(drafted.status, "open", "not converted");
  });
});

test("only a follow_up_mission plan drafts a mission", async () => {
  await withFlag("true", async () => {
    const { harness, project, exploration, message } = await diagnosed(raw());
    await assert.rejects(harness.service.draftUnblockFollowUp(OWNER, project.slug, exploration.number, message.id), ValidationError);
  });
});

test("merge_as_is and needs_human apply nothing: Kairen never merges", async () => {
  await withFlag("true", async () => {
    for (const action of ["merge_as_is", "needs_human"]) {
      const { harness, project, mission, exploration, message } = await diagnosed(raw({ action, questions: ["Is the review finding right?"] }));
      assert.equal(message.unblockPlan?.action, action);
      await assert.rejects(harness.service.applyUnblockPlan(OWNER, project.slug, exploration.number, message.id), ValidationError, action);
      assert.equal((await harness.store.getDecision("d1"))?.status, "open", action);
      assert.deepEqual(await harness.store.getMission(mission.id), mission, action);
    }
  });
});

test("Appliquer on cancel cancels the mission through the decision's cancel option", async () => {
  await withFlag("true", async () => {
    const { harness, project, mission, exploration, message } = await diagnosed(raw({ action: "cancel" }), "agent_failure");
    await harness.service.applyUnblockPlan(OWNER, project.slug, exploration.number, message.id);
    assert.deepEqual((await harness.store.getDecision("d1"))?.answer, { optionId: "cancel", text: undefined });
    assert.equal((await harness.store.getMission(mission.id))?.status, "cancelled");
  });
});
