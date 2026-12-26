import type { CouncilLogger } from "@/lib/council/logger";
import type { JsonSchema, ModelGateway, ModelRegistry } from "@/lib/council/providers";
import { slugFromName, ValidationError, type ProjectInput } from "@/lib/control-plane/service";
import type { LibraryStore } from "./store";
import { CAPABLE_STRATEGIST_MODELS, CONCEPT_SCORE_KEYS } from "./strategist";
import type { StoredConcept, SynthesisStore } from "./synthesis-store";

/**
 * The Launcher agent (Mission #254): on a concept the owner said Go to, the
 * "Launch as a project" button asks the most capable configured model for a
 * project brief (objectives, a detailed MVP, the 10 first tasks), then
 * creates a Kairen project from it through the control service's usual
 * creation path, with no repository, and links the concept to it. The brief's
 * Idea Lab mention, its link to the concept and the source videos' links are
 * written here, not by the model, so none of them can be left out.
 */

/** How many first tasks the brief lists: exactly this many. */
export const LAUNCH_TASK_COUNT = 10;

export interface LauncherTask {
  title: string;
  detail: string;
}

/** What the model writes. */
export interface LauncherOutput {
  objectives: string[];
  mvp: string;
  tasks: LauncherTask[];
}

const text = (description: string): JsonSchema => ({ type: "string", description });

export const LAUNCHER_OUTPUT_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["objectives", "mvp", "tasks"],
  properties: {
    objectives: { type: "array", items: { type: "string" }, description: "3 to 5 measurable objectives of the project." },
    mvp: text("The detailed MVP: what it does, its screens or deliverables, what is left out; Markdown, without headings."),
    tasks: {
      type: "array",
      description: `Exactly ${LAUNCH_TASK_COUNT} first tasks, in the order to do them.`,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "detail"],
        properties: { title: text("The task, in a few words."), detail: text("What is done and how to tell it is done, in one or two sentences.") },
      },
    },
  },
};

function nonEmpty(value: unknown, what: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what} must be a non-empty string`);
  return value.trim();
}

/** Checks the model's answer against `LAUNCHER_OUTPUT_SCHEMA`: 1 to 5 objectives, an MVP and exactly 10 tasks; throws on any mismatch. */
export function parseLauncherOutput(value: unknown): LauncherOutput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("brief is not an object");
  const source = value as Record<string, unknown>;
  const extra = Object.keys(source).filter((key) => !["objectives", "mvp", "tasks"].includes(key));
  if (extra.length) throw new Error(`brief has unexpected fields: ${extra.join(", ")}`);
  if (!Array.isArray(source.objectives)) throw new Error("brief.objectives must be an array");
  const objectives = source.objectives.map((item, index) => nonEmpty(item, `brief.objectives[${index}]`));
  if (objectives.length < 1 || objectives.length > 5) throw new Error(`brief.objectives must hold 1 to 5 items, not ${objectives.length}`);
  if (!Array.isArray(source.tasks)) throw new Error("brief.tasks must be an array");
  const tasks = source.tasks.map((item, index) => {
    const what = `brief.tasks[${index}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`${what} is not an object`);
    const task = item as Record<string, unknown>;
    return { title: nonEmpty(task.title, `${what}.title`), detail: nonEmpty(task.detail, `${what}.detail`) };
  });
  if (tasks.length !== LAUNCH_TASK_COUNT) throw new Error(`brief.tasks must hold exactly ${LAUNCH_TASK_COUNT} tasks, not ${tasks.length}`);
  return { objectives, mvp: nonEmpty(source.mvp, "brief.mvp"), tasks };
}

/** One source inspiration of the concept, as the Launcher reads it. */
export interface LaunchSource {
  id: string;
  url: string;
  coreIdea: string | null;
}

export interface LauncherInput {
  concept: StoredConcept;
  sources: LaunchSource[];
}

export type Launcher = (input: LauncherInput) => Promise<LauncherOutput>;

