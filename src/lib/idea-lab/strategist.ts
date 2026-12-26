import type { JsonSchema, ModelGateway, ModelRegistry } from "@/lib/council/providers";
import type { IdeaLabTheme } from "./analyst";

/**
 * The Strategist agent: once a week (`/api/cron/idea-lab-strategist`), one
 * call to the most capable configured model that reads the week's analysed
 * inspirations, the themes of the last 90 days, the owner's preferences, the
 * latest decisions on concepts and the owner's profile, and answers with
 * trends, raw ideas, a critique of them and the 3 to 5 concepts worth
 * keeping, each citing the inspirations it comes from. Its answer is checked
 * against the schema below before anything is stored.
 */

export const CONCEPT_TYPES = ["saas", "service", "tool", "content"] as const;
export type ConceptType = (typeof CONCEPT_TYPES)[number];

export const CONCEPT_STATUSES = ["new", "go", "later", "rejected"] as const;
export type ConceptStatus = (typeof CONCEPT_STATUSES)[number];

export const SYNTHESIS_STATUSES = ["completed", "empty", "failed"] as const;
export type SynthesisStatus = (typeof SYNTHESIS_STATUSES)[number];

export const PREFERENCE_KINDS = ["likes", "dislikes", "constraint"] as const;
export type PreferenceKind = (typeof PREFERENCE_KINDS)[number];

/** The six scores of a concept, each from 1 to 5. */
export const CONCEPT_SCORE_KEYS = ["personal_interest", "solo_feasibility", "time_to_first_euro", "market_size", "differentiation", "skills_synergy"] as const;
export type ConceptScores = Record<(typeof CONCEPT_SCORE_KEYS)[number], number>;

export interface StrategistTrend {
  title: string;
  description: string;
  inspiration_ids: string[];
}

export interface StrategistRawIdea {
  title: string;
  pitch: string;
}

export interface StrategistCritique {
  idea: string;
  competition: string;
  feasibility: string;
  interest: string;
  kept: boolean;
}

/** A concept card, as the model writes it and `idea_lab_concepts` stores it. */
export interface StrategistConcept {
  title: string;
  one_liner: string;
  problem: string;
  target: string;
  value_prop: string;
  type: ConceptType;
  mvp_scope: string;
  monetization: string;
  competitors: string[];
  scores: ConceptScores;
  source_inspiration_ids: string[];
}

/** What the model writes: no concept at all when the week holds nothing usable. */
export interface StrategistOutput {
  trends: StrategistTrend[];
  raw_ideas: StrategistRawIdea[];
  critique: StrategistCritique[];
  concepts: StrategistConcept[];
}

const text = (description: string): JsonSchema => ({ type: "string", description });
const textList = (description: string): JsonSchema => ({ type: "array", items: { type: "string" }, description });
const object = (properties: Record<string, JsonSchema>): JsonSchema => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });

export const STRATEGIST_OUTPUT_SCHEMA: JsonSchema = object({
  trends: {
    type: "array",
    description: "2 to 4 trends across the week's inspirations.",
    items: object({ title: text("The trend, in a few words."), description: text("What the inspirations show of it."), inspiration_ids: textList("Ids of the inspirations behind it.") }),
  },
  raw_ideas: {
    type: "array",
    description: "8 to 10 raw business ideas drawn from the trends.",
    items: object({ title: text("The idea, in a few words."), pitch: text("The idea in one or two sentences.") }),
  },
  critique: {
    type: "array",
    description: "One critique per raw idea.",
    items: object({
      idea: text("The raw idea's title."),
      competition: text("Obvious competitors or alternatives."),
      feasibility: text("Whether the owner can build and launch it alone, and how fast."),
      interest: text("How well it fits the owner's interests, skills and preferences."),
      kept: { type: "boolean", description: "true when the idea becomes one of the concepts." },
    }),
  },
  concepts: {
    type: "array",
    description: "The best 3 to 5 ideas as full cards, or none when the week holds nothing usable.",
    items: object({
      title: text("The concept's name."),
      one_liner: text("The concept in one sentence."),
      problem: text("The problem it solves."),
      target: text("Who pays for it."),
      value_prop: text("Why they would choose it."),
      type: { type: "string", enum: [...CONCEPT_TYPES], description: "What kind of business it is." },
      mvp_scope: text("The smallest version worth selling."),
      monetization: text("How it earns money."),
      competitors: textList("Existing competitors or alternatives."),
      scores: object(Object.fromEntries(CONCEPT_SCORE_KEYS.map((key) => [key, { type: "integer", description: "From 1 (low) to 5 (high)." }]))),
      source_inspiration_ids: textList("Ids of the week's inspirations it comes from: at least one."),
    }),
  },
});

