import { errorMessage } from "@/lib/error-message";
import { unblockPlanEnabled } from "@/lib/feature-flags";
import { assignmentFor, type AvailableAgent, independenceWarnings, ROLE_INFO, TEAM_ROLES, teamWithDefaults } from "../agents/catalog";
import { type ArticleEffect, articleEffects } from "../agents/article-effect";
import { type AIUsageRecord, usageRecords, veqiUsageRecords } from "../ai-usage";
import { canDiagnose } from "../blocker-dossier";
import { BRANCH_MAP_DAYS, BRANCH_MAP_LINES_PER_LOAD, BRANCH_MAP_MAX_EVENTS, type BranchMapData, branchMapData } from "../branch-map";
import { agentRoster, controlCenterKpis, type ProjectState, splitRelation, workflowBoard } from "../control-center";
import { missionTimeline } from "../domain/mission-machine";
import { releaseReadiness } from "../domain/release";
import { missionAreas, overlappingAreas } from "../domain/scheduling";
import type { Activity, AgentArticle, AgentRole, AgentRun, BranchEvent, Decision, Exploration, Mission, Project, SkillLearning, TeamAssignment } from "../domain/types";
import { openExplorations, type ProjectChange, projectChanges } from "../overview";
import type { RunnerProgress } from "../runner-progress";
import { latestUnblockPlan, type UnblockPlanView, unblockPlanView } from "../unblock-plan";
import { missionRoundUsage, missionUsage, projectUsage } from "../usage";
import { activeFromCounts, activeWork, healthFromCounts, summarizeProject, type TabCounts, tabCounts, timelineDetails, type WorkspaceView } from "../views";
import type { WorkflowExploration, WorkflowInput } from "../workflows";
import { ProjectService } from "./projects";
import type { DashboardProject, DashboardView, MissionView, ProjectListResult, SidebarProject } from "./views";

/** How many of a project's latest runs are read to find one role's. */
const ROLE_RUNS_READ = 200;

/** A run on its role's page. */
export interface RoleRun {
  run: AgentRun;
  projectName: string;
  projectSlug: string;
  missionNumber?: number;
  missionTitle?: string;
}

/** What the pages load. */
export abstract class ReadService extends ProjectService {
  async listProjects(ownerId: string): Promise<Project[]> {
    return this.store.listProjects(ownerId);
  }

  /** One project's card for the dashboard and projects lists, and the usage records behind its sparkline. */
  private async buildProjectCard(project: Project, decisions: readonly Decision[]): Promise<{ card: DashboardProject; records: AIUsageRecord[] }> {
    const [missions, releases, runUsage, runs] = await Promise.all([
      this.store.listMissions(project.id),
      this.store.listReleases(project.id),
      this.store.listRunUsage(project.id),
      this.store.listRuns(project.id, { limit: 60 }),
    ]);
    const agents = this.agents.agents(project.ownerId, project);
    const developer = teamWithDefaults(project.team, agents).find((seat) => seat.role === "developer")?.agentId ?? "claude-code";
    return {
      card: {
        project,
        missions,
        agents,
        work: activeWork(missions, runs, agents, project.coordination?.running ? [project.coordination.running.runId] : []),
        summary: summarizeProject(missions, decisions.filter((decision) => decision.projectId === project.id), releases),
        usage: projectUsage(missions, runUsage),
      },
      records: usageRecords({ projectId: project.id, missions, runs: runUsage, developerAgentId: developer, models: agents.flatMap((agent) => agent.models) }),
    };
  }