export const LAUNCHER_SYSTEM_PROMPT = [
  "You are the Launcher of Idea Lab: the owner decided to launch one of the business concepts proposed from the short videos they saved, as a Kairen project.",
  "Turn the concept card into the project's brief: 3 to 5 measurable objectives, a detailed MVP (what it does, its screens or deliverables, what is left out of it), and the 10 first tasks, in the order to do them.",
  `Write exactly ${LAUNCH_TASK_COUNT} tasks. Each is small enough for one person in a day or two and says how to tell it is done.`,
  "The owner launches alone, with little time: keep the MVP to the smallest version worth selling.",
  "Invent no number, customer or fact the card does not support.",
  "Write in the language of the concept card.",
].join("\n");

/** The user message: the concept card and its source inspirations. */
export function launcherUserMessage({ concept, sources }: LauncherInput): string {
  return [
    `Concept: ${concept.title}`,
    `One-liner: ${concept.one_liner}`,
    `Type: ${concept.type}`,
    `Problem: ${concept.problem}`,
    `Target: ${concept.target}`,
    `Value proposition: ${concept.value_prop}`,
    `MVP scope: ${concept.mvp_scope}`,
    `Monetization: ${concept.monetization}`,
    `Competitors: ${concept.competitors.length ? concept.competitors.join(", ") : "(none named)"}`,
    `Scores (1 to 5): ${CONCEPT_SCORE_KEYS.map((key) => `${key} ${concept.scores?.[key] ?? "?"}`).join(", ")}`,
    ...(concept.decisionReason ? [`Owner's reason for Go: ${concept.decisionReason}`] : []),
    `Source inspirations (${sources.length}):`,
    ...sources.map((source) => `- ${source.url}${source.coreIdea ? `: ${source.coreIdea}` : ""}`),
  ].join("\n");
}

/** The project's brief, in Markdown: where it comes from, the objectives, the MVP, the 10 tasks and every source video's link. */
export function launchBrief(concept: StoredConcept, output: LauncherOutput, sources: readonly LaunchSource[], conceptUrl: string): string {
  return [
    `# ${concept.title}`,
    `This project comes from Idea Lab: launched from the concept [${concept.title}](${conceptUrl}).`,
    `> ${concept.one_liner}`,
    "## Objectives",
    output.objectives.map((objective) => `- ${objective}`).join("\n"),
    "## Detailed MVP",
    output.mvp,
    `## First ${LAUNCH_TASK_COUNT} tasks`,
    output.tasks.map((task, index) => `${index + 1}. **${task.title}** — ${task.detail}`).join("\n"),
    "## Source videos",
    sources.length ? sources.map((source) => `- ${source.url}`).join("\n") : "(none)",
  ].join("\n\n");
}

/** The configured model the Launcher runs on: IDEA_LAB_LAUNCHER_MODEL, else the most capable model the deployment has, else its first model. */
export function launcherModelId(registry: ModelRegistry, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const chosen = env.IDEA_LAB_LAUNCHER_MODEL?.trim();
  if (chosen) return registry.get(chosen) ? chosen : undefined;
  return CAPABLE_STRATEGIST_MODELS.find((id) => registry.get(id)) ?? registry.list()[0]?.id;
}

/** The Launcher on `modelId`, through the gateway's structured output and the check above. */
export function createGatewayLauncher(gateway: Pick<ModelGateway, "invoke" | "registry">, modelId: string): Launcher {
  return async (input) => {
    const response = await gateway.invoke(modelId, {
      system: LAUNCHER_SYSTEM_PROMPT,
      user: launcherUserMessage(input),
      response: { name: "idea_lab_project_brief", schema: LAUNCHER_OUTPUT_SCHEMA, strict: true, validate: parseLauncherOutput },
      ...(gateway.registry.get(modelId)?.capabilities.reasoningEffort ? { reasoningEffort: "medium" as const } : {}),
      maxOutputTokens: 8_000,
      timeoutMs: 180_000,
    });
    return parseLauncherOutput(response.output);
  };
}

