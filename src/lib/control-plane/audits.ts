import type { PlanDesk } from "./plan-tasks";
import type { CouncilLogger } from "@/lib/council/logger";
import type { AgentCallContext, AuditFinding, AuditInput, AuditOutput } from "./agents/contracts";
import { roleDisplayName } from "./agents/catalog";
import type { AgentRuntime } from "./agents/runtime";
import { AUDIT_PRIORITIES, MISSION_SIZES, type AgentRun, type AuditPriority, type AuditRole, type AuditRun, type BacklogItem, type MissionSize, type Project, type TokenUsage } from "./domain/types";
import { readRepositoryFiles } from "./explorations";
import { isNoisePath, refinementLayout, type GitHubPort } from "./github/port";
import type { ControlStore } from "./store/store";
import { addUsage, EMPTY_USAGE, estimateCostBySize, usageOfCall, type PriceTable } from "./usage";
import { errorMessage } from "@/lib/error-message";

/**
 * The CISO's and the DPO's audits, run on demand from a project's Backlog
 * page. The auditor reads the brief, the knowledge, the repository layout and
 * the files most likely to matter for its domain (`auditFiles`), never changes
 * anything, and each finding becomes an active backlog item carrying its
 * priority, severity and acceptance criteria. A finding whose title the
 * backlog already holds (active, explored or launched) is not added again.
 * The audit runs only on the agent of the auditor's seat: when that agent
 * cannot run it, the audit fails and says why, and nothing is stored.
 */

export class AuditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditError";
  }
}

/** How many repository files an audit reads at most, and how many characters in all. */
export const AUDIT_FILES = 30;
export const AUDIT_FILE_CHARS = 300_000;

/** What each auditor's run is called while it works, and in the agent's activity. */
export const AUDIT_ACTIVITY: Record<AuditRole, string> = { ciso: "Auditing security", dpo: "Auditing legal compliance" };

/** Files every audit reads first when they exist: what the app runs on and how it is configured. */
const FOUNDATION = [/(^|\/)package\.json$/, /(^|\/)next\.config\.[cm]?[jt]s$/, /(^|\/)middleware\.[jt]s$/, /(^|\/)vercel\.json$/, /(^|\/)\.env\.example$/];

/** The paths each auditor looks for, each match adding to a file's score. */
const AUDIT_PATTERNS: Record<AuditRole, readonly RegExp[]> = {
  ciso: [
    /(^|\/)api\//,
    /(^|\/)route\.[jt]sx?$/,
    /actions?(-impl)?\.[jt]sx?$/,
    /auth|session|login|password|token|permission|guard|security|crypto|secret|credential/i,
    /webhook|upload|callback|oauth|redirect/i,
    /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/,
    /(^|\/)Dockerfile$/,
    /\.sql$|migration|schema|polic(y|ies)|supabase|prisma/i,
    /agent|prompt|tool|mcp/i,
  ],
  dpo: [
    /privacy|legal|terms|cgu|cgv|mentions|cookie|consent|gdpr|rgpd|imprint/i,
    /analytics|tracking|gtag|pixel|posthog|segment|mixpanel|plausible|sentry/i,
    /sign-?up|register|account|profile|delete|export/i,
    /newsletter|mail|resend|sendgrid|notification/i,
    /stripe|payment|checkout|billing|subscription|pricing/i,
    /openai|anthropic|llm|prompt|model/i,
    /\.sql$|migration|schema|prisma/i,
    /(^|\/)(LICENSE|LICENCE)(\.md)?$/i,
    /(^|\/)layout\.[jt]sx$|footer/i,
  ],
};

/** Tests, stories and fixtures say nothing about what the deployed app does. */
const NOT_SHIPPED = /(\.|_)(test|spec|stories)\.[^/]+$|(^|\/)(__tests__|__mocks__|fixtures?|e2e)\//i;

/**
 * The files the auditor reads, best first, at most `limit`: the foundation
 * files, then those matching the most of the auditor's patterns, shorter paths
 * first on a tie. Noise, tests and directories are never chosen.
 */
