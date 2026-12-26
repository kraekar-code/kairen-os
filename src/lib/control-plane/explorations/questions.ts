import { backlogPriority } from "../backlog";
import { type BlockerDossier, renderBlockerDossier } from "../blocker-dossier";
import type { BacklogItem, CoachAction, Decision, Exploration, ExplorationDiagnosis, FrictionLead, Idea, Mission } from "../domain/types";
import type { MissionDraftInput } from "./shared";

/** The first question of an exploration opened from another screen, and the idea or request it becomes. */

/**
 * The first message of an exploration opened from a Business Coach action:
 * the recommendation as the coach wrote it, then the question to explore.
 */
export function coachActionQuestion(action: Pick<CoachAction, "title" | "rationale" | "estimatedMonthlyRevenueUsd" | "unblocksSelling">): string {
  const lines = [`The Business Coach recommends: ${action.title.trim()}`, "", `Why: ${action.rationale.trim()}`];
  if (action.unblocksSelling?.trim()) lines.push(`Unblocks selling: ${action.unblocksSelling.trim()}`);
  lines.push(`Estimated impact: about $${Math.round(action.estimatedMonthlyRevenueUsd).toLocaleString("en-US")}/month`, "", "How should we go about it on this project, and what is the smallest first step?");
  return lines.join("\n");
}

/** The first message of an exploration opened from a friction lead: the lead as the Product Owner wrote it, then the question to explore. */
export function frictionLeadQuestion(lead: Pick<FrictionLead, "title" | "friction" | "improvement">): string {
  return [`The Product Owner's friction review proposes: ${lead.title.trim()}`, "", `Friction observed: ${lead.friction.trim()}`, "", `Proposed improvement: ${lead.improvement.trim()}`, "", "How should we go about it, and what is the smallest first step?"].join("\n");
}

/** The idea a friction lead is kept as: its title, and the friction with the proposed improvement as the summary. */
export function frictionLeadIdea(lead: Pick<FrictionLead, "title" | "friction" | "improvement">): { title: string; summary: string } {
  return { title: lead.title.trim().slice(0, 120), summary: `${lead.friction.trim()}\n\nProposed improvement: ${lead.improvement.trim()}`.slice(0, 1200) };
}

/** The first message of an exploration opened from a backlog item:the item as groomed, then the question to explore. */
export function backlogItemQuestion(item: Pick<BacklogItem, "title" | "summary" | "size" | "valueRationale" | "priority" | "audit">): string {
  const priority = backlogPriority(item);
  const lines = [`The backlog proposes: ${item.title.trim()}`, "", item.summary.trim(), "", `Size: ${item.size}`, ...(priority ? [`Priority: ${priority}`] : [])];
  if (item.valueRationale?.trim()) lines.push(`Why it is worth it: ${item.valueRationale.trim()}`);
  if (item.audit) lines.push(...auditLines(item.audit));
  lines.push("", "How should we go about it on this project, and what is the smallest first step?");
  return lines.join("\n");
}

/**
 * The most characters a diagnosis's dossier may take in the Explorer's
 * prompt. With up to `EXPLORER_TOTAL_CHARS` of files and the conversation,
 * it keeps the answer within a 200K-token window; past it, the diff is cut first.
 */
export const EXPLORER_DOSSIER_CHARS = 80_000;

/** How many files the dossier names (its PR files first among them) are read whatever the Explorer picks. */
export const EXPLORER_DOSSIER_FILES = 15;

const DIAGNOSIS_TITLE_CHARS = 80;

/**
 * The first message of an exploration opened from a blocked mission: a short
 * question, about 300 characters. The dossier itself is stored on the
 * exploration (`Exploration.diagnosis`) and given to the Explorer as data.
 */
export function blockerDossierQuestion(mission: Pick<Mission, "number" | "title">, decision: Pick<Decision, "kind">): string {
  const title = mission.title.trim();
  const shown = title.length > DIAGNOSIS_TITLE_CHARS ? `${title.slice(0, DIAGNOSIS_TITLE_CHARS - 1)}…` : title;
  return `Mission #${mission.number} (${shown}) is blocked (${decision.kind}). Using its blocker dossier and the code at its pull request's head, why is it blocked, what is the most likely root cause, and what is the smallest step that would unblock it?`;
}

