import { isModelProvider, requiredVariable, type ModelProviderId } from "@/lib/ai-providers";
import { extensionRoles } from "@/extensions/registry";
import { AGENT_ROLES, type AgentEffort, type AgentProviderId, type AgentRole, type Project, type TeamAssignment } from "../domain/types";

/**
 * The agent catalog (architecture §D): who can fill which role, on which
 * models, and whether they can run in this deployment right now. Roles never
 * name a provider or a model; a project's team maps each role to an agent
 * from this catalog.
 */

export type AgentKind = "language_model" | "coding_agent" | "rules" | "simulation";

export interface AgentDefinition {
  id: string;
  label: string;
  provider: AgentProviderId;
  kind: AgentKind;
  description: string;
  roles: AgentRole[];
  /** `registry`: pick from the model gateway's registry; `hint`: a model ID passed to the agent; `none`. */
  modelChoice: "registry" | "hint" | "none";
  /** Model IDs offered for a `hint` agent; any other valid ID may still be typed. */
  modelSuggestions?: readonly ModelSuggestion[];
}

export interface ModelSuggestion {
  id: string;
  label: string;
}

/**
 * Claude models every Claude agent may run on once ANTHROPIC_API_KEY is set,
 * without declaring them, from the most to the least
 * expensive. `effort`: whether the model takes an effort level (Haiku 4.5
 * does not). `price`: Anthropic's list price in USD per million tokens.
 */
export const CLAUDE_MODELS = [
  { id: "claude.opus-5-5", label: "Claude Opus 5.5", model: "claude-opus-5-5", effort: true, price: { input: 4, output: 20 } },
  { id: "claude.sonnet-5-5", label: "Claude Sonnet 5.5", model: "claude-sonnet-5-5", effort: true, price: { input: 2, output: 10 } },
  { id: "claude.sonnet-5", label: "Claude Sonnet 5", model: "claude-sonnet-5", effort: true, price: { input: 2, output: 10 } },
  { id: "claude.haiku-4-5", label: "Claude Haiku 4.5", model: "claude-haiku-4-5", effort: false, price: { input: 1, output: 5 } },
  // List price up to 100K input tokens; past that Anthropic charges $0.50 / $2.50.
  { id: "claude.haiku-5-5", label: "Claude Haiku 5.5", model: "claude-haiku-5-5", effort: true, price: { input: 0.1, output: 0.5, longContext: { aboveInputTokens: 100_000, input: 0.5, output: 2.5 } } },
] as const;

/**
 * OpenAI models every OpenAI agent may run on once OPENAI_API_KEY is set,
 * without declaring them, from the most to the least expensive. Each takes
 * an effort level (low to high; GPT-6 Astra has no "none", which Kairen never
 * sends). Their prices are in openai-prices.ts.
 */
export const OPENAI_MODELS = [
  { id: "openai.gpt-6-astra", label: "GPT-6 Astra", model: "gpt-6-astra", effort: true },
  { id: "openai.gpt-6-sol", label: "GPT-6 Sol", model: "gpt-6-sol", effort: true },
  { id: "openai.gpt-6-luna", label: "GPT-6 Luna", model: "gpt-6-luna", effort: true },
] as const;

/** Every built-in model, Claude's then OpenAI's, with its provider. */
export const BUILT_IN_MODELS = [
  ...CLAUDE_MODELS.map((preset) => ({ ...preset, provider: "anthropic" as const })),
  ...OPENAI_MODELS.map((preset) => ({ ...preset, provider: "openai" as const })),
];

/** What a coding agent's model ID may contain: it ends up on a command line in the repository's workflow, or Kairen's runner's. */
export const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

const LANGUAGE_MODEL_ROLES: AgentRole[] = ["coordinator", "product_owner", "product_design", "qa", "code_review", "release_manager", "explorer", "business_coach", "assistant", "ciso", "dpo"];