  async dashboard(ownerId: string): Promise<DashboardView> {
    const all = await this.store.listProjects(ownerId);
    const projects = all.filter((project) => project.status !== "archived");
    const ids = projects.map((project) => project.id);
    const [decisions, activity] = await Promise.all([this.store.listDecisions(ids, { status: "open" }), this.store.listActivity(ids, { limit: 25 })]);
    const byId = new Map(projects.map((project) => [project.id, project]));
    // Costs read two periods (60 days at most); Veqi's answers are model calls, not runs.
    const since = new Date(Date.parse(this.now()) - 60 * 24 * 3_600_000).toISOString();
    const [cards, modelCalls] = await Promise.all([Promise.all(projects.map((project) => this.buildProjectCard(project, decisions))), this.store.listModelCalls({ since })]);
    const projectCards = cards.map(({ card }) => card);
    const veqiRecords = veqiUsageRecords(modelCalls, new Set(ids), projectCards.flatMap((card) => card.agents.flatMap((agent) => agent.models)));
    const missionsById = new Map(projectCards.flatMap((card) => card.missions.map((mission) => [mission.id, mission] as const)));
    return {
      projects: projectCards,
      counts: { active: projects.length, archived: all.length - projects.length },
      attention: decisions.map((decision) => {
        const mission = decision.missionId ? missionsById.get(decision.missionId) : undefined;
        return { decision, project: byId.get(decision.projectId)!, missionNumber: mission?.number, missionTitle: mission?.title };
      }),
      activity: activity.map((entry) => ({ ...entry, projectName: byId.get(entry.projectId)?.name ?? "", projectSlug: byId.get(entry.projectId)?.slug ?? "" })),
      kpis: controlCenterKpis(projectCards),
      workflow: workflowBoard(projectCards),
      roster: agentRoster(projectCards),
      usage: [...cards.flatMap(({ records }) => records), ...veqiRecords],
    };
  }

  /** One role's latest runs across the active projects, newest first, each with its mission's title and address. */
  async roleRuns(ownerId: string, role: AgentRole, limit = 25): Promise<RoleRun[]> {
    const projects = (await this.store.listProjects(ownerId)).filter((project) => project.status !== "archived");
    const perProject = await Promise.all(
      projects.map(async (project) => {
        const runs = (await this.store.listRuns(project.id, { limit: ROLE_RUNS_READ })).filter((run) => run.role === role).slice(0, limit);
        const missions = runs.some((run) => run.missionId) ? new Map((await this.store.listMissions(project.id)).map((mission) => [mission.id, mission])) : undefined;
        return runs.map((run): RoleRun => {
          const mission = run.missionId ? missions?.get(run.missionId) : undefined;
          return { run, projectName: project.name, projectSlug: project.slug, ...(mission ? { missionNumber: mission.number, missionTitle: mission.title } : {}) };
        });
      }),
    );
    return perProject.flat().sort((a, b) => b.run.startedAt.localeCompare(a.run.startedAt)).slice(0, limit);
  }

  /** What each article given to a role changed on its missions (`agents/article-effect.ts`), by article id. */
  async articleEffects(ownerId: string, role: AgentRole, articleIds: readonly string[]): Promise<Record<string, ArticleEffect>> {
    if (articleIds.length === 0) return {};
    const ids = (await this.store.listProjects(ownerId)).map((project) => project.id);
    const [runs, missions] = await Promise.all([this.store.listArticleRuns(ids, role), Promise.all(ids.map((id) => this.store.listMissions(id)))]);
    return articleEffects(articleIds, runs, missions.flat());
  }

  /** The branch map (branch-map.ts) of one project, or of every active project without `slug`: the last BRANCH_MAP_DAYS days. */
  async branchMap(ownerId: string, slug?: string): Promise<BranchMapData> {
    const projects = slug ? [await this.project(ownerId, slug)] : (await this.store.listProjects(ownerId)).filter((project) => project.status !== "archived");
    const now = this.now();
    const since = new Date(Date.parse(now) - BRANCH_MAP_DAYS * 86_400_000).toISOString();
    const ids = projects.map((project) => project.id);
    const [missions, events, releases] = await Promise.all([Promise.all(ids.map((id) => this.store.listMissions(id))), this.store.listBranchEvents(ids, { since, limit: BRANCH_MAP_MAX_EVENTS }), Promise.all(ids.map((id) => this.store.listReleases(id)))]);
    const data = branchMapData({ projects, missions: missions.flat(), events, releases: releases.flat(), now, since });
    // Merges stored before the webhook reported their lines: read them from GitHub once, a few per load, and keep them.
    const missing = data.events.filter((event) => event.kind === "merged" && !event.lines && event.pullRequest).slice(-BRANCH_MAP_LINES_PER_LOAD);
    const read = await Promise.all(
      missing.map(async (event): Promise<BranchEvent | undefined> => {
        const project = projects.find((candidate) => candidate.id === event.projectId);
        if (!project?.repository || !event.pullRequest) return undefined;
        try {
          const pr = await this.orchestrator.github(project)?.getPullRequest(event.pullRequest.number);
          if (pr?.additions === undefined || pr.deletions === undefined) return undefined;
          return { id: `lines:${event.projectId}:${event.pullRequest.number}`, projectId: event.projectId, branch: event.branch, kind: "lines", at: event.at, lines: { additions: pr.additions, deletions: pr.deletions } };
        } catch {
          return undefined;
        }
      }),
    );
    const found = read.filter((event): event is BranchEvent => event !== undefined);
    if (!found.length) return data;
    await this.store.appendBranchEvents(found);
    return branchMapData({ projects, missions: missions.flat(), events: [...events, ...found], releases: releases.flat(), now, since });
  }

