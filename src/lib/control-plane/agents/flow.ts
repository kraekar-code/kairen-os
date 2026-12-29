import type { AgentRole, MissionStatus, TeamAssignment } from "../domain/types";
import type { AgentDefinition } from "./catalog";

/**
 * How the team works, for the Agents screens: what is really running behind
 * each seat, the steps a mission goes through, and what each role receives,
 * produces and may do. The orchestrator (`orchestrator/advance.ts`) moves the
 * missions; this only describes it, step by step in the same order.
 */

/** What runs behind a seat: an agent working in a loop with tools, a model answering as an expert, fixed rules, or a stand-in. */
export type AgentNature = "autonomous" | "specialist" | "rules" | "simulated";

export const NATURE_INFO: Record<AgentNature, { label: string; description: string }> = {
  autonomous: { label: "Autonomous", description: "Works in a loop with its tools until the job is done" },
  specialist: { label: "Specialist", description: "An AI model that answers as an expert, from what Kairen gives it" },
  rules: { label: "Rules", description: "No AI: the same situation always gets the same decision" },
  simulated: { label: "Simulated", description: "A stand-in for demos: nothing real is produced" },
};

/** What is really behind a seat; undefined when nobody fills it. */
export function agentNature(seat: Pick<TeamAssignment, "role" | "agentId"> | undefined, agents: readonly Pick<AgentDefinition, "id" | "kind">[]): AgentNature | undefined {
  const kind = agents.find((agent) => agent.id === seat?.agentId)?.kind;
  if (!seat || !kind) return undefined;
  if (kind === "simulation") return "simulated";
  // The merge follows Kairen's rules whoever holds its seat.
  if (kind === "rules" || seat.role === "merge") return "rules";
  // Veqi runs on a language model, in a loop with Kairen's tools (`src/veqi/core/engine.ts`).
  return kind === "coding_agent" || seat.role === "assistant" ? "autonomous" : "specialist";
}

export interface FlowStage {
  id: "define" | "build" | "ship";
  label: string;
  /** The stage's roles, in the order the work passes through them. */
  roles: AgentRole[];
  statuses: MissionStatus[];
  /** What closes the stage, in one line. */
  note: string;
}

export const FLOW_STAGES: readonly FlowStage[] = [
  { id: "define", label: "Define", roles: ["product_owner", "product_design"], statuses: ["inbox", "refining", "ready"], note: "You are asked only when something is unclear" },
  { id: "build", label: "Build and check", roles: ["developer", "qa", "code_review"], statuses: ["in_progress", "testing", "review"], note: "Anything to fix goes back to Marcus" },
  { id: "ship", label: "Ship", roles: ["merge", "release_manager"], statuses: ["ready_to_merge", "merged"], note: "Only what is approved and green goes out" },
];

/** The roles you call on yourself, outside a mission's path. */
export const ON_REQUEST_ROLES: readonly AgentRole[] = ["assistant", "explorer", "business_coach", "ciso", "dpo", "architect"];

/** The orchestrator's rules, in the order a mission meets them. */
export const ORCHESTRATOR_RULES: readonly { when: string; then: string }[] = [
  { when: "A mission arrives", then: "Theo specifies it, and Maya joins when it needs screens" },
  { when: "The specification is ready", then: "It waits for a free slot and for the missions it depends on, then goes to Marcus" },
  { when: "The pull request is open", then: "Nina checks it once the project's own checks have finished" },
  { when: "Nina passes it", then: "Victor reviews the code" },
  { when: "Nina or Victor finds a problem", then: "Marcus gets the list and fixes it, up to the project's correction limit. After that, you decide" },
  { when: "Both approve", then: "The pull request joins the merge queue, and Kai merges it when it is green and has no conflict" },
  { when: "It is merged", then: "It joins the next release, and Sasha writes the notes" },
];

export interface RoleSheet {
  receives: string;
  produces: string;
  handsTo: string;
  /** What the role may read or use. */
  can: string[];
  /** What it can never do, whatever its prompt says. */
  cannot: string[];
}