export function auditFiles(role: AuditRole, files: readonly string[], limit = AUDIT_FILES): string[] {
  const scored: Array<{ path: string; score: number }> = [];
  for (const path of files) {
    if (path.endsWith("/") || isNoisePath(path) || NOT_SHIPPED.test(path)) continue;
    const foundation = FOUNDATION.some((pattern) => pattern.test(path));
    const score = (foundation ? 100 : 0) + AUDIT_PATTERNS[role].filter((pattern) => pattern.test(path)).length;
    if (score > 0) scored.push({ path, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path))
    .slice(0, Math.max(0, limit))
    .map(({ path }) => path);
}

function titleKey(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

/** How many findings of each priority. */
export function countByPriority(findings: readonly Pick<AuditFinding, "priority">[]): Record<AuditPriority, number> {
  const counts = Object.fromEntries(AUDIT_PRIORITIES.map((priority) => [priority, 0])) as Record<AuditPriority, number>;
  for (const finding of findings) counts[finding.priority] += 1;
  return counts;
}

/**
 * The backlog items an audit's findings become: one active item per finding,
 * except those whose title is already taken by an item that is not obsolete
 * (or by an earlier finding of the same audit). Files the repository does not
 * have are dropped.
 */
export function auditBacklogItems(
  output: AuditOutput,
  context: { role: AuditRole; auditId: string; projectId: string; existing: readonly BacklogItem[]; repositoryFiles?: ReadonlySet<string>; costs: Record<MissionSize, { costUsd: number; defaultEstimate: boolean }>; newId: () => string; now: string },
): { items: BacklogItem[]; duplicates: number } {
  const taken = new Set(context.existing.filter((item) => item.status !== "obsolete").map((item) => titleKey(item.title)));
  const items: BacklogItem[] = [];
  let duplicates = 0;
  for (const finding of output.findings) {
    const key = titleKey(finding.title);
    if (taken.has(key)) {
      duplicates += 1;
      continue;
    }
    taken.add(key);
    const size: MissionSize = (MISSION_SIZES as readonly string[]).includes(finding.size) ? finding.size : "medium";
    const estimate = context.costs[size];
    items.push({
      id: context.newId(),
      projectId: context.projectId,
      title: finding.title,
      summary: finding.summary,
      size,
      files: context.repositoryFiles ? finding.files.filter((path) => context.repositoryFiles!.has(path)) : finding.files,
      priority: finding.priority,
      estimatedCostUsd: estimate.costUsd,
      defaultEstimate: estimate.defaultEstimate,
      audit: {
        role: context.role,
        auditId: context.auditId,
        priority: finding.priority,
        severity: finding.severity,
        confidence: finding.confidence,
        area: finding.area,
        reference: finding.reference,
        recommendation: finding.recommendation,
        acceptanceCriteria: finding.acceptanceCriteria,
      },
      status: "active",
      createdAt: context.now,
      updatedAt: context.now,
    });
  }
  return { items, duplicates };
}

export interface AuditDeskOptions {
  /** The missions' model calls on the owner's Claude plan. */
  plan: PlanDesk;
  store: ControlStore;
  agents: AgentRuntime;
  github: (project: Project) => GitHubPort | undefined;
  now: () => string;
  newId: () => string;
  prices: PriceTable;
  logger?: CouncilLogger;
}

export class AuditDesk {
  constructor(private readonly options: AuditDeskOptions) {}

  /** The auditor's latest stored audit of the project, if it ever ran. */
  async latest(project: Pick<Project, "id">, role: AuditRole): Promise<AuditRun | undefined> {
    return (await this.options.store.listAuditRuns(project.id, { role, limit: 1 }))[0];
  }

  /** Runs the audit, stores it and adds its findings to the backlog; throws `AuditError` when it cannot run or its output is rejected. */
  async run(project: Project, role: AuditRole): Promise<AuditRun> {
    const { store } = this.options;
    const label = roleDisplayName(role);
    const resolution = this.options.agents.resolve(project, role);
    if (!resolution.ok) throw new AuditError(`${label} cannot run: ${resolution.reason}`);
    const audit = role === "ciso" ? resolution.provider.auditSecurity : resolution.provider.auditCompliance;
    if (typeof audit !== "function") throw new AuditError(`${resolution.agent.label} cannot audit as ${label}`);

    const github = this.options.github(project);
    const reading = await this.read(project, role, github);
    const before = await store.listBacklogItems(project.id);
    const input: AuditInput = {
      repositoryPaths: reading.paths,
      files: reading.files,
      backlogTitles: before.filter((item) => item.status !== "obsolete").map((item) => item.title),
      ...(role === "dpo" && project.businessContext ? { businessContext: project.businessContext } : {}),
    };

    const run: AgentRun = {
      id: this.options.newId(),
      projectId: project.id,
      role,
      agentId: resolution.agent.id,
      model: resolution.model,
      status: "running",
      activity: AUDIT_ACTIVITY[role],
      startedAt: this.options.plan.startedAt() ?? this.options.now(),
    };
    await store.saveRun(run);
    let usage: TokenUsage | undefined;
    const onUsage: NonNullable<AgentCallContext["onUsage"]> = (call) => {
      usage = addUsage(usage ?? EMPTY_USAGE, usageOfCall(call, this.options.prices));
    };
    try {
      const output = await audit.call(resolution.provider, { project, assignment: resolution.assignment, model: resolution.model, github, onUsage }, input);
      if (!output.summary?.trim()) throw new AuditError("The audit gave no summary");
      const [missions, runs] = await Promise.all([store.listMissions(project.id), store.listRunUsage(project.id)]);
      const costs = estimateCostBySize(missions, runs);
      // The call can be long: the findings are matched against the backlog as it is now, and written only if no title was taken meanwhile.
      let written: { items: BacklogItem[]; duplicates: number } | undefined;
      for (let attempt = 0; attempt < 2 && !written; attempt += 1) {
        const now = this.options.now();
        const candidate = auditBacklogItems(output, { role, auditId: run.id, projectId: project.id, existing: await store.listBacklogItems(project.id), repositoryFiles: reading.repositoryFiles, costs, newId: this.options.newId, now });
        if (candidate.items.length === 0 || (await store.applyBacklogReconciliation(project.id, [], candidate.items))) written = candidate;
      }
      if (!written) throw new AuditError("The backlog changed while the findings were being added: nothing was added, run the audit again");
      const stored: AuditRun = {
        id: run.id,
        projectId: project.id,
        role,
        agentId: resolution.agent.id,
        ...(resolution.model ? { model: resolution.model } : {}),
        verdict: output.verdict,
        summary: output.summary.trim(),
        humanDecisions: output.humanDecisions,
        findings: countByPriority(output.findings),
        createdItemIds: written.items.map((item) => item.id),
        duplicates: written.duplicates,
        filesRead: reading.files.map((file) => file.path),
        createdAt: this.options.now(),
      };
      await store.saveAuditRun(stored);
      const added = `${written.items.length} backlog item${written.items.length === 1 ? "" : "s"} added`;
      await store.saveRun({ ...run, status: "succeeded", summary: written.duplicates ? `${added}, ${written.duplicates} already there` : added, usage, finishedAt: this.options.now() });
      return stored;
    } catch (error) {
      const message = errorMessage(error);
      this.options.logger?.log("warn", "control.audit_failed", { projectId: project.id, role, message });
      await store.saveRun({ ...run, status: "failed", error: message, usage, finishedAt: this.options.now() });
      throw error instanceof AuditError ? error : new AuditError(`${resolution.agent.label}: ${message}`);
    }
  }

  /** The layout and the files the auditor reads; without a reachable repository it audits the brief and knowledge alone, and says so. */
  private async read(project: Project, role: AuditRole, github: GitHubPort | undefined): Promise<{ paths: string[]; files: Awaited<ReturnType<typeof readRepositoryFiles>>; repositoryFiles?: ReadonlySet<string> }> {
    if (!github || !project.repository) return { paths: [], files: [] };
    const ref = project.repository.defaultBranch;
    try {
      const tree = await github.listPaths(ref);
      const layout = refinementLayout(tree.files);
      const files = await readRepositoryFiles(github, ref, auditFiles(role, tree.files), [], { chars: AUDIT_FILE_CHARS, files: AUDIT_FILES });
      return { paths: layout.paths.length ? layout.paths : tree.paths, files, repositoryFiles: new Set(tree.files) };
    } catch (error) {
      this.options.logger?.log("warn", "control.audit_reading_failed", { projectId: project.id, role, message: errorMessage(error) });
      return { paths: [], files: [] };
    }
  }
}