  /** What the Workflows screen derives its items from: every active project's missions and explorations (whatever their status, for the funnel) and open decisions. */
  async workflowInput(ownerId: string): Promise<Omit<WorkflowInput, "now">> {
    const projects = (await this.store.listProjects(ownerId)).filter((project) => project.status !== "archived");
    const ids = projects.map((project) => project.id);
    const [decisions, ideas] = await Promise.all([this.store.listDecisions(ids, { status: "open" }), this.store.listIdeas(ids)]);
    const kept = new Set(ideas.map((idea) => idea.exploration.id));
    const perProject = await Promise.all(
      projects.map(async (project) => {
        const [missions, runs, stored] = await Promise.all([
          this.store.listMissions(project.id),
          this.store.listRuns(project.id, { limit: 60 }),
          this.store.listExplorations(project.id),
        ]);
        const agents = this.agents.agents(project.ownerId, project);
        const explorations = stored.map(
          (exploration): WorkflowExploration => ({
            id: exploration.id,
            projectId: project.id,
            number: exploration.number,
            title: exploration.title,
            status: exploration.status,
            mission: exploration.mission,
            updatedAt: exploration.updatedAt,
            messages: exploration.messages.map(({ author, content, proposal }) => ({ author, content, ...(proposal ? { proposal: { outcome: proposal.outcome } } : {}) })),
            hasDraft: Boolean(exploration.draft),
            keptAsIdea: kept.has(exploration.id),
            activity: this.orchestrator.explorations.activity(exploration),
          }),
        );
        const state: ProjectState = { project, missions, agents, work: activeWork(missions, runs, agents, project.coordination?.running ? [project.coordination.running.runId] : []) };
        return { state, explorations };
      }),
    );
    return { projects: perProject.map(({ state }) => state), explorations: perProject.flatMap(({ explorations }) => explorations), openDecisions: decisions };
  }

  /**
   * The sidebar's projects. Every screen renders it, and every auto-refresh
   * re-renders it, so it costs three small queries whatever the number of
   * projects — not the dashboard's full read of every project.
   */
  /** The slug of the project the owner left open in the sidebar, if it still exists and is not archived. */
  async sidebarExpandedSlug(ownerId: string): Promise<string | undefined> {
    const id = await this.store.getExpandedProjectId(ownerId);
    if (!id) return undefined;
    return (await this.store.listProjects(ownerId)).find((project) => project.id === id && project.status !== "archived")?.slug;
  }

  /** Saves the project open in the sidebar (null: none); an unknown slug is ignored. */
  async saveSidebarExpanded(ownerId: string, slug: string | null): Promise<void> {
    const project = slug === null ? undefined : await this.store.getProjectBySlug(ownerId, slug);
    if (slug !== null && !project) return;
    await this.store.saveExpandedProjectId(ownerId, project?.id ?? null, new Date().toISOString());
  }

  /**
   * Records that the owner is using Kairen on the web (a visible, focused
   * tab): while it is recent, their notifications are not copied to
   * Telegram (`ownerActiveOnWeb`).
   */
  async recordOwnerActivity(ownerId: string): Promise<void> {
    await this.store.saveOwnerLastActiveAt(ownerId, this.now());
  }

