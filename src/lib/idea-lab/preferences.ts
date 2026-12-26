import type { CouncilLogger } from "@/lib/council/logger";
import type { JsonSchema, ModelGateway, ModelRegistry } from "@/lib/council/providers";
import { FAST_ANALYST_MODELS } from "./analyst";
import { PREFERENCE_KINDS, type IdeaLabPreference, type PreferenceKind } from "./strategist";
import type { DecidedStatus, StoredConcept, SynthesisStore } from "./synthesis-store";
import { errorMessage } from "@/lib/error-message";

/**
 * Idea Lab's preference memory: after each decision on a concept, one short
 * model call reads the concept, the decision, its reason and the owner's
 * preferences, and derives at most one `idea_lab_preferences` row, new or
 * rewriting an existing one, linked to the concept by
 * `derived_from_concept_id`. Go teaches a like, Rejected a dislike, and a
 * reason that states a constraint (time, budget, what the owner will not
 * do) teaches a constraint; Later teaches only a constraint, or nothing.
 * The Strategist reads every preference on its next run. The owner edits and
 * deletes them on /idea-lab/settings.
 */

export const PREFERENCE_KIND_LABEL: Record<PreferenceKind, string> = { likes: "Likes", dislikes: "Dislikes", constraint: "Constraint" };

/** The longest statement kept, from the model or the owner. */
export const MAX_STATEMENT_LENGTH = 300;

/** What the model may answer for each decision: `none` derives nothing. */
export const DERIVABLE_KINDS: Record<DecidedStatus, ReadonlyArray<PreferenceKind | "none">> = {
  go: ["likes", "constraint"],
  rejected: ["dislikes", "constraint"],
  later: ["constraint", "none"],
};

/** What the model writes. */
export interface DerivedPreference {
  kind: PreferenceKind | "none";
  statement: string;
  /** The id of the preference this one rewrites, or "" for a new one. */
  updates_preference_id: string;
}

export function derivedPreferenceSchema(status: DecidedStatus): JsonSchema {
  return {
    type: "object",
    additionalProperties: false,
    required: ["kind", "statement", "updates_preference_id"],
    properties: {
      kind: { type: "string", enum: [...DERIVABLE_KINDS[status]], description: "The kind of preference this decision teaches." },
      statement: { type: "string", description: "The preference in one short sentence, general enough to guide future concepts; empty when kind is none." },
      updates_preference_id: { type: "string", description: "The id of the listed preference this one refines or replaces, or an empty string for a new one." },
    },
  };
}

/**
 * Checks the model's answer: a kind this decision may teach, a statement
 * (one line, at most `MAX_STATEMENT_LENGTH` characters) unless the kind is
 * none, and an update only of a listed preference. Throws on any mismatch.
 */
export function parseDerivedPreference(value: unknown, status: DecidedStatus, preferences: readonly IdeaLabPreference[]): DerivedPreference {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("preference is not an object");
  const source = value as Record<string, unknown>;
  const extra = Object.keys(source).filter((key) => !["kind", "statement", "updates_preference_id"].includes(key));
  if (extra.length) throw new Error(`preference has unexpected fields: ${extra.join(", ")}`);
  const { kind, statement, updates_preference_id: updates } = source;
  if (typeof kind !== "string" || !(DERIVABLE_KINDS[status] as readonly string[]).includes(kind)) throw new Error(`preference.kind must be one of ${DERIVABLE_KINDS[status].join(", ")} after ${status}`);
  if (typeof statement !== "string") throw new Error("preference.statement must be a string");
  if (typeof updates !== "string") throw new Error("preference.updates_preference_id must be a string");
  const line = statement.replace(/\s+/g, " ").trim();
  if (kind === "none") return { kind, statement: "", updates_preference_id: "" };
  if (!line) throw new Error("preference.statement must not be empty");
  if (line.length > MAX_STATEMENT_LENGTH) throw new Error(`preference.statement must hold at most ${MAX_STATEMENT_LENGTH} characters`);
  const id = updates.trim();
  if (id && !preferences.some((preference) => preference.id === id)) throw new Error(`preference.updates_preference_id names no preference: ${id}`);
  return { kind: kind as PreferenceKind, statement: line, updates_preference_id: id };
}

export const PREFERENCE_SYSTEM_PROMPT = [
  "You are the memory of Idea Lab: the owner just decided on a business concept and gave a one-line reason. Derive at most one preference that will guide future concepts.",
  "A Go decision teaches what the owner likes (kind likes); a Rejected decision teaches what the owner dislikes (kind dislikes).",
  "When the reason states a constraint (time, budget, location, a skill or a kind of work the owner will not take on), answer kind constraint instead.",
  "A Later decision teaches only a constraint the reason states; otherwise answer kind none.",
  "Write the statement in one short sentence, in the language of the reason, general enough to apply to other concepts, from what the reason says: invent nothing it does not support.",
  "When one of the listed preferences already says nearly the same thing, or this decision refines or contradicts it, put its id in updates_preference_id and write the updated statement; otherwise leave updates_preference_id empty.",
].join("\n");

export interface PreferenceDerivationInput {
  concept: StoredConcept;
  status: DecidedStatus;
  reason: string;
  preferences: IdeaLabPreference[];
}

export interface PreferenceDeriverResult {
  /** Checked by `parseDerivedPreference` again before anything is stored. */
  output: unknown;
  model: string;
}

