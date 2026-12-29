import type { AgentProviderId, AgentRole, Project, TeamAssignment } from "../domain/types";
import { DEFAULT_DEVELOPER_MODEL, describeAgents, LANGUAGE_AGENTS, resolveModel, roleDisplayName, teamWithDefaults, type AgentEnvironment, type AvailableAgent } from "./catalog";
import { ROLE_METHOD, type AgentProvider } from "./contracts";

/**
 * Resolves "who plays this role on this project" to something callable:
 * the team assignment, the catalog entry, the provider implementation and
 * the model. It never substitutes another agent for an unavailable one —
 * the orchestrator reports the reason instead (architecture §D).
 */

export interface ResolvedAgent {
  agent: AvailableAgent;
  assignment: TeamAssignment;
  provider: AgentProvider;
  model?: string;
}

export type Resolution = ({ ok: true } & ResolvedAgent) | { ok: false; reason: string };

export class AgentRuntime {
  constructor(
    private readonly providers: Partial<Record<AgentProviderId, AgentProvider>>,
    /** The deployment's, which serves everyone unless each account has its own. */
    readonly environment: AgentEnvironment,
    private readonly accountEnvironment?: (ownerId: string | undefined) => AgentEnvironment,
  ) {}

  /** What the agents of this owner can run on. */
  environmentFor(ownerId: string | undefined): AgentEnvironment {
    return this.accountEnvironment ? this.accountEnvironment(ownerId) : this.environment;
  }

  /** The owner's agents as a project sees them; without `project`, for none in particular, whatever repository it may have. */
  agents(ownerId: string, project?: Pick<Project, "repository">): AvailableAgent[] {
    return describeAgents(this.environmentFor(ownerId), project).map((agent) =>
      this.providers[agent.provider] ? agent : { ...agent, available: false, reason: agent.reason ?? "Not configured in this deployment" },
    );
  }

  /** The agents as Veqi's seat sees them: on the models that have an API key. */
  liveAgents(ownerId: string | undefined): AvailableAgent[] {
    const environment = this.environmentFor(ownerId);
    const { liveModels: models = environment.models } = environment;
    return describeAgents({ ...environment, models, plan: false });
  }

  /**
   * On the owner's Claude plan, the seat the work really takes: Claude for
   * every language model, and Claude Code for QA and Code Review, which read
   * the pull request on the runner. The saved team is left as it is, for the
   * day the missions go back to API keys.
   */
  private planSeat(assignment: TeamAssignment, agents: AvailableAgent[], plan: boolean | undefined): TeamAssignment {
    const agent = agents.find((candidate) => candidate.id === assignment.agentId);
    if (!plan || agent?.kind !== "language_model") return assignment;
    const { role } = assignment;
    if (role === "qa" || role === "code_review") {
      const model = agent.models.find((candidate) => candidate.id === assignment.model)?.model ?? DEFAULT_DEVELOPER_MODEL;
      return { ...assignment, agentId: "claude-code", model };
    }
    return agent.provider === "anthropic" ? assignment : { ...assignment, agentId: "claude", model: undefined };
  }

  /** Veqi answers on a provider that has a key: the seat's, else, when the missions need none, the one that has. */
  private liveSeat(assignment: TeamAssignment, agents: AvailableAgent[], plan: boolean | undefined): TeamAssignment {
    const usable = (id: string) => agents.some((agent) => agent.id === id && agent.available);
    if (!plan || usable(assignment.agentId)) return assignment;
    const other = LANGUAGE_AGENTS.find(usable);
    return other ? { ...assignment, agentId: other, model: undefined } : assignment;
  }

  /** The seats the owner's work really takes, for the screens: `planSeat` and `liveSeat` applied to the saved team, each with the agents it is read against. */
  runningSeats(ownerId: string, team: TeamAssignment[]): Array<{ seat: TeamAssignment; agents: AvailableAgent[] }> {
    const { plan } = this.environmentFor(ownerId);
    const agents = this.agents(ownerId);
    const live = this.liveAgents(ownerId);
    return teamWithDefaults(team, agents).map((seat) => (seat.role === "assistant" ? { seat: this.liveSeat(seat, live, plan), agents: live } : { seat: this.planSeat(seat, agents, plan), agents }));
  }

  /**
   * A project-less conversation (an idea session) passes the owner's team and
   * no repository. `live`: work done for Veqi while it answers, which runs on
   * the owner's own API keys as Veqi does, whoever pays for the missions.
   */
  resolve(project: Pick<Project, "ownerId" | "team" | "repository">, role: AgentRole, { live = role === "assistant" } = {}): Resolution {
    const label = roleDisplayName(role);
    const { plan } = this.environmentFor(project.ownerId);
    const agents = live ? this.liveAgents(project.ownerId) : this.agents(project.ownerId, project);
    const saved = teamWithDefaults(project.team, agents).find((seat) => seat.role === role);
    const assignment = saved && (live ? this.liveSeat(saved, agents, plan) : this.planSeat(saved, agents, plan));
    if (!assignment) return { ok: false, reason: `${label} has no seat on the team` };
    const agent = agents.find((candidate) => candidate.id === assignment.agentId);
    if (!agent) return { ok: false, reason: `${label}: the agent '${assignment.agentId}' does not exist` };
    if (!agent.roles.includes(role)) return { ok: false, reason: `${agent.label} cannot act as ${label}` };
    if (!agent.available) return { ok: false, reason: `${agent.label} is unavailable: ${agent.reason ?? "not configured"}` };
    // Kairen's rules need no provider: the merge planner, and the Coordinator's rules-only mode.
    if (role === "merge" || (role === "coordinator" && agent.provider === "kairen")) return { ok: true, agent, assignment, provider: {}, model: undefined };
    // The Architect's analyses run on Kairen's runner: its seat only names the model they run on.
    if (role === "architect") return { ok: true, agent, assignment, provider: {}, model: resolveModel(agent, assignment) };
    // So do QA and Code Review on Claude Code: the orchestrator dispatches them and waits for the verdict (remote-verdict.ts).
    if ((role === "qa" || role === "code_review") && agent.provider === "claude_code") return { ok: true, agent, assignment, provider: {}, model: resolveModel(agent, assignment) };
    const provider = this.providers[agent.provider];
    // The Assistant streams through the model gateway itself (assistant.ts): its provider only has to exist.
    if (!provider || (role !== "assistant" && typeof provider[ROLE_METHOD[role]] !== "function")) return { ok: false, reason: `${agent.label} cannot act as ${label}` };
    return { ok: true, agent, assignment, provider, model: resolveModel(agent, assignment) };
  }
}