function record(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what} is not an object`);
  return value as Record<string, unknown>;
}

function exactKeys(source: Record<string, unknown>, keys: readonly string[], what: string): void {
  const extra = Object.keys(source).filter((key) => !keys.includes(key));
  if (extra.length) throw new Error(`${what} has unexpected fields: ${extra.join(", ")}`);
}

function textField(source: Record<string, unknown>, key: string, what: string): string {
  const value = source[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what}.${key} must be a non-empty string`);
  return value.trim();
}

function stringsField(source: Record<string, unknown>, key: string, what: string): string[] {
  const value = source[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new Error(`${what}.${key} must be an array of strings`);
  return [...new Set((value as string[]).map((item) => item.trim()).filter(Boolean))];
}

function list(source: Record<string, unknown>, key: string, what: string): unknown[] {
  const value = source[key];
  if (!Array.isArray(value)) throw new Error(`${what}.${key} must be an array`);
  return value;
}

function count(items: readonly unknown[], min: number, max: number, what: string): void {
  if (items.length < min || items.length > max) throw new Error(`${what} must hold ${min} to ${max} items, not ${items.length}`);
}

function inspirationIds(source: Record<string, unknown>, key: string, what: string, known: ReadonlySet<string>): string[] {
  const ids = stringsField(source, key, what);
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) throw new Error(`${what}.${key} cites inspirations outside the period: ${unknown.join(", ")}`);
  return ids;
}

function parseTrend(value: unknown, what: string, known: ReadonlySet<string>): StrategistTrend {
  const source = record(value, what);
  exactKeys(source, ["title", "description", "inspiration_ids"], what);
  return { title: textField(source, "title", what), description: textField(source, "description", what), inspiration_ids: inspirationIds(source, "inspiration_ids", what, known) };
}

function parseRawIdea(value: unknown, what: string): StrategistRawIdea {
  const source = record(value, what);
  exactKeys(source, ["title", "pitch"], what);
  return { title: textField(source, "title", what), pitch: textField(source, "pitch", what) };
}

function parseCritique(value: unknown, what: string): StrategistCritique {
  const source = record(value, what);
  exactKeys(source, ["idea", "competition", "feasibility", "interest", "kept"], what);
  if (typeof source.kept !== "boolean") throw new Error(`${what}.kept must be a boolean`);
  return {
    idea: textField(source, "idea", what),
    competition: textField(source, "competition", what),
    feasibility: textField(source, "feasibility", what),
    interest: textField(source, "interest", what),
    kept: source.kept,
  };
}

function parseScores(value: unknown, what: string): ConceptScores {
  const source = record(value, what);
  exactKeys(source, CONCEPT_SCORE_KEYS, what);
  const scores = {} as ConceptScores;
  for (const key of CONCEPT_SCORE_KEYS) {
    const score = source[key];
    if (typeof score !== "number" || !Number.isInteger(score) || score < 1 || score > 5) throw new Error(`${what}.${key} must be an integer from 1 to 5`);
    scores[key] = score;
  }
  return scores;
}

const CONCEPT_FIELDS = ["title", "one_liner", "problem", "target", "value_prop", "type", "mvp_scope", "monetization", "competitors", "scores", "source_inspiration_ids"] as const;

function parseConcept(value: unknown, what: string, known: ReadonlySet<string>): StrategistConcept {
  const source = record(value, what);
  exactKeys(source, CONCEPT_FIELDS, what);
  const type = textField(source, "type", what);
  if (!(CONCEPT_TYPES as readonly string[]).includes(type)) throw new Error(`${what}.type must be one of ${CONCEPT_TYPES.join(", ")}`);
  const sources = inspirationIds(source, "source_inspiration_ids", what, known);
  if (!sources.length) throw new Error(`${what}.source_inspiration_ids must cite at least one inspiration`);
  return {
    title: textField(source, "title", what),
    one_liner: textField(source, "one_liner", what),
    problem: textField(source, "problem", what),
    target: textField(source, "target", what),
    value_prop: textField(source, "value_prop", what),
    type: type as ConceptType,
    mvp_scope: textField(source, "mvp_scope", what),
    monetization: textField(source, "monetization", what),
    competitors: stringsField(source, "competitors", what),
    scores: parseScores(source.scores, `${what}.scores`),
    source_inspiration_ids: sources,
  };
}