export type PreferenceDeriver = (input: PreferenceDerivationInput) => Promise<PreferenceDeriverResult>;

const DECISION_LABEL: Record<DecidedStatus, string> = { go: "Go", later: "Later", rejected: "Rejected" };

export function preferenceUserMessage(input: PreferenceDerivationInput): string {
  const { concept } = input;
  const preferences = input.preferences.map((preference) => `- id: ${preference.id} [${preference.kind}] ${preference.statement}`);
  return [
    `Decision: ${DECISION_LABEL[input.status]}`,
    `Reason: ${input.reason}`,
    [
      "Concept:",
      `- title: ${concept.title}`,
      `- one-liner: ${concept.one_liner}`,
      `- type: ${concept.type}`,
      `- problem: ${concept.problem}`,
      `- target: ${concept.target}`,
      `- value proposition: ${concept.value_prop}`,
      `- monetization: ${concept.monetization}`,
      `- competitors: ${concept.competitors.length ? concept.competitors.join(", ") : "(none)"}`,
    ].join("\n"),
    `Owner's preferences (${input.preferences.length}):\n${preferences.length ? preferences.join("\n") : "(none)"}`,
  ].join("\n\n");
}

/** The configured model the derivation runs on: IDEA_LAB_PREFERENCE_MODEL, else the first fast model the deployment has, else its first model. */
export function preferenceModelId(registry: ModelRegistry, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const chosen = env.IDEA_LAB_PREFERENCE_MODEL?.trim();
  if (chosen) return registry.get(chosen) ? chosen : undefined;
  return FAST_ANALYST_MODELS.find((id) => registry.get(id)) ?? registry.list()[0]?.id;
}

/** The derivation on `modelId`, through the gateway's structured output: a short answer, a short timeout, so the decision is not kept waiting. */
export function createGatewayPreferenceDeriver(gateway: Pick<ModelGateway, "invoke">, modelId: string): PreferenceDeriver {
  return async (input) => {
    const validate = (value: unknown) => parseDerivedPreference(value, input.status, input.preferences);
    const response = await gateway.invoke(modelId, {
      system: PREFERENCE_SYSTEM_PROMPT,
      user: preferenceUserMessage(input),
      response: { name: "idea_lab_preference", schema: derivedPreferenceSchema(input.status), strict: true, validate },
      maxOutputTokens: 400,
      timeoutMs: 20_000,
    });
    return { output: validate(response.output), model: response.model || response.requestedModel };
  };
}

export interface PreferenceDeps {
  store: Pick<SynthesisStore, "listPreferences" | "saveDerivedPreference">;
  deriver: PreferenceDeriver;
  logger?: CouncilLogger;
  now?: () => Date;
}

function message(error: unknown): string {
  return errorMessage(error);
}

/**
 * Derives the preference a decided concept teaches and stores it: at most
 * one row, new or updated, linked to the concept. undefined when the model
 * answers none, or when it or the store fails: the decision is saved
 * already, and a failure here is logged, never raised.
 */
export async function learnFromDecision(deps: PreferenceDeps, concept: StoredConcept): Promise<IdeaLabPreference | undefined> {
  if (concept.status === "new" || !concept.decisionReason) return undefined;
  const status = concept.status;
  try {
    const preferences = await deps.store.listPreferences();
    const result = await deps.deriver({ concept, status, reason: concept.decisionReason, preferences });
    const derived = parseDerivedPreference(result.output, status, preferences);
    if (derived.kind === "none") return undefined;
    const saved = await deps.store.saveDerivedPreference({
      ...(derived.updates_preference_id ? { id: derived.updates_preference_id } : {}),
      kind: derived.kind,
      statement: derived.statement,
      derivedFromConceptId: concept.id,
      updatedAt: (deps.now?.() ?? new Date()).toISOString(),
    });
    deps.logger?.log("info", "idea_lab.preference_derived", { conceptId: concept.id, kind: derived.kind, updated: Boolean(derived.updates_preference_id), model: result.model });
    return saved;
  } catch (error) {
    deps.logger?.log("warn", "idea_lab.preference_failed", { conceptId: concept.id, message: message(error) });
    return undefined;
  }
}

export type PreferenceEditResult = { ok: true; preference: IdeaLabPreference } | { ok: false; error: string };

function isPreferenceKind(value: string): value is PreferenceKind {
  return (PREFERENCE_KINDS as readonly string[]).includes(value);
}

/** The owner's edit on /idea-lab/settings: a known kind and a one-line statement; refuses, saving nothing, anything else. */
export async function editPreference(store: Pick<SynthesisStore, "updatePreference">, id: string, kind: string, statement: string, now: Date = new Date()): Promise<PreferenceEditResult> {
  if (!isPreferenceKind(kind)) return { ok: false, error: "Choose Likes, Dislikes or Constraint." };
  const line = statement.replace(/\s+/g, " ").trim();
  if (!line) return { ok: false, error: "Write the preference before saving it." };
  if (line.length > MAX_STATEMENT_LENGTH) return { ok: false, error: `Keep the preference to one line (at most ${MAX_STATEMENT_LENGTH} characters).` };
  const preference = await store.updatePreference(id, { kind, statement: line, updatedAt: now.toISOString() });
  if (!preference) return { ok: false, error: "This preference no longer exists." };
  return { ok: true, preference };
}