export const AGENT_DEFINITIONS: readonly AgentDefinition[] = [
  {
    id: "claude",
    label: "Claude",
    provider: "anthropic",
    kind: "language_model",
    description: "Claude models through the Anthropic API: coordination (merge sequence, release plan), refinement, design, QA, review, release notes, and security and legal audits.",
    roles: LANGUAGE_MODEL_ROLES,
    modelChoice: "registry",
  },
  {
    id: "openai",
    label: "OpenAI",
    provider: "openai",
    kind: "language_model",
    description: "OpenAI models through the Responses API: coordination (merge sequence, release plan), refinement, design, QA, review, release notes, and security and legal audits.",
    roles: LANGUAGE_MODEL_ROLES,
    modelChoice: "registry",
  },
  {
    id: "compatible",
    label: "OpenAI-compatible",
    provider: "compatible",
    kind: "language_model",
    description: "The models of another service that speaks OpenAI's API (OpenRouter, Mistral, Groq, DeepSeek, Ollama…): the same seats as Claude and OpenAI, without web search or effort levels.",
    roles: LANGUAGE_MODEL_ROLES,
    modelChoice: "registry",
  },
  {
    id: "claude-code",
    label: "Claude Code",
    provider: "claude_code",
    kind: "coding_agent",
    description:
      "Implements missions on GitHub: Kairen writes the task on the mission's issue and runs Claude Code in its own runner, which opens the pull request — no setup in the project's repository. Without a runner, Kairen mentions @claude and the repository's Claude Code GitHub Action does it. As the Architect, runs the read-only code analyses of an extension on Kairen's runner. As QA or Code Review, reads the pull request read-only on Kairen's runner and returns the verdict, on the project's Claude Code billing (the Claude plan when it is set to plan).",
    roles: ["developer", "architect", "qa", "code_review"],
    modelChoice: "hint",
    modelSuggestions: CLAUDE_MODELS.map(({ model, label }) => ({ id: model, label })),
  },
  {
    id: "codex",
    label: "Codex",
    provider: "codex",
    kind: "coding_agent",
    description: "Implements missions on GitHub: Kairen writes the task on the mission's issue and mentions @codex; Codex opens the pull request.",
    roles: ["developer"],
    modelChoice: "hint",
  },
  {
    id: "kairen",
    label: "Kairen rules",
    provider: "kairen",
    kind: "rules",
    description: "Deterministic Kairen logic: the merge planner's own order, release when nothing is in flight, template release notes. No model, no cost.",
    roles: ["coordinator", "merge", "release_manager"],
    modelChoice: "none",
  },
  {
    id: "simulation",
    label: "Simulation",
    provider: "simulation",
    kind: "simulation",
    description: "Deterministic stand-in for any role: no external calls, nothing real is built. For demos, local work and tests.",
    roles: ["coordinator", "product_owner", "product_design", "developer", "qa", "code_review", "merge", "release_manager", "explorer"],
    modelChoice: "none",
  },
];

export interface RoleInfo {
  label: string;
  /** The agent's first name in Kairen, shown with its portrait (Veqi's is also its label). */
  firstName: string;
  /** The role in a few words, under its portrait. */
  tagline: string;
  description: string;
  /** Kairen decides per mission whether the role participates. */
  optional: boolean;
  /** The label is a name (Veqi), written without "the" in a sentence. */
  named?: boolean;
}

/** A role's first name, with its role when the two differ: "Ava · Coordinator", "Veqi". */
export function roleDisplayName(role: AgentRole): string {
  const { label, firstName } = ROLE_INFO[role];
  return firstName === label ? label : `${firstName} · ${label}`;
}

/** The agent as the subject or object of a sentence: its first name ("Ava", "Veqi"). */
export function roleNoun(role: AgentRole): string {
  return ROLE_INFO[role].firstName;
}

/** The seats nothing in the core gives work to: a team has them only when an extension does. */
const EXTENSION_ROLES: ReadonlySet<AgentRole> = new Set(["architect"]);

/** The roles a team is shown with, in pipeline order. A seat saved for a role that is not here is hidden, never deleted. */
export function teamRoles(provided: Partial<Record<AgentRole, unknown>> = extensionRoles()): AgentRole[] {
  return AGENT_ROLES.filter((role) => !EXTENSION_ROLES.has(role) || role in provided);
}

/** `teamRoles` of this build. */
export const TEAM_ROLES: readonly AgentRole[] = teamRoles();