/** The diagnosis stored on the exploration: the dossier serialized within its budgets and the Explorer's share of the window. */
export function explorationDiagnosis(
  mission: Pick<Mission, "id" | "number">,
  decision: Pick<Decision, "id">,
  dossier: BlockerDossier,
  pullRequest?: ExplorationDiagnosis["pullRequest"],
): ExplorationDiagnosis {
  const rendered = renderBlockerDossier(dossier, { maxChars: EXPLORER_DOSSIER_CHARS });
  return { missionId: mission.id, missionNumber: mission.number, decisionId: decision.id, ...(pullRequest ? { pullRequest } : {}), dossier: rendered.text, sections: rendered.sections };
}

/** The request a backlog item becomes when it is launched as a mission. */
export function backlogItemRequest(item: Pick<BacklogItem, "title" | "summary" | "priority" | "audit">): string {
  const priority = backlogPriority(item);
  return [`${item.title.trim()}`, item.summary.trim(), ...(priority ? [`Backlog priority: ${priority}`] : []), ...(item.audit ? [auditLines(item.audit).join("\n")] : [])].join("\n\n");
}

/** What an audit finding adds to its item's request or question: who found it, how urgent, the rule, the fix and the checks. */
function auditLines(audit: NonNullable<BacklogItem["audit"]>): string[] {
  const auditor = audit.role === "ciso" ? "the CISO's security audit" : "the DPO's legal compliance audit";
  const lines = [
    `Found by ${auditor}: severity ${audit.severity}, confidence ${audit.confidence}${audit.reference ? ` (${audit.reference})` : ""}.`,
    `Recommended fix: ${audit.recommendation.trim()}`,
  ];
  if (audit.acceptanceCriteria.length) lines.push("Acceptance criteria:", ...audit.acceptanceCriteria.map((criterion) => `- ${criterion}`));
  return lines;
}

/** The idea a Business Coach action is kept as: its title, and its rationale as the summary. */
export function coachActionIdea(action: Pick<CoachAction, "title" | "rationale" | "unblocksSelling">): { title: string; summary: string } {
  const summary = [action.rationale.trim(), action.unblocksSelling?.trim() ? `Unblocks selling: ${action.unblocksSelling.trim()}` : ""].filter(Boolean).join("\n\n");
  return { title: action.title.trim().slice(0, 120), summary: summary.slice(0, 1200) };
}

/**
 * The mission form's starting point for an idea: the Explorer's draft when
 * the exploration has one, else the idea's title; the request opens with
 * the clean summary, followed by the original conversation as context.
 * Everything stays editable before launch.
 */
export function ideaMissionDraft(idea: Pick<Idea, "title" | "summary">, exploration?: Pick<Exploration, "number" | "messages" | "draft">): MissionDraftInput {
  const draft = exploration?.draft;
  const sections = [idea.summary.trim()];
  if (draft?.request.trim()) sections.push(draft.request.trim());
  const conversation = (exploration?.messages ?? []).map((message) => `${message.author === "human" ? "Question" : "Explorer"}: ${message.content.trim()}`);
  if (conversation.length) sections.push(`From Exploration #${exploration!.number}:\n\n${conversation.join("\n\n")}`);
  const request = sections.join("\n\n");
  return {
    title: draft?.title.trim() || idea.title,
    request,
    acceptanceCriteria: draft?.acceptanceCriteria ?? [],
    impactedAreas: draft?.impactedAreas ?? [],
    outOfScope: draft?.outOfScope ?? [],
  };
}

/**
 * The mission request an exploration's draft becomes: the request, then what
 * was agreed, both kept whole.
 */
export function explorationRequest(exploration: Pick<Exploration, "number">, draft: MissionDraftInput): string {
  const agreed: string[] = [];
  if (draft.acceptanceCriteria.length) agreed.push(`Acceptance criteria agreed in Exploration #${exploration.number}:\n${draft.acceptanceCriteria.map((item) => `- ${item}`).join("\n")}`);
  if (draft.impactedAreas.length) agreed.push(`Expected areas:\n${draft.impactedAreas.map((area) => `- ${area}`).join("\n")}`);
  if (draft.outOfScope.length) agreed.push(`Out of scope:\n${draft.outOfScope.map((item) => `- ${item}`).join("\n")}`);
  const tail = agreed.map((section) => `\n\n${section}`).join("");
  return `${draft.request}${tail}`;
}
