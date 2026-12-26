import type { JsonSchema, ModelGateway, ModelRegistry } from "@/lib/council/providers";

/**
 * The Analyst agent: one fast-model call per inspiration, through Kairen's
 * model gateway with a strict JSON schema, that reads what is known of a
 * video (caption, author, the owner's note, the transcript) and describes it
 * without inventing anything. Its answer, plus the transcript, the model and
 * the time, is the row stored in `idea_lab_analyses`.
 */

/**
 * The themes an analysis may carry until the owner edits the list on
 * /idea-lab/settings (`themes.ts`): the model is held to the current list by
 * the schema's enum, and the library filters on the themes analyses carry.
 */
export const IDEA_LAB_THEMES = [
  "automation",
  "ai-agents",
  "content-creation",
  "marketing",
  "sales",
  "customer-support",
  "productivity",
  "coding",
  "design",
  "video",
  "voice",
  "education",
  "e-commerce",
  "finance",
  "health",
  "legal",
  "real-estate",
  "saas",
  "no-code",
  "other",
] as const;
/** A theme from the list in force when the analysis ran: the owner may have removed it since. */
export type IdeaLabTheme = string;

/** What the model writes. */
export interface AnalystOutput {
  summary: string;
  core_idea: string;
  ai_tech: string[];
  themes: IdeaLabTheme[];
  hook_reason: string;
  uncertain: boolean;
}

/** One `idea_lab_analyses` row: the model's output, the transcript and on-screen text it read, the model and when. */
export interface IdeaLabAnalysis extends AnalystOutput {
  inspiration_id: string;
  transcript: string;
  /** What a multimodal model read on the video's key frames (`key-frames.ts`); empty when none were read. */
  on_screen_text: string;
  model: string;
  created_at: string;
}

/** The Analyst's output schema, its themes held to `themes`. */
export function analystOutputSchema(themes: readonly string[]): JsonSchema {
  return {
    type: "object",
    additionalProperties: false,
    required: ["summary", "core_idea", "ai_tech", "themes", "hook_reason", "uncertain"],
    properties: {
      summary: { type: "string", description: "Three sentences summarising the video." },
      core_idea: { type: "string", description: "The video's core idea, in one sentence." },
      ai_tech: { type: "array", items: { type: "string" }, description: "AI tools, models or techniques the inputs name." },
      themes: { type: "array", items: { type: "string", enum: [...themes] }, description: "Themes from the allowed list." },
      hook_reason: { type: "string", description: "Why the video is likely to hook its audience, from the inputs." },
      uncertain: { type: "boolean", description: "true when the transcript is empty or poor, or the inputs are too thin to be sure." },
    },
  };
}

export const ANALYST_OUTPUT_SCHEMA: JsonSchema = analystOutputSchema(IDEA_LAB_THEMES);

/** The fields an `idea_lab_analyses` row has, in the order of its columns. */
export const IDEA_LAB_ANALYSIS_FIELDS = ["inspiration_id", "transcript", "summary", "core_idea", "ai_tech", "themes", "hook_reason", "uncertain", "model", "created_at", "on_screen_text"] as const;

function record(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what} is not an object`);
  return value as Record<string, unknown>;
}

function text(source: Record<string, unknown>, key: string, what: string): string {
  const value = source[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what}.${key} must be a non-empty string`);
  return value.trim();
}