export const ROLE_INFO: Record<AgentRole, RoleInfo> = {
  coordinator: {
    label: "Coordinator",
    firstName: "Ava",
    tagline: "Orchestrates the team",
    description: "Oversees the whole flow: decides the merge sequence, plans each release (version, scope, timing, risks, rollback) and re-plans when conflicts or new work change the picture.",
    optional: false,
  },
  product_owner: { label: "Product Owner", firstName: "Theo", tagline: "Defines and refines the work", description: "Understands the request, checks existing work, writes the specification and acceptance criteria, asks only what matters.", optional: false },
  product_design: {
    label: "Product Design",
    firstName: "Maya",
    tagline: "Designs user experience",
    description: "User flows and UI requirements, only for missions that need UX work; draws the mockups the Explorer promises when you ask what a screen would look like.",
    optional: true,
  },
  developer: { label: "Developer", firstName: "Marcus", tagline: "Implements the solution", description: "Implements the mission on an isolated branch and opens the pull request.", optional: false },
  qa: { label: "QA", firstName: "Nina", tagline: "Tests and validates", description: "Validates the pull request against the acceptance criteria and CI.", optional: false },
  code_review: { label: "Code Review", firstName: "Victor", tagline: "Reviews quality and architecture", description: "Reviews quality, architecture, security and scope creep.", optional: false },
  merge: { label: "Merge Agent", firstName: "Kai", tagline: "Manages PRs and merges", description: "Executes the merge sequence under safety rules: never a red or conflicting PR, dependencies first, sends conflicts back to the developer.", optional: false },
  release_manager: { label: "Release Manager", firstName: "Sasha", tagline: "Handles releases and deployments", description: "Collects merged missions into the release, checks readiness, writes release notes.", optional: false },
  explorer: {
    label: "Explorer",
    firstName: "Leo",
    tagline: "Researches and explores ideas",
    description: "Answers questions about the project before anything is built — is it possible, what would it touch, which option — reading the repository, and drafts the mission once you decide to go.",
    optional: false,
  },
  business_coach: {
    label: "Business Coach",
    firstName: "Sofia",
    tagline: "Advises on the business",
    description: "Advises on the business behind the project — customers, pricing, positioning — from its business context. Optional: a team without one is complete.",
    optional: true,
  },
  assistant: {
    label: "Veqi",
    firstName: "Veqi",
    tagline: "Answers about the project",
    description: "Answers questions about the project in a chat, reading its missions, runs and costs without changing anything. Optional: a team without one is complete.",
    optional: true,
    named: true,
  },
  ciso: {
    label: "CISO",
    firstName: "Malik",
    tagline: "Audits security",
    description:
      "Audits the security of the project's application on demand — access control and tenancy, injection, secrets, supply chain and CI, AI agents and prompt injection — without changing anything, and turns what it finds into backlog items prioritised P0 to P3, with a release recommendation. Optional: a team without one is complete.",
    optional: true,
  },
  dpo: {
    label: "DPO",
    firstName: "Claire",
    tagline: "Audits legal compliance",
    description:
      "Audits the legal compliance of the project's application on demand, from its code — personal data and GDPR, consent and opt-outs, minors, subscriptions and consumer law, AI Act, licences — without changing anything, and turns each gap into a backlog item ranked by severity. Advisory: not a statutory DPO or a lawyer. Optional: a team without one is complete.",
    optional: true,
  },
  architect: {
    label: "Architect",
    firstName: "Ren",
    tagline: "Maps the architecture",
    description: "Runs the code analyses an extension adds. Read-only, on Kairen's runner. Optional: a team without one is complete.",
    ...extensionRoles().architect,
    optional: true,
  },
};

export interface ModelOption {
  /** Registry id (a built-in Claude or OpenAI model, an OpenAI-compatible service's, or a `KAIREN_MODELS_JSON` entry). */
  id: string;
  label: string;
  provider: ModelProviderId;
  /** The provider's model ID, when known: a built-in Claude model may be registered under another id. */
  model?: string;
  /** Whether the model takes an effort level. */
  effort: boolean;
}