/**
 * Checks the model's answer against `STRATEGIST_OUTPUT_SCHEMA` and the
 * prompt's rules; throws on any mismatch. Every inspiration cited must be one
 * of `periodInspirationIds`. A week with concepts has 2 to 4 trends, 8 to 10
 * raw ideas, a critique, 3 to 5 concepts and at least one that is not a SaaS;
 * a week with none (nothing usable) may have fewer trends and ideas.
 */
export function parseStrategistOutput(value: unknown, periodInspirationIds: readonly string[]): StrategistOutput {
  const what = "synthesis";
  const known = new Set(periodInspirationIds);
  const source = record(value, what);
  exactKeys(source, ["trends", "raw_ideas", "critique", "concepts"], what);
  const output: StrategistOutput = {
    trends: list(source, "trends", what).map((item, index) => parseTrend(item, `${what}.trends[${index}]`, known)),
    raw_ideas: list(source, "raw_ideas", what).map((item, index) => parseRawIdea(item, `${what}.raw_ideas[${index}]`)),
    critique: list(source, "critique", what).map((item, index) => parseCritique(item, `${what}.critique[${index}]`)),
    concepts: list(source, "concepts", what).map((item, index) => parseConcept(item, `${what}.concepts[${index}]`, known)),
  };
  count(output.trends, output.concepts.length ? 2 : 0, 4, `${what}.trends`);
  count(output.raw_ideas, output.concepts.length ? 8 : 0, 10, `${what}.raw_ideas`);
  if (!output.concepts.length) return output;
  count(output.concepts, 3, 5, `${what}.concepts`);
  if (!output.critique.length) throw new Error(`${what}.critique must not be empty`);
  if (output.concepts.every((concept) => concept.type === "saas")) throw new Error(`${what}.concepts must hold at least one concept that is not a SaaS`);
  return output;
}

/** Who the concepts are for. */
export const OWNER_PROFILE = [
  "Applications CIO in luxury retail and founder of OZELIT.",
  "Has limited time: prefers projects one person can launch alone.",
  "Skills: IT, luxury retail, Salesforce, AI.",
].join("\n");

/** One inspiration of the period with its analysis. */
export interface SynthesisInspiration {
  id: string;
  sourceUrl: string;
  receivedAt: string;
  userNote: string | null;
  summary: string;
  coreIdea: string;
  aiTech: string[];
  themes: IdeaLabTheme[];
  hookReason: string;
  uncertain: boolean;
}

export interface ThemeCount {
  theme: string;
  count: number;
}

export interface IdeaLabPreference {
  id: string;
  kind: PreferenceKind;
  statement: string;
  derivedFromConceptId: string | null;
  updatedAt: string;
}

/** A concept the owner decided on, with the reason given. */
export interface ConceptDecision {
  conceptId: string;
  title: string;
  oneLiner: string;
  type: ConceptType;
  status: Exclude<ConceptStatus, "new">;
  reason: string;
  decidedAt: string;
}

/** Everything the Strategist reads. */
export interface StrategistInput {
  periodStart: string;
  periodEnd: string;
  inspirations: SynthesisInspiration[];
  themes: ThemeCount[];
  preferences: IdeaLabPreference[];
  decisions: ConceptDecision[];
  ownerProfile: string;
}

export interface StrategistResult {
  /** Checked by `parseStrategistOutput` again before anything is stored. */
  output: unknown;
  model: string;
}

export type Strategist = (input: StrategistInput) => Promise<StrategistResult>;

export const STRATEGIST_SYSTEM_PROMPT = [
  "You are the Strategist of Idea Lab: once a week you turn the short videos about AI the owner saved into business concepts the owner could launch.",
  "Work in four steps and write each one in your answer:",
  "1. trends: 2 to 4 trends across this week's inspirations, each citing the ids of the inspirations behind it.",
  "2. raw_ideas: 8 to 10 raw business ideas drawn from these trends.",
  "3. critique: one critique per raw idea: obvious competition, whether the owner can build and launch it alone, and how well it fits the owner's interests and preferences; set kept to true for the ideas you keep.",
  "4. concepts: keep the best 3 to 5 ideas as full cards, each citing in source_inspiration_ids at least one of this week's inspirations by its id.",
  `Score each concept from 1 (low) to 5 (high) on ${CONCEPT_SCORE_KEYS.join(", ")}.`,
  `Each concept has a type among ${CONCEPT_TYPES.join(", ")}: at least one concept a week is not a saas (a service, a tool or content).`,
  "Follow the owner's preferences: favour what they like, avoid what they dislike, respect every constraint.",
  "Never propose again a concept the owner rejected, or one close to it, unless something new in this week's inspirations changes the reason it was rejected; then say what is new in its one_liner or value_prop.",
  "When the week holds nothing usable, say so plainly: return no concept at all rather than weak ones.",
  "Cite only inspiration ids listed in the input. Invent no inspiration, number or fact the inputs do not support.",
  "Write in English, unless the owner's notes are in another language: then write in that one.",
].join("\n");

