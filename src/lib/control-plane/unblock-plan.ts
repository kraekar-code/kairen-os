import type { Decision, Mission } from "./domain/types";

/**
 * The unblock plan: what the Explorer proposes, alongside its prose, at the
 * end of a diagnosis exploration. One action from a closed catalogue, each
 * mapped onto an option the blocking decision already offers, so applying it
 * answers that decision like the owner would (`answerDecision`) and adds no
 * state transition of its own. Pure: no I/O.
 */

/** The closed catalogue of actions a plan may propose. */
export const UNBLOCK_ACTIONS = ["another_round", "refresh_base", "retry_agent", "follow_up_mission", "merge_as_is", "cancel", "needs_human"] as const;
export type UnblockAction = (typeof UNBLOCK_ACTIONS)[number];

export const UNBLOCK_CONFIDENCES = ["high", "medium", "low"] as const;
export type UnblockConfidence = (typeof UNBLOCK_CONFIDENCES)[number];

/**
 * The fields the Explorer writes, exactly: its output schema is built from
 * this list (`agents/language-model/explorer.ts`) and `parseUnblockPlan` accepts no
 * other, so the two cannot drift. The schema is strict, so the model always
 * sends all of them: `instructions` is "" and `questions` [] when the action
 * does not use them, and the parser accepts that. `decisionId` and `headSha`
 * are not among them: Kairen stamps them from the diagnosis, never the model.
 */
export const UNBLOCK_PLAN_FIELDS = ["rootCause", "evidence", "confidence", "action", "rationale", "instructions", "questions"] as const;
export type UnblockPlanField = (typeof UNBLOCK_PLAN_FIELDS)[number];

export interface UnblockPlan {
  /** The most likely root cause, in 2-3 sentences. */
  rootCause: string;
  /** The facts from the dossier and the code the cause rests on. */
  evidence: string[];
  confidence: UnblockConfidence;
  action: UnblockAction;
  /** Why this action, rather than another one. */
  rationale: string;
  /** another_round: the targeted instructions sent to the developer; follow_up_mission: what the follow-up mission must do. */
  instructions?: string;
  /** needs_human: the questions the owner has to settle. */
  questions?: string[];
  /** The decision the plan answers; stamped by Kairen from the diagnosis, not written by the model. */
  decisionId: string;
  /** The pull request's head the diagnosis read, when the mission had one; stamped by Kairen like `decisionId`. */
  headSha?: string;
}

export type UnblockPlanResult = { ok: true; plan: UnblockPlan } | { ok: false; reason: string };

const ROOT_CAUSE_CHARS = 1200;
const FIELD_CHARS = 2000;
const INSTRUCTIONS_CHARS = 4000;
const MAX_EVIDENCE = 10;
const MAX_QUESTIONS = 6;
const FIELDS: ReadonlySet<string> = new Set(UNBLOCK_PLAN_FIELDS);

function isAction(value: unknown): value is UnblockAction {
  return typeof value === "string" && (UNBLOCK_ACTIONS as readonly string[]).includes(value);
}

function isConfidence(value: unknown): value is UnblockConfidence {
  return typeof value === "string" && (UNBLOCK_CONFIDENCES as readonly string[]).includes(value);
}

/** A list of non-empty strings, each within `chars`, or undefined when it is anything else. */
function texts(value: unknown, max: number, chars: number): string[] | undefined {
  if (!Array.isArray(value) || value.length > max) return undefined;
  const items = value.map((item) => (typeof item === "string" ? item.trim() : ""));
  return items.every((item) => item && item.length <= chars) ? items : undefined;
}

/**
 * Strictly parses the Explorer's plan: `{ rootCause, evidence, confidence,
 * action, rationale, instructions, questions }` (`UNBLOCK_PLAN_FIELDS`, the
 * schema the model fills). The whole plan is rejected
 * when anything is off: an unknown field, an action outside the catalogue, a
 * confidence other than high/medium/low, an empty or overlong text, no
 * evidence, another_round or follow_up_mission without instructions,
 * needs_human without questions. `instructions` and `questions` are kept
 * only for the actions that use them. `basis` is what the diagnosis was made
 * against, stored with the plan for `unblockPlanApplicability`.
 */