/** What this deployment can run: registered models, GitHub access. */
export interface AgentEnvironment {
  models: ModelOption[];
  /** The missions run on the owner's Claude plan: `models` are then Claude's, and need no key. */
  plan?: boolean;
  /** The models Veqi may answer on: those with an API key, whoever pays for the missions. Absent: `models`. */
  liveModels?: ModelOption[];
  /** How Kairen reaches GitHub: the Kairen GitHub App, a personal access token, or not at all. */
  githubAccess?: "app" | "token";
  /** Where to install the GitHub App on a repository. */
  githubInstallUrl?: string;
  /** No runner for the accounts' projects: a coding agent's other roles (QA, Code Review, Architect) need one. */
  developerOnly?: boolean;
}

export interface AvailableAgent extends AgentDefinition {
  available: boolean;
  reason?: string;
  /** Selectable models (registry agents only). */
  models: ModelOption[];
}

export const GITHUB_SETUP_HINT = "Connect Kairen to GitHub: install the Kairen GitHub App (KAIREN_GITHUB_APP_ID and KAIREN_GITHUB_APP_PRIVATE_KEY) or set KAIREN_GITHUB_TOKEN";

/** Why another provider cannot take a seat while the missions run on the owner's Claude plan. */
export const PLAN_CLAUDE_ONLY = "Kairen's missions run on your Claude plan, which has Claude models only (Settings, AI connection)";

export function describeAgents(environment: AgentEnvironment, project?: Pick<Project, "repository">): AvailableAgent[] {
  return AGENT_DEFINITIONS.map((definition) => {
    if (definition.kind === "language_model") {
      const models = environment.models.filter((model) => model.provider === definition.provider);
      const key = isModelProvider(definition.provider) ? requiredVariable(definition.provider) : "its provider's key";
      const missing = definition.provider === "compatible" ? "Add a service and its models in Settings, AI connection" : `Set ${key}, or add the key in Settings, AI connection: its built-in models then appear here`;
      return models.length > 0
        ? { ...definition, available: true, models }
        : { ...definition, available: false, models, reason: environment.plan ? PLAN_CLAUDE_ONLY : missing };
    }
    if (definition.kind === "coding_agent") {
      if (environment.developerOnly) definition = { ...definition, roles: definition.roles.filter((role) => role === "developer") };
      if (!environment.githubAccess) return { ...definition, available: false, models: [], reason: GITHUB_SETUP_HINT };
      if (project && !project.repository) return { ...definition, available: false, models: [], reason: "Connect the project to a GitHub repository" };
      return { ...definition, available: true, models: [] };
    }
    return { ...definition, available: true, models: [] };
  });
}

export function assignmentFor(project: Pick<Project, "team">, role: AgentRole): TeamAssignment | undefined {
  return project.team.find((assignment) => assignment.role === role);
}

/** The model an assignment runs on: the chosen one when still registered, else the role's default model. */
export function resolveModel(agent: AvailableAgent, assignment: TeamAssignment): string | undefined {
  if (agent.modelChoice === "hint") return assignment.model?.trim() || undefined;
  if (agent.modelChoice !== "registry") return undefined;
  return agent.models.find((model) => model.id === assignment.model)?.id ?? defaultModelFor(agent, assignment.role)?.id;
}

/** Roles whose seat defaults to a model other than the agent's first: provider model IDs, the first the agent runs on wins. */
const ROLE_DEFAULT_MODELS: Partial<Record<AgentRole, readonly string[]>> = {
  business_coach: ["claude-haiku-5-5", "gpt-6-luna", "claude-haiku-4-5", "claude-sonnet-5-5", "claude-sonnet-5", "gpt-6-sol"],
  // Short chat answers: the lightest model of each provider.
  assistant: ["claude-haiku-5-5", "gpt-6-luna", "claude-haiku-4-5", "claude-sonnet-5-5", "claude-sonnet-5", "gpt-6-sol"],
  // Audits run on demand at high effort: Haiku 5.5 reads the code for a tenth of Haiku 4.5's price.
  ciso: ["claude-haiku-5-5", "gpt-6-luna", "claude-haiku-4-5", "claude-sonnet-5-5", "claude-sonnet-5", "gpt-6-sol"],
  dpo: ["claude-haiku-5-5", "gpt-6-luna", "claude-haiku-4-5", "claude-sonnet-5-5", "claude-sonnet-5", "gpt-6-sol"],
};