function line(value: string | null | undefined): string {
  return value?.trim() ? value.trim().replace(/\s+/g, " ") : "(none)";
}

/** The user message: the owner, the week's inspirations, the themes, the preferences and the latest decisions. */
export function strategistUserMessage(input: StrategistInput): string {
  const inspirations = input.inspirations.map((inspiration) =>
    [
      `- id: ${inspiration.id}`,
      `  link: ${inspiration.sourceUrl}`,
      `  received: ${inspiration.receivedAt}`,
      `  owner's note: ${line(inspiration.userNote)}`,
      `  summary: ${line(inspiration.summary)}`,
      `  core idea: ${line(inspiration.coreIdea)}`,
      `  AI tech: ${inspiration.aiTech.length ? inspiration.aiTech.join(", ") : "(none)"}`,
      `  themes: ${inspiration.themes.length ? inspiration.themes.join(", ") : "(none)"}`,
      `  hook: ${line(inspiration.hookReason)}`,
      ...(inspiration.uncertain ? ["  (analysis uncertain: thin inputs)"] : []),
    ].join("\n"),
  );
  const themes = input.themes.map((theme) => `- ${theme.theme}: ${theme.count}`);
  const preferences = input.preferences.map((preference) => `- [${preference.kind}] ${line(preference.statement)}`);
  const decisions = input.decisions.map((decision) => `- ${decision.decidedAt.slice(0, 10)} ${decision.status.toUpperCase()} "${line(decision.title)}" (${decision.type}: ${line(decision.oneLiner)}). Reason: ${line(decision.reason)}`);
  const section = (title: string, lines: string[]) => `${title}\n${lines.length ? lines.join("\n") : "(none)"}`;
  return [
    section("Owner profile:", input.ownerProfile.split("\n")),
    `Period: ${input.periodStart} to ${input.periodEnd}`,
    section(`This week's inspirations (${input.inspirations.length}):`, inspirations),
    section("Themes of the last 90 days (inspirations per theme):", themes),
    section(`Owner's preferences (${input.preferences.length}):`, preferences),
    section(`Owner's latest decisions on concepts, newest first (${input.decisions.length}):`, decisions),
  ].join("\n\n");
}

/** Most capable models first, tried when IDEA_LAB_STRATEGIST_MODEL names none. */
export const CAPABLE_STRATEGIST_MODELS = ["claude.opus-5-5", "openai.gpt-6-astra", "claude.sonnet-5-5", "openai.gpt-6-sol", "claude.sonnet-5"] as const;

/** The configured model the Strategist runs on: IDEA_LAB_STRATEGIST_MODEL, else the most capable model the deployment has, else its first model. */
export function strategistModelId(registry: ModelRegistry, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const chosen = env.IDEA_LAB_STRATEGIST_MODEL?.trim();
  if (chosen) return registry.get(chosen) ? chosen : undefined;
  return CAPABLE_STRATEGIST_MODELS.find((id) => registry.get(id)) ?? registry.list()[0]?.id;
}

/** The Strategist on `modelId`, through the gateway's structured output and the schema check above. */
export function createGatewayStrategist(gateway: Pick<ModelGateway, "invoke" | "registry">, modelId: string): Strategist {
  return async (input) => {
    const periodIds = input.inspirations.map((inspiration) => inspiration.id);
    const validate = (value: unknown) => parseStrategistOutput(value, periodIds);
    const response = await gateway.invoke(modelId, {
      system: STRATEGIST_SYSTEM_PROMPT,
      user: strategistUserMessage(input),
      response: { name: "idea_lab_synthesis", schema: STRATEGIST_OUTPUT_SCHEMA, strict: true, validate },
      ...(gateway.registry.get(modelId)?.capabilities.reasoningEffort ? { reasoningEffort: "medium" as const } : {}),
      maxOutputTokens: 16_000,
      timeoutMs: 240_000,
    });
    return { output: validate(response.output), model: response.model || response.requestedModel };
  };
}