function strings(source: Record<string, unknown>, key: string, what: string): string[] {
  const value = source[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new Error(`${what}.${key} must be an array of strings`);
  return [...new Set((value as string[]).map((item) => item.trim()).filter(Boolean))];
}

function themes(source: Record<string, unknown>, what: string, allowed: readonly string[]): IdeaLabTheme[] {
  const value = strings(source, "themes", what);
  const unknown = value.filter((theme) => !allowed.includes(theme));
  if (unknown.length) throw new Error(`${what}.themes has themes outside the list: ${unknown.join(", ")}`);
  return value;
}

function flag(source: Record<string, unknown>, key: string, what: string): boolean {
  if (typeof source[key] !== "boolean") throw new Error(`${what}.${key} must be a boolean`);
  return source[key] as boolean;
}

/** Checks the model's answer against the schema of `allowedThemes`; throws on any mismatch. */
export function parseAnalystOutput(value: unknown, allowedThemes: readonly string[] = IDEA_LAB_THEMES): AnalystOutput {
  const what = "analysis";
  const source = record(value, what);
  const extra = Object.keys(source).filter((key) => !(ANALYST_OUTPUT_SCHEMA.required as string[]).includes(key));
  if (extra.length) throw new Error(`${what} has unexpected fields: ${extra.join(", ")}`);
  return {
    summary: text(source, "summary", what),
    core_idea: text(source, "core_idea", what),
    ai_tech: strings(source, "ai_tech", what),
    themes: themes(source, what, allowedThemes),
    hook_reason: text(source, "hook_reason", what),
    uncertain: flag(source, "uncertain", what),
  };
}

/** Checks a stored analysis row; throws on any mismatch. Its `embedding` column (the semantic search's, `embeddings.ts`) is not part of the analysis and is set aside. */
export function parseIdeaLabAnalysis(value: unknown): IdeaLabAnalysis {
  const what = "idea_lab_analyses row";
  const source = { ...record(value, what) };
  delete source.embedding;
  const keys = Object.keys(source).sort();
  if (keys.join() !== [...IDEA_LAB_ANALYSIS_FIELDS].sort().join()) throw new Error(`${what} has fields ${keys.join(", ")}`);
  const { inspiration_id, transcript, on_screen_text, model, created_at, ...output } = source;
  if (typeof transcript !== "string") throw new Error(`${what}.transcript must be a string`);
  if (typeof on_screen_text !== "string") throw new Error(`${what}.on_screen_text must be a string`);
  if (typeof created_at !== "string" || Number.isNaN(Date.parse(created_at))) throw new Error(`${what}.created_at must be a timestamp`);
  return {
    inspiration_id: text({ inspiration_id }, "inspiration_id", what),
    transcript,
    on_screen_text,
    // A stored row keeps the themes of the list in force when it was analysed.
    ...parseAnalystOutput(output, Array.isArray(output.themes) ? output.themes.map(String) : []),
    model: text({ model }, "model", what),
    created_at,
  };
}

/**
 * The Analyst's instructions, its themes taken from `themes`. `onScreenText`
 * (the inputs carry text read on the video's key frames) adds that input and
 * lets it stand in for an empty transcript, as for a music-only video.
 */
export function analystSystemPrompt(themes: readonly string[], onScreenText = false): string {
  return [
    "You are the Analyst of Idea Lab: you describe one short video about AI that the owner saved as an inspiration for business ideas.",
    onScreenText
      ? "Use only the inputs you are given: the caption, the author, the owner's note, the transcript of the video's audio and the on-screen text read on the video's key frames (text, demos and interfaces shown)."
      : "Use only the inputs you are given: the caption, the author, the owner's note and the transcript of the video's audio.",
    "Invent nothing that is absent from these inputs: no tool, number, claim or detail they do not contain.",
    "summary: exactly three sentences. core_idea: one sentence. ai_tech: the AI tools, models or techniques the inputs name, or an empty list.",
    `themes: one or more from this list only: ${themes.join(", ")}.`,
    "hook_reason: why the video hooks its audience, as far as the inputs show it.",
    onScreenText
      ? "Set uncertain to true when the inputs are too thin to describe the video with confidence. An empty transcript alone (a music-only video) does not make the analysis uncertain when the on-screen text says what the video shows."
      : "Set uncertain to true when the transcript is empty or poor (missing, very short, garbled), or when the inputs are too thin to describe the video with confidence.",
    "Write in the language of the inputs.",
  ].join("\n");
}

export const ANALYST_SYSTEM_PROMPT = analystSystemPrompt(IDEA_LAB_THEMES);

export interface AnalystInput {
  sourceUrl: string;
  caption: string | null;
  author: string | null;
  userNote: string | null;
  transcript: string;
  /** Text read on the video's key frames; absent or empty when none was read. */
  onScreenText?: string;
}

export interface AnalystResult {
  output: AnalystOutput;
  /** The provider's model name, as stored in `idea_lab_analyses.model`. */
  model: string;
}

export type Analyst = (input: AnalystInput) => Promise<AnalystResult>;

export function analystUserMessage(input: AnalystInput): string {
  const field = (value: string | null) => (value?.trim() ? value.trim() : "(none)");
  return [
    `Link: ${input.sourceUrl}`,
    `Author: ${field(input.author)}`,
    `Caption:\n${field(input.caption)}`,
    `Owner's note:\n${field(input.userNote)}`,
    `Transcript:\n${input.transcript.trim() ? input.transcript.trim() : "(empty: the audio could not be downloaded or transcribed)"}`,
    ...(input.onScreenText?.trim() ? [`On-screen text (read on the video's key frames):\n${input.onScreenText.trim()}`] : []),
  ].join("\n\n");
}

/** Fast models, cheapest first, tried when IDEA_LAB_ANALYST_MODEL names none. */
export const FAST_ANALYST_MODELS = ["claude.haiku-4-5", "openai.gpt-6-luna"] as const;

/** The configured model the Analyst runs on: IDEA_LAB_ANALYST_MODEL, else the first fast model the deployment has, else its first model. */
export function analystModelId(registry: ModelRegistry, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const chosen = env.IDEA_LAB_ANALYST_MODEL?.trim();
  if (chosen) return registry.get(chosen) ? chosen : undefined;
  return FAST_ANALYST_MODELS.find((id) => registry.get(id)) ?? registry.list()[0]?.id;
}

/**
 * The Analyst on `modelId`, through the gateway's structured output and the
 * schema check above. `themes` reads the theme list in force (the owner's,
 * from /idea-lab/settings) before each call; without it, `IDEA_LAB_THEMES`.
 */
export function createGatewayAnalyst(gateway: Pick<ModelGateway, "invoke">, modelId: string, themes?: () => Promise<readonly string[]>): Analyst {
  return async (input) => {
    const allowed = themes ? await themes() : undefined;
    const validate = (value: unknown) => parseAnalystOutput(value, allowed ?? IDEA_LAB_THEMES);
    const onScreenText = Boolean(input.onScreenText?.trim());
    const response = await gateway.invoke(modelId, {
      system: allowed || onScreenText ? analystSystemPrompt(allowed ?? IDEA_LAB_THEMES, onScreenText) : ANALYST_SYSTEM_PROMPT,
      user: analystUserMessage(input),
      response: { name: "idea_lab_analysis", schema: allowed ? analystOutputSchema(allowed) : ANALYST_OUTPUT_SCHEMA, strict: true, validate },
      maxOutputTokens: 1_500,
      timeoutMs: 60_000,
    });
    return { output: validate(response.output), model: response.model || response.requestedModel };
  };
}