/**
 * The model a registry agent's seat runs on when it names none (or one no
 * longer registered): the role's preferred model (Haiku for the Assistant)
 * when the agent has it, else Haiku 5.5, GPT-6 Luna or Haiku 4.5, else
 * Sonnet or GPT-6 Sol, else the agent's first.
 * Never Opus or GPT-6 Astra by accident: each is first in its built-in list,
 * and a seat whose model was retired used to land on the first silently.
 */
export function defaultModelFor(agent: Pick<AvailableAgent, "models">, role: AgentRole): ModelOption | undefined {
  return preferredModel(agent, ROLE_DEFAULT_MODELS[role] ?? []) ?? preferredModel(agent, LIGHT) ?? agent.models[0];
}

function pick(agents: AvailableAgent[], ids: string[], role: AgentRole): AvailableAgent | undefined {
  for (const id of ids) {
    const agent = agents.find((candidate) => candidate.id === id);
    if (agent?.available && agent.roles.includes(role)) return agent;
  }
  return undefined;
}

/** The language-model agents, in the order a default seat looks for one: an OpenAI-compatible service only where it is alone. */
export const LANGUAGE_AGENTS = ["claude", "openai", "compatible"];

/**
 * The first team of a new project, tuned for cost: every seat on a language
 * model starts on the lightest current model (Claude Haiku 5.5, GPT-6 Luna),
 * with more effort only where a mistake costs a whole round of work (the
 * specification, the review). A seat whose answer is unusable or negative is
 * escalated once to the provider's Sonnet-class model (`escalation.ts`). The
 * Developer's loop is where most tokens go, so it runs on Sonnet rather than
 * Opus; a project can move any seat up in its settings. Real agents where the deployment has
 * them, simulation elsewhere, and QA / review on a different provider than
 * the one that writes the code whenever there is a choice.
 */
export function defaultTeam(agents: AvailableAgent[]): TeamAssignment[] {
  const seat = (role: AgentRole, preference: string[], tuning: { models?: string[]; effort?: AgentEffort } = {}): TeamAssignment => {
    const agent = pick(agents, [...preference, "simulation"], role)!;
    if (agent.modelChoice === "hint") return { role, agentId: agent.id, model: agent.id === "claude-code" ? DEFAULT_DEVELOPER_MODEL : undefined };
    if (agent.modelChoice !== "registry") return { role, agentId: agent.id };
    const model = preferredModel(agent, tuning.models ?? []) ?? agent.models[0];
    return { role, agentId: agent.id, model: model?.id, ...(model?.effort && tuning.effort ? { effort: tuning.effort } : {}) };
  };
  const developer = seat("developer", ["claude-code", "codex"]);
  // Code written by a Claude agent is reviewed by OpenAI when available, and the other way round.
  const reviewPreference = developer.agentId === "codex" ? LANGUAGE_AGENTS : ["openai", "claude", "compatible"];
  const light = LIGHT;
  const release = pick(agents, ["claude"], "release_manager");
  const releaseOnHaiku = release && preferredModel(release, [CLAUDE_HAIKU]);
  return [
    // Ordering missions and their dependencies is structured work: low effort is enough.
    seat("coordinator", [...LANGUAGE_AGENTS, "kairen"], { models: light, effort: "low" }),
    seat("product_owner", LANGUAGE_AGENTS, { models: light, effort: "high" }),
    seat("product_design", ["openai", "claude", "compatible"], { models: light, effort: "medium" }),
    developer,
    seat("qa", reviewPreference, { models: light, effort: "medium" }),
    seat("code_review", reviewPreference, { models: light, effort: "medium" }),
    seat("merge", ["kairen"]),
    // Release notes are a summary: the lightest Claude model, else Kairen's template at no cost.
    releaseOnHaiku ? { role: "release_manager", agentId: "claude", model: releaseOnHaiku.id } : seat("release_manager", ["kairen"]),
    // Same model as the Product Owner: it advises on what the Product Owner will later specify.
    seat("explorer", LANGUAGE_AGENTS, { models: light, effort: "medium" }),
    // Optional, and only on a language model: no seat when the deployment has none.
    ...(pick(agents, LANGUAGE_AGENTS, "business_coach") ? [seat("business_coach", LANGUAGE_AGENTS, { models: light, effort: "medium" })] : []),
    ...(pick(agents, LANGUAGE_AGENTS, "assistant") ? [seat("assistant", LANGUAGE_AGENTS, { models: light, effort: "low" })] : []),
    // Optional auditors, run on demand: a careful reading of the code is worth high effort.
    ...(pick(agents, LANGUAGE_AGENTS, "ciso") ? [seat("ciso", LANGUAGE_AGENTS, { models: light, effort: "high" })] : []),
    ...(pick(agents, LANGUAGE_AGENTS, "dpo") ? [seat("dpo", LANGUAGE_AGENTS, { models: light, effort: "high" })] : []),
    // Optional, on Claude Code only (Kairen's runner reads the repository): the Developer's default model.
    ...(TEAM_ROLES.includes("architect") && pick(agents, ["claude-code"], "architect") ? [seat("architect", ["claude-code"])] : []),
  ];
}