  async sidebar(ownerId: string): Promise<SidebarProject[]> {
    const projects = (await this.store.listProjects(ownerId)).filter((project) => project.status !== "archived");
    if (projects.length === 0) return [];
    const ids = projects.map((project) => project.id);
    const [decisions, counts] = await Promise.all([this.store.listDecisions(ids, { status: "open" }), this.store.countMissionsByStatus(ids)]);
    return projects.map((project) => {
      const waiting = decisions.filter((decision) => decision.projectId === project.id).length;
      const projectCounts = counts.filter((entry) => entry.projectId === project.id);
      return { slug: project.slug, name: project.name, health: healthFromCounts(projectCounts, waiting), attention: waiting, ...(project.faviconUrl ? { faviconUrl: project.faviconUrl } : {}) };
    });
  }

  /**
   * The header's tab counters of every sidebar project, by slug, never from
   * the workspace: mission counts by status and open-exploration counts in
   * one query each for all projects, and a merge plan only for the projects
   * with a mission ready to merge (the queue of any other is empty). Without
   * them the sidebar just shows no counters.
   */
  async sidebarTabCounts(ownerId: string): Promise<Record<string, TabCounts>> {
    try {
      const projects = (await this.store.listProjects(ownerId)).filter((project) => project.status !== "archived");
      if (projects.length === 0) return {};
      const ids = projects.map((project) => project.id);
      const [counts, explorations] = await Promise.all([this.store.countMissionsByStatus(ids), this.store.countOpenExplorations(ids)]);
      const mergeQueues = await Promise.all(
        projects.map(async (project) => (counts.some((entry) => entry.projectId === project.id && entry.status === "ready_to_merge" && entry.count > 0) ? (await this.orchestrator.mergePlan(project)).steps.length : 0)),
      );
      return Object.fromEntries(
        projects.map((project, index) => [
          project.slug,
          tabCounts({
            activeMissions: activeFromCounts(counts.filter((entry) => entry.projectId === project.id)),
            openExplorations: explorations.find((entry) => entry.projectId === project.id)?.count ?? 0,
            mergeQueue: mergeQueues[index],
          }),
        ]),
      );
    } catch (error) {
      this.logger?.log("warn", "control.sidebar_counts_failed", { ownerId, message: errorMessage(error) });
      return {};
    }
  }

  /** The archived projects' cards, for the Dashboard and Projects screens' "Archived" filter. Built on demand: most requests only need the active view above. */
  async archivedProjects(ownerId: string): Promise<ProjectListResult> {
    const projects = (await this.store.listProjects(ownerId)).filter((project) => project.status === "archived");
    if (projects.length === 0) return { view: "archived", projects: [], usage: [] };
    const decisions = await this.store.listDecisions(
      projects.map((project) => project.id),
      { status: "open" },
    );
    const cards = await Promise.all(projects.map((project) => this.buildProjectCard(project, decisions)));
    return { view: "archived", projects: cards.map(({ card }) => card), usage: cards.flatMap(({ records }) => records) };
  }

  /** The latest activity across every project that is not archived, newest first. */
  async activityFeed(ownerId: string, limit = 100): Promise<DashboardView["activity"]> {
    const projects = (await this.store.listProjects(ownerId)).filter((project) => project.status !== "archived");
    const byId = new Map(projects.map((project) => [project.id, project]));
    const activity = await this.store.listActivity([...byId.keys()], { limit });
    return activity.map((entry) => ({ ...entry, projectName: byId.get(entry.projectId)?.name ?? "", projectSlug: byId.get(entry.projectId)?.slug ?? "" }));
  }