const NO_CODE = "Change code";
const NO_MERGE = "Merge or publish";

export const ROLE_SHEETS: Record<AgentRole, RoleSheet> = {
  coordinator: { receives: "The merge queue and the missions under way", produces: "The merge order and the release plan", handsTo: "Kai and Sasha", can: ["Read the queue and its pull requests", "Propose an order, checked by Kairen's rules"], cannot: [NO_CODE, "Merge a red or conflicting pull request"] },
  product_owner: { receives: "Your request and the project's knowledge", produces: "The specification and its acceptance criteria", handsTo: "Maya when there are screens, else Marcus", can: ["Read the project's missions and files", "Ask you a question"], cannot: [NO_CODE, NO_MERGE] },
  product_design: { receives: "The specification and the design system", produces: "The design notes and mockups", handsTo: "Marcus", can: ["Read the design system and the repository's design skills"], cannot: [NO_CODE, NO_MERGE] },
  developer: { receives: "The specification, the design notes and your files", produces: "A pull request with its tests", handsTo: "Nina", can: ["Read and change the code on its own branch", "Run commands and tests", "Follow the skills in the repository (.claude/skills)"], cannot: ["Write to the main branch", NO_MERGE] },
  qa: { receives: "The acceptance criteria, the pull request and its checks", produces: "A pass, or the list of what to fix", handsTo: "Victor, or back to Marcus", can: ["Read the pull request and its checks"], cannot: ["Run the application", NO_CODE, NO_MERGE] },
  code_review: { receives: "The specification and the pull request", produces: "An approval, or the list of what to fix", handsTo: "Kai, or back to Marcus", can: ["Read the pull request and its checks"], cannot: [NO_CODE, NO_MERGE] },
  merge: { receives: "The approved pull requests, in Ava's order", produces: "The code on the main branch", handsTo: "Sasha", can: ["Merge a pull request that is approved and green", "Send a conflict back to Marcus"], cannot: ["Merge a red or conflicting pull request"] },
  release_manager: { receives: "The merged missions", produces: "The release and its notes", handsTo: "You", can: ["Read what was merged", "Write the release notes"], cannot: [NO_CODE] },
  explorer: { receives: "Your question about the project", produces: "An answer, then a mission's draft when you decide to go", handsTo: "Theo", can: ["Read the repository's files", "Search the web", "Draw a mockup with Maya"], cannot: [NO_CODE, "Start a mission without you"] },
  business_coach: { receives: "Your question and the business context", produces: "Advice and ideas for the backlog", handsTo: "You", can: ["Read the project's business context and backlog"], cannot: [NO_CODE, "Start a mission without you"] },
  assistant: { receives: "What you say or write", produces: "An answer, or the action you asked for", handsTo: "You", can: ["Read your projects, missions and costs", "Use Kairen's tools for you"], cannot: [NO_CODE] },
  ciso: { receives: "The project's code, when you ask", produces: "Security findings, ranked for the backlog", handsTo: "You", can: ["Read the repository's files"], cannot: [NO_CODE, NO_MERGE] },
  dpo: { receives: "The project's code, when you ask", produces: "Compliance gaps, ranked for the backlog", handsTo: "You", can: ["Read the repository's files"], cannot: [NO_CODE, NO_MERGE] },
  architect: { receives: "The analysis an extension asks for", produces: "Its report", handsTo: "You", can: ["Read the whole repository"], cannot: [NO_CODE, NO_MERGE] },
};

/** A role's sheet for what is really behind its seat: on Claude Code, QA and Code Review also open the code around the change. */
export function roleSheet(role: AgentRole, nature: AgentNature | undefined): RoleSheet {
  const sheet = ROLE_SHEETS[role];
  if ((role === "qa" || role === "code_review") && nature === "autonomous") return { ...sheet, can: [...sheet.can, "Open the whole repository, read-only"] };
  return sheet;
}