export function parseUnblockPlan(value: unknown, basis: { decisionId: string; headSha?: string }): UnblockPlanResult {
  const reject = (reason: string): UnblockPlanResult => ({ ok: false, reason });
  if (typeof value !== "object" || value === null || Array.isArray(value)) return reject("the plan is not an object");
  const source = value as Record<string, unknown>;
  const unknown = Object.keys(source).find((key) => !FIELDS.has(key));
  if (unknown) return reject(`unknown field ${unknown}`);
  if (!isAction(source.action)) return reject(`action ${JSON.stringify(source.action)} is not in the catalogue`);
  if (!isConfidence(source.confidence)) return reject(`confidence ${JSON.stringify(source.confidence)} is not high, medium or low`);
  const rootCause = typeof source.rootCause === "string" ? source.rootCause.trim() : "";
  if (!rootCause || rootCause.length > ROOT_CAUSE_CHARS) return reject("rootCause is empty or too long");
  const rationale = typeof source.rationale === "string" ? source.rationale.trim() : "";
  if (!rationale || rationale.length > FIELD_CHARS) return reject("rationale is empty or too long");
  const evidence = texts(source.evidence, MAX_EVIDENCE, FIELD_CHARS);
  if (!evidence?.length) return reject("evidence must list 1 to 10 non-empty facts");
  const action = source.action;
  const plan: UnblockPlan = { rootCause, evidence, confidence: source.confidence, action, rationale, decisionId: basis.decisionId, ...(basis.headSha ? { headSha: basis.headSha } : {}) };
  if (action === "another_round" || action === "follow_up_mission") {
    const instructions = typeof source.instructions === "string" ? source.instructions.trim() : "";
    if (!instructions || instructions.length > INSTRUCTIONS_CHARS) return reject(`${action} needs instructions`);
    plan.instructions = instructions;
  }
  if (action === "needs_human") {
    const questions = texts(source.questions, MAX_QUESTIONS, FIELD_CHARS);
    if (!questions?.length) return reject("needs_human needs questions");
    plan.questions = questions;
  }
  return { ok: true, plan };
}

/** The decision kinds each action can answer. */
const ACTION_KINDS: Record<UnblockAction, readonly Decision["kind"][]> = {
  another_round: ["correction_limit"],
  refresh_base: ["correction_limit"],
  retry_agent: ["agent_failure", "pull_request_closed"],
  follow_up_mission: ["correction_limit", "agent_failure", "pull_request_closed"],
  merge_as_is: ["correction_limit"],
  cancel: ["correction_limit", "agent_failure", "pull_request_closed"],
  needs_human: ["correction_limit", "agent_failure", "pull_request_closed"],
};

/** The decision option each action answers with; none for the actions that answer no decision. */
const ACTION_OPTIONS: Partial<Record<UnblockAction, string>> = { another_round: "retry", refresh_base: "refresh_base", retry_agent: "retry", cancel: "cancel" };

/** Whether the plan's action has an Apply button at all: merge_as_is and needs_human leave the move to the owner. */
export function hasApplyButton(plan: Pick<UnblockPlan, "action">): boolean {
  return plan.action !== "merge_as_is" && plan.action !== "needs_human";
}

/** What applying the plan does: answer the decision with an option (and the developer's instructions), or draft the follow-up mission. */
export type UnblockApplication = { kind: "answer"; optionId: string; text?: string } | { kind: "draft"; direction: string } | { kind: "none" };

export type UnblockApplicability = { ok: true; application: UnblockApplication } | { ok: false; reason: string };

/**
 * Whether the plan still applies: its decision is open, the mission is still
 * blocked on it, the decision offers the plan's option, and the pull
 * request's head is the one the diagnosis read. Otherwise the reason, shown
 * in place of the button.
 */