  async workspace(ownerId: string, slug: string): Promise<WorkspaceView> {
    const project = await this.project(ownerId, slug);
    const reading = this.store.listMissions(project.id);
    const [missions, openDecisions, resolvedDecisions, releases, runs, mergePlan, runUsage, explorations] = await Promise.all([
      reading,
      this.store.listDecisions([project.id], { status: "open" }),
      this.store.listDecisions([project.id], { status: "resolved" }),
      this.store.listReleases(project.id),
      this.store.listRuns(project.id, { limit: 60 }),
      reading.then((known) => this.orchestrator.mergePlan(project, known)),
      this.store.listRunUsage(project.id),
      this.store.listOpenExplorations(project.id),
    ]);
    const agents = this.agents.agents(project.ownerId, project);
    const nextRelease = releases.find((release) => release.status !== "released");
    // Only a live run's own report: one left by an earlier dispatch says nothing about this one.
    const live = missions.filter((mission) => mission.activeRun && mission.dispatch?.runner?.progressTokenHash);
    const progress = (await Promise.all(live.map((mission) => this.store.getRunnerProgress(mission.id)))).filter(
      (report, index): report is RunnerProgress => Boolean(report && !report.end && report.dispatchId === live[index].dispatch?.runner?.dispatchId),
    );
    return {
      project,
      missions,
      openDecisions,
      resolvedDecisions,
      releases,
      nextRelease,
      readiness: nextRelease ? releaseReadiness(nextRelease, missions) : undefined,
      mergePlan,
      runs,
      summary: summarizeProject(missions, openDecisions, releases),
      agents,
      work: activeWork(missions, runs, agents, project.coordination?.running ? [project.coordination.running.runId] : []),
      github: this.githubStatus(project),
      usage: projectUsage(missions, runUsage),
      runUsage,
      openExplorations: openExplorations(explorations, (exploration) => this.orchestrator.explorations.activity({ messages: exploration.messages as Exploration["messages"], pending: exploration.pending, analysis: exploration.analysis as Exploration["analysis"], failure: exploration.failure })),
      progress,
    };
  }

  /**
   * What changed on the project since the owner last viewed its Overview (the
   * last 7 days on a first visit), newest first. The visit is recorded after
   * the changes are computed, so the next call returns only newer ones.
   */
  async changesSinceLastVisit(ownerId: string, slug: string): Promise<ProjectChange[]> {
    const project = await this.project(ownerId, slug);
    const now = this.now();
    const [visit, missions, openDecisions, releases, explorations, ideas, runUsage] = await Promise.all([
      this.store.getProjectVisit(ownerId, project.id),
      this.store.listMissions(project.id),
      this.store.listDecisions([project.id], { status: "open" }),
      this.store.listReleases(project.id),
      this.store.listOpenExplorations(project.id),
      this.store.listIdeas([project.id]),
      this.store.listRunUsage(project.id),
    ]);
    const changes = projectChanges({ slug, now, lastViewedAt: visit?.lastViewedAt, missions, openDecisions, releases, explorations, ideas, runs: runUsage });
    await this.store.saveProjectVisit({ ownerId, projectId: project.id, lastViewedAt: now });
    return changes;
  }

  async activity(ownerId: string, slug: string, limit = 40): Promise<Activity[]> {
    const project = await this.project(ownerId, slug);
    return this.store.listActivity([project.id], { limit });
  }

  /** A project's missions, by number: what the read-only missions API lists. */
  async missionList(ownerId: string, slug: string): Promise<{ project: Project; missions: Mission[] }> {
    const project = await this.project(ownerId, slug);
    const missions = await this.store.listMissions(project.id);
    return { project, missions: [...missions].sort((a, b) => a.number - b.number) };
  }

