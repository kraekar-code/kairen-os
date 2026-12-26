import { learnFromDecision, type PreferenceDeps } from "./preferences";
import type { ConceptScores, ConceptStatus, ConceptType } from "./strategist";
import type { DecidedStatus, StoredConcept, SynthesisStore } from "./synthesis-store";

/**
 * The /idea-lab/concepts review: the owner decides on each concept with Go,
 * Plus tard or Rejeté, and a one-line reason, without which nothing is saved.
 */

export const DECISIONS: ReadonlyArray<{ status: DecidedStatus; label: string }> = [
  { status: "go", label: "Go" },
  { status: "later", label: "Plus tard" },
  { status: "rejected", label: "Rejeté" },
];

export const CONCEPT_STATUS_LABEL: Record<ConceptStatus, string> = { new: "New", go: "Go", later: "Plus tard", rejected: "Rejeté" };

export const CONCEPT_TYPE_LABEL: Record<ConceptType, string> = { saas: "SaaS", service: "Service", tool: "Tool", content: "Content" };

export const SCORE_LABEL: Record<keyof ConceptScores, string> = {
  personal_interest: "Personal interest",
  solo_feasibility: "Solo feasibility",
  time_to_first_euro: "Time to first euro",
  market_size: "Market size",
  differentiation: "Differentiation",
  skills_synergy: "Skills synergy",
};

/**
 * What a concept card shows for its launch as a Kairen project: the link to
 * the project once launched (`projectHref`), "Lancer comme projet" on a Go
 * concept not launched yet when launching is on (flag `idea-lab-launch`), or
 * nothing.
 */
export function conceptLaunchView(concept: Pick<StoredConcept, "status" | "projectId">, launchEnabled: boolean): "project" | "button" | "none" {
  if (concept.projectId) return "project";
  return launchEnabled && concept.status === "go" ? "button" : "none";
}

export const MISSING_REASON = "Write a one-line reason before saving the decision.";

/** The longest reason kept: one line, not an essay. */
export const MAX_REASON_LENGTH = 500;

export type DecisionResult = { ok: true; concept: StoredConcept } | { ok: false; error: string };

function isDecidedStatus(value: string): value is DecidedStatus {
  return DECISIONS.some((decision) => decision.status === value);
}

/**
 * Saves a decision on a concept: its status, the reason on one line
 * (whitespace collapsed) and when. Refuses, saving nothing, an unknown
 * decision, an empty or overlong reason, or an unknown concept.
 */
export async function decideConcept(store: Pick<SynthesisStore, "decideConcept">, conceptId: string, status: string, reason: string, now: Date = new Date()): Promise<DecisionResult> {
  if (!isDecidedStatus(status)) return { ok: false, error: "Choose Go, Plus tard or Rejeté." };
  const line = reason.replace(/\s+/g, " ").trim();
  if (!line) return { ok: false, error: MISSING_REASON };
  if (line.length > MAX_REASON_LENGTH) return { ok: false, error: `Keep the reason to one line (at most ${MAX_REASON_LENGTH} characters).` };
  const concept = await store.decideConcept(conceptId, { status, reason: line, decidedAt: now.toISOString() });
  if (!concept) return { ok: false, error: "This concept no longer exists." };
  return { ok: true, concept };
}

/**
 * The Concepts screen's decision: saved by `decideConcept`, then, when a
 * model is configured (`preferences`), the one preference it teaches derived
 * and stored. A failed derivation leaves the decision saved.
 */
export async function recordDecision(
  store: Pick<SynthesisStore, "decideConcept">,
  preferences: PreferenceDeps | undefined,
  conceptId: string,
  status: string,
  reason: string,
  now: Date = new Date(),
): Promise<DecisionResult> {
  const result = await decideConcept(store, conceptId, status, reason, now);
  if (result.ok && preferences) await learnFromDecision({ now: () => now, ...preferences }, result.concept);
  return result;
}