export function unblockPlanApplicability(
  plan: UnblockPlan,
  current: { decision?: Pick<Decision, "id" | "kind" | "status" | "options">; mission?: Pick<Mission, "status" | "blocker" | "pullRequest"> },
): UnblockApplicability {
  const { decision, mission } = current;
  if (!decision || decision.id !== plan.decisionId) return { ok: false, reason: "This diagnosis's decision no longer exists." };
  if (decision.status !== "open") return { ok: false, reason: "The decision has already been settled: this plan no longer applies." };
  if (!mission || mission.status !== "blocked" || mission.blocker?.decisionId !== decision.id) return { ok: false, reason: "The mission is no longer blocked on this decision." };
  const headSha = mission.pullRequest?.headSha;
  if ((plan.headSha ?? "") !== (headSha ?? "")) {
    const short = (sha: string | undefined) => (sha ? sha.slice(0, 7) : "none");
    return { ok: false, reason: `The pull request head changed since the diagnosis (${short(plan.headSha)} → ${short(headSha)}): run Unblock again.` };
  }
  if (!ACTION_KINDS[plan.action].includes(decision.kind)) return { ok: false, reason: `The ${plan.action} action does not answer a ${decision.kind} decision.` };
  const optionId = ACTION_OPTIONS[plan.action];
  if (optionId) {
    if (!decision.options.some((option) => option.id === optionId)) return { ok: false, reason: `The decision does not offer the ${optionId} option.` };
    return { ok: true, application: { kind: "answer", optionId, ...(plan.action === "another_round" && plan.instructions ? { text: plan.instructions } : {}) } };
  }
  if (plan.action === "follow_up_mission") return { ok: true, application: { kind: "draft", direction: plan.instructions ?? "" } };
  return { ok: true, application: { kind: "none" } };
}

/** Merging the PR by hand is always an answer to a correction_limit decision: the next GitHub sync resolves it. */
export function manualMergeNote(mission: Pick<Mission, "pullRequest">): string {
  return mission.pullRequest ? `You can also merge PR #${mission.pullRequest.number} on GitHub yourself: Kairen then counts the mission as merged.` : "";
}

/** The latest plan of a conversation, with the message that carries it. */
export function latestUnblockPlan(messages: ReadonlyArray<{ id: string; unblockPlan?: UnblockPlan }>): { messageId: string; plan: UnblockPlan } | undefined {
  const message = [...messages].reverse().find((candidate) => candidate.unblockPlan);
  return message?.unblockPlan ? { messageId: message.id, plan: message.unblockPlan } : undefined;
}

/** What the plan card shows: the plan, whether it still applies (and why not), and the manual-merge note for merge_as_is. */
export interface UnblockPlanView {
  explorationNumber: number;
  messageId: string;
  plan: UnblockPlan;
  /** Absent while the plan applies; the reason it no longer does otherwise. */
  stale?: string;
  /** merge_as_is: how the owner merges the PR themselves (`manualMergeNote`). */
  mergeNote?: string;
  /** follow_up_mission: the mission's draft already waits in the exploration for the owner to review and create. */
  drafted?: boolean;
}

export function unblockPlanView(
  exploration: { number: number; draft?: unknown },
  latest: { messageId: string; plan: UnblockPlan },
  current: Parameters<typeof unblockPlanApplicability>[1],
): UnblockPlanView {
  const applicability = unblockPlanApplicability(latest.plan, current);
  const mergeNote = latest.plan.action === "merge_as_is" && current.mission ? manualMergeNote(current.mission) : "";
  const drafted = latest.plan.action === "follow_up_mission" && Boolean(exploration.draft);
  return { explorationNumber: exploration.number, ...latest, ...(applicability.ok ? {} : { stale: applicability.reason }), ...(mergeNote ? { mergeNote } : {}), ...(drafted ? { drafted } : {}) };
}