  /** One mission with its decisions, agent runs and activity, without the GitHub and runner calls `missionView` makes. */
  async missionReport(ownerId: string, slug: string, number: number): Promise<{ project: Project; mission: Mission; decisions: Decision[]; runs: AgentRun[]; activity: Activity[] }> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    const [decisions, runs, activity] = await Promise.all([
      this.store.listDecisions([project.id], { missionId: mission.id }),
      this.store.listRuns(project.id, { missionId: mission.id }),
      this.store.listActivity([project.id], { missionId: mission.id, limit: 50 }),
    ]);
    return { project, mission, decisions, runs, activity };
  }

  async missionView(ownerId: string, slug: string, number: number): Promise<MissionView> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    const [missions, decisions, runs, activity, releases, progress, mergePlan] = await Promise.all([
      this.store.listMissions(project.id),
      this.store.listDecisions([project.id], { missionId: mission.id }),
      this.store.listRuns(project.id, { missionId: mission.id }),
      this.store.listActivity([project.id], { missionId: mission.id, limit: 50 }),
      this.store.listReleases(project.id),
      mission.dispatch?.runner?.progressTokenHash ? this.store.getRunnerProgress(mission.id) : undefined,
      mission.status === "ready_to_merge" ? this.orchestrator.mergePlan(project) : undefined,
    ]);
    const agents = this.agents.agents(project.ownerId, project);
    const seats = { team: teamWithDefaults(project.team, agents) };
    const team = TEAM_ROLES.map((role) => {
      const assignment = assignmentFor(seats, role);
      return { role, label: ROLE_INFO[role].label, agent: agents.find((agent) => agent.id === assignment?.agentId), model: assignment?.model };
    });
    const developer = team.find((seat) => seat.role === "developer")?.agent?.label;
    const areas = missionAreas(mission);
    return {
      project,
      mission,
      timeline: missionTimeline(mission, developer),
      details: timelineDetails(mission, activity, runs),
      development: await this.observeDevelopment(project, mission, developer ?? "The developer"),
      progress: progress && progress.dispatchId === mission.dispatch?.runner?.dispatchId ? progress : undefined,
      decisions,
      runs,
      activity,
      dependencies: missions.filter((other) => mission.dependsOn.includes(other.id)),
      dependents: missions.filter((other) => other.dependsOn.includes(mission.id)),
      splitParts: missions
        .filter((other) => (mission.splitFrom && other.splitFrom?.id === mission.splitFrom.id) || other.splitFrom?.id === mission.id)
        .sort((a, b) => a.number - b.number),
      split: splitRelation(mission, missions),
      overlaps: missions
        .filter((other) => other.id !== mission.id && other.status !== "cancelled" && other.status !== "released")
        .filter((other) => !mission.dependsOn.includes(other.id) && !other.dependsOn.includes(mission.id))
        .map((other) => ({ mission: other, areas: overlappingAreas(areas, missionAreas(other)) }))
        .filter((entry) => entry.areas.length > 0),
      release: mission.releaseId ? releases.find((release) => release.id === mission.releaseId) : undefined,
      openReleases: releases.filter((release) => release.status !== "released"),
      team,
      usage: missionUsage(mission, runs),
      usageByRound: missionRoundUsage(mission, runs),
      mergeQueue: mergePlan && {
        step: mergePlan.steps.find((step) => step.missionId === mission.id),
        held: mergePlan.held.find((entry) => entry.missionId === mission.id),
        first: mergePlan.steps[0]?.missionId === mission.id ? undefined : mergePlan.steps[0],
      },
      ...(await this.missionUnblockPlans(project, mission, decisions)),
    };
  }

  /** The latest plan of the diagnoses of the mission's open diagnosable decisions, read only with the `unblock-plan` flag on. */
  private async missionUnblockPlans(project: Project, mission: Mission, decisions: readonly Decision[]): Promise<{ unblockPlans?: Record<string, UnblockPlanView> }> {
    const open = decisions.filter((decision) => canDiagnose(mission, decision));
    if (!unblockPlanEnabled() || open.length === 0) return {};
    const explorations = (await this.store.listExplorations(project.id)).filter((exploration) => exploration.diagnosis?.missionId === mission.id);
    const unblockPlans: Record<string, UnblockPlanView> = {};
    for (const decision of open) {
      const latest = explorations
        .filter((exploration) => exploration.diagnosis?.decisionId === decision.id)
        .flatMap((exploration) => {
          const found = latestUnblockPlan(exploration.messages);
          const at = found && exploration.messages.find((message) => message.id === found.messageId)?.at;
          return found && at ? [{ exploration, found, at }] : [];
        })
        .sort((a, b) => b.at.localeCompare(a.at))[0];
      if (latest) unblockPlans[decision.id] = unblockPlanView(latest.exploration, latest.found, { decision, mission });
    }
    return Object.keys(unblockPlans).length ? { unblockPlans } : {};
  }

  /**
   * The owner's team as the Agents screen edits it: the catalog for no project
   * in particular, independence warnings, and a default seat for any role
   * added since the team was saved.
   */
  async teamEditor(ownerId: string): Promise<{ agents: AvailableAgent[]; warnings: string[]; team: TeamAssignment[]; library: AgentArticle[]; learning?: SkillLearning; revision: number }> {
    // The store first: its reads refresh the AI connection that decides which agents exist.
    const stored = await this.ownerTeam(ownerId);
    const agents = this.agents.agents(ownerId);
    const team = teamWithDefaults(stored.team, agents);
    return { agents, warnings: independenceWarnings(team, agents), team, library: stored.library ?? [], ...(stored.learning ? { learning: stored.learning } : {}), revision: stored.revision };
  }
}