const CLAUDE_SONNET = "claude-sonnet-5-5";
/** The current Sonnet, else the previous one where a deployment declares only that. */
const SONNETS = [CLAUDE_SONNET, "claude-sonnet-5"];
/** The everyday model of each provider: Sonnet for Claude, GPT-6 Sol for OpenAI. */
const BALANCED = [...SONNETS, "gpt-6-sol"];
export const CLAUDE_HAIKU = "claude-haiku-5-5";
/** The lightest current model of each provider, then the everyday one where a deployment declares neither. */
const LIGHT = [CLAUDE_HAIKU, "gpt-6-luna", "claude-haiku-4-5", ...BALANCED];
/** The Developer's default model: its agentic loop spends far more tokens than any other seat. */
export const DEFAULT_DEVELOPER_MODEL = CLAUDE_SONNET;

/** The first of `models` (provider model IDs) the agent can run on, whatever id it is registered under. */
function preferredModel(agent: Pick<AvailableAgent, "models">, models: readonly string[]): ModelOption | undefined {
  for (const wanted of models) {
    const preset = BUILT_IN_MODELS.find((candidate) => candidate.model === wanted);
    const option = agent.models.find((candidate) => candidate.model === wanted || candidate.id === preset?.id);
    if (option) return option;
  }
  return undefined;
}

/** Whose model a seat runs on. An OpenAI-compatible service may serve anyone's: nothing is said of it. */
const UNDERLYING_FAMILY: Partial<Record<AgentProviderId, string>> = { anthropic: "anthropic", claude_code: "anthropic", openai: "openai", codex: "openai" };

/** Where validation is not independent from implementation. */
export function independenceWarnings(team: readonly TeamAssignment[], agents: readonly AgentDefinition[]): string[] {
  const provider = (agentId: string | undefined) => agents.find((agent) => agent.id === agentId)?.provider;
  const developer = team.find((assignment) => assignment.role === "developer");
  const warnings: string[] = [];
  for (const role of ["qa", "code_review"] as const) {
    const validator = team.find((assignment) => assignment.role === role);
    if (!developer || !validator) continue;
    const developerFamily = UNDERLYING_FAMILY[provider(developer.agentId)!];
    const validatorFamily = UNDERLYING_FAMILY[provider(validator.agentId)!];
    if (developerFamily && developerFamily === validatorFamily) {
      warnings.push(`${roleDisplayName(role)} runs on the same model family as ${roleDisplayName("developer")}; a different provider catches more.`);
    }
  }
  return warnings;
}

/** The team with a default seat for every role it has none for (a role introduced after the project was created). */
export function teamWithDefaults(team: readonly TeamAssignment[], agents: AvailableAgent[]): TeamAssignment[] {
  const defaults = defaultTeam(agents);
  const missing = defaults.filter((seat) => !team.some((assignment) => assignment.role === seat.role) && !ROLE_INFO[seat.role].optional);
  return [...team, ...missing];
}