export interface LaunchDeps {
  store: Pick<SynthesisStore, "getConcept" | "linkConceptProject">;
  library: Pick<LibraryStore, "getLibraryEntry">;
  launcher: Launcher;
  /** The control service's project creation, for the owner who clicked. */
  createProject: (input: ProjectInput) => Promise<{ id: string }>;
  /** The concept's address on the Concepts screen, linked from the brief. */
  conceptUrl: (conceptId: string) => string;
  logger?: CouncilLogger;
}

export type LaunchResult = { ok: true; projectId: string; created: boolean; concept: StoredConcept } | { ok: false; error: string };

/** The Concepts screen's address of a concept: its card's anchor under `conceptsUrl` (absolute when Kairen's address is known). */
export function conceptLink(conceptsUrl: string | undefined, conceptId: string): string {
  return `${conceptsUrl ?? "/idea-lab/concepts"}#concept-${conceptId}`;
}

/** Launches of a concept in progress in this process: a second click waits for the first rather than starting its own. */
const inProgress = new Map<string, Promise<LaunchResult>>();

/**
 * Launches a Go concept as a Kairen project: refuses any other status and an
 * unknown concept; a concept launched already gives its project back and
 * creates nothing. Otherwise the Launcher writes the brief, the project is
 * created (name = title, description = one-liner, no repository) and the
 * concept linked to it.
 */
export function launchConcept(deps: LaunchDeps, conceptId: string): Promise<LaunchResult> {
  const running = inProgress.get(conceptId);
  if (running) return running;
  const launch = runLaunch(deps, conceptId).finally(() => inProgress.delete(conceptId));
  inProgress.set(conceptId, launch);
  return launch;
}

async function runLaunch(deps: LaunchDeps, conceptId: string): Promise<LaunchResult> {
  const concept = await deps.store.getConcept(conceptId);
  if (!concept) return { ok: false, error: "This concept no longer exists." };
  if (concept.status !== "go") return { ok: false, error: "Only a concept you said Go to can be launched as a project." };
  if (concept.projectId) return { ok: true, projectId: concept.projectId, created: false, concept };

  const entries = await Promise.all(concept.source_inspiration_ids.map((id) => deps.library.getLibraryEntry(id)));
  const sources: LaunchSource[] = entries.flatMap((entry) => (entry ? [{ id: entry.inspiration.id, url: entry.inspiration.sourceUrl, coreIdea: entry.analysis?.core_idea || null }] : []));
  const output = await deps.launcher({ concept, sources });
  const input: ProjectInput = {
    name: concept.title.slice(0, 80),
    description: concept.one_liner.slice(0, 280),
    brief: launchBrief(concept, output, sources, deps.conceptUrl(concept.id)),
    repository: "",
    defaultBranch: "",
  };
  let project: { id: string };
  try {
    project = await deps.createProject(input);
  } catch (error) {
    // The owner has a project at that address already: this one gets the concept's id after its name.
    if (!(error instanceof ValidationError && error.field === "slug")) throw error;
    const base = slugFromName(input.name).slice(0, 31).replace(/-+$/, "") || "concept";
    project = await deps.createProject({ ...input, slug: `${base}-${concept.id.replace(/[^a-z0-9]/gi, "").slice(0, 8)}`.toLowerCase() });
  }
  const linked = await deps.store.linkConceptProject(concept.id, project.id);
  if (!linked) {
    deps.logger?.log("warn", "idea_lab.launch_link_failed", { conceptId: concept.id, projectId: project.id });
    return { ok: false, error: "The project was created, but this concept could not be linked to it." };
  }
  deps.logger?.log("info", "idea_lab.concept_launched", { conceptId: concept.id, projectId: project.id });
  return { ok: true, projectId: project.id, created: true, concept: linked };
}
