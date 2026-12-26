/**
 * A bounded, owner-wide friction digest for the Product Owner's prompt: where
 * the owner's projects lost time over the last `FRICTION_WINDOW_DAYS` days.
 * Pure: the same inputs and the same `now` give the same digest. Loading the
 * data is the caller's job; deleted projects and their data are ignored.
 */
import type { AgentRun, Decision, DecisionKind, Exploration, Idea, Mission, MissionMode, Project, UsageEvent } from "./domain/types";

export const FRICTION_WINDOW_DAYS = 30;
/** A mission sent back to its developer at least this many times is reported. */
export const FRICTION_MIN_SEND_BACKS = 2;
/** A decision open longer than this many days is reported. */
export const FRICTION_DECISION_OPEN_DAYS = 3;
/** A saved idea untouched for this many days is dormant. */
export const FRICTION_IDEA_DORMANT_DAYS = 14;
/** The least occurrences before an agent failure, a conflict or a failing action recurs. */
export const FRICTION_MIN_RECURRENCES = 2;
/** The least calls, and the average duration in ms, for an action to be slow. */
export const FRICTION_SLOW_MIN_CALLS = 3;
export const FRICTION_SLOW_AVERAGE_MS = 2_000;
/** Entries kept per category, the worst first. */
export const FRICTION_TOP_N = 5;
/** The rendered digest never exceeds this many characters (below `DOCUMENTATION_REVIEW_PROMPT_CHARS`). */
export const FRICTION_DIGEST_MAX_CHARS = 12_000;

const DAY_MS = 86_400_000;
const TRUNCATION_MARK = "\n… (digest truncated)";

export interface FrictionDigestInput {
  /** The owner's projects still existing; anything about another project is ignored. */
  projects: Array<Pick<Project, "id" | "name">>;
  missions: Array<Pick<Mission, "id" | "projectId" | "number" | "title" | "corrections" | "track" | "request" | "updatedAt">>;
  decisions: Array<Pick<Decision, "id" | "projectId" | "missionId" | "kind" | "status" | "createdAt">>;
  explorations: Array<Pick<Exploration, "id" | "projectId" | "number" | "title" | "status" | "failure" | "originalDraft" | "mission" | "updatedAt">>;
  ideas: Array<Pick<Idea, "id" | "projectId" | "title" | "status" | "createdAt" | "updatedAt">>;
  agentRuns: Array<Pick<AgentRun, "id" | "projectId" | "role" | "status" | "startedAt">>;
  usageEvents: Array<Pick<UsageEvent, "id" | "projectId" | "action" | "outcome" | "durationMs" | "createdAt">>;
  now: Date;
}

export interface FrictionDigest {
  empty: boolean;
  windowDays: number;
  sentBackMissions: Array<{ project: string; number: number; title: string; sendBacks: number }>;
  longOpenDecisions: Array<{ kind: DecisionKind; count: number; oldestDays: number }>;
  explorationsAbandoned: Array<{ project: string; number: number; title: string; reason: "archived" | "failed" }>;
  dormantIdeas: Array<{ project: string; title: string; idleDays: number }>;
  contradictedModes: Array<{ project: string; explorationNumber: number; recommended: MissionMode; actual: MissionMode }>;
  draftGaps: { converted: number; edited: number };
  agentFailures: Array<{ project: string; missionNumber?: number; count: number }>;
  failedRunsByRole: Array<{ role: string; count: number }>;
  revisionConflicts: Array<{ action: string; count: number }>;
  failingActions: Array<{ action: string; field?: string; count: number }>;
  slowActions: Array<{ action: string; calls: number; averageMs: number; maxMs: number }>;
  /** The digest as prompt text, at most `FRICTION_DIGEST_MAX_CHARS` characters; empty when `empty`. */
  text: string;
}

function top<T>(entries: T[], rank: (entry: T) => number, tiebreak: (entry: T) => string): T[] {
  return [...entries].sort((a, b) => rank(b) - rank(a) || tiebreak(a).localeCompare(tiebreak(b))).slice(0, FRICTION_TOP_N);
}

function countBy<T>(items: T[], key: (item: T) => string): Map<string, { item: T; count: number }> {
  const counts = new Map<string, { item: T; count: number }>();
  for (const item of items) {
    const k = key(item);
    const entry = counts.get(k);
    if (entry) entry.count += 1;
    else counts.set(k, { item, count: 1 });
  }
  return counts;
}

function modeOf(mission: { track?: "autopilot" | "pair" }): MissionMode {
  return mission.track ?? "guided";
}

export function buildFrictionDigest(input: FrictionDigestInput): FrictionDigest {
  const nowMs = input.now.getTime();
  const windowStart = nowMs - FRICTION_WINDOW_DAYS * DAY_MS;
  const inWindow = (iso: string): boolean => {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) && ms >= windowStart && ms <= nowMs;
  };
  const names = new Map(input.projects.map((project) => [project.id, project.name]));
  const live = <T extends { projectId: string }>(items: T[]): T[] => items.filter((item) => names.has(item.projectId));
  const nameOf = (projectId: string): string => names.get(projectId) ?? projectId;

  const missions = live(input.missions).filter((mission) => inWindow(mission.updatedAt));
  const missionById = new Map(live(input.missions).map((mission) => [mission.id, mission]));
  const decisions = live(input.decisions).filter((decision) => inWindow(decision.createdAt));
  const explorations = live(input.explorations).filter((exploration) => inWindow(exploration.updatedAt));
  const ideas = live(input.ideas).filter((idea) => inWindow(idea.createdAt));
  const runs = live(input.agentRuns).filter((run) => inWindow(run.startedAt));
  // An event with no project is the owner's own (the project list, a new project): kept.
  const events = input.usageEvents.filter((event) => inWindow(event.createdAt) && (event.projectId === undefined || names.has(event.projectId)));

  const sentBackMissions = top(
    missions.filter((mission) => mission.corrections >= FRICTION_MIN_SEND_BACKS).map((mission) => ({ project: nameOf(mission.projectId), number: mission.number, title: mission.title, sendBacks: mission.corrections })),
    (entry) => entry.sendBacks,
    (entry) => `${entry.project}#${entry.number}`,
  );

  const longOpen = decisions.filter((decision) => decision.status === "open" && nowMs - Date.parse(decision.createdAt) > FRICTION_DECISION_OPEN_DAYS * DAY_MS);
  const longOpenDecisions = top(
    [...countBy(longOpen, (decision) => decision.kind).values()].map(({ item, count }) => ({
      kind: item.kind,
      count,
      oldestDays: Math.floor((nowMs - Math.min(...longOpen.filter((decision) => decision.kind === item.kind).map((decision) => Date.parse(decision.createdAt)))) / DAY_MS),
    })),
    (entry) => entry.count,
    (entry) => entry.kind,
  );

  const explorationsAbandoned = top(
    explorations.flatMap((exploration) => {
      const reason = exploration.failure ? ("failed" as const) : exploration.status === "archived" && !exploration.mission ? ("archived" as const) : undefined;
      return reason ? [{ project: nameOf(exploration.projectId), number: exploration.number, title: exploration.title, reason }] : [];
    }),
    (entry) => (entry.reason === "failed" ? 1 : 0),
    (entry) => `${entry.project}#${String(entry.number).padStart(8, "0")}`,
  );

  const dormantIdeas = top(
    ideas
      .filter((idea) => idea.status === "saved" && nowMs - Date.parse(idea.updatedAt) > FRICTION_IDEA_DORMANT_DAYS * DAY_MS)
      .map((idea) => ({ project: nameOf(idea.projectId), title: idea.title, idleDays: Math.floor((nowMs - Date.parse(idea.updatedAt)) / DAY_MS) })),
    (entry) => entry.idleDays,
    (entry) => `${entry.project}/${entry.title}`,
  );

  const contradictedModes: FrictionDigest["contradictedModes"] = [];
  let converted = 0;
  let edited = 0;
  for (const exploration of explorations) {
    const mission = exploration.mission ? missionById.get(exploration.mission.id) : undefined;
    if (!mission || !exploration.originalDraft) continue;
    converted += 1;
    if (exploration.originalDraft.request !== mission.request) edited += 1;
    const recommended = exploration.originalDraft.recommendedMode;
    if (recommended && recommended !== modeOf(mission)) {
      contradictedModes.push({ project: nameOf(exploration.projectId), explorationNumber: exploration.number, recommended, actual: modeOf(mission) });
    }
  }

  const failureDecisions = decisions.filter((decision) => decision.kind === "agent_failure");
  const agentFailures = top(
    [...countBy(failureDecisions, (decision) => `${decision.projectId}/${decision.missionId ?? ""}`).values()]
      .filter(({ count }) => count >= FRICTION_MIN_RECURRENCES)
      .map(({ item, count }) => {
        const number = item.missionId ? missionById.get(item.missionId)?.number : undefined;
        return { project: nameOf(item.projectId), ...(number === undefined ? {} : { missionNumber: number }), count };
      }),
    (entry) => entry.count,
    (entry) => `${entry.project}#${String(entry.missionNumber ?? 0).padStart(8, "0")}`,
  );
  const failedRunsByRole = top(
    [...countBy(runs.filter((run) => run.status === "failed"), (run) => run.role).values()].filter(({ count }) => count >= FRICTION_MIN_RECURRENCES).map(({ item, count }) => ({ role: item.role, count })),
    (entry) => entry.count,
    (entry) => entry.role,
  );

  const revisionConflicts = top(
    [...countBy(events.filter((event) => event.outcome.status === "error" && event.outcome.kind === "revision_conflict"), (event) => event.action).values()]
      .filter(({ count }) => count >= FRICTION_MIN_RECURRENCES)
      .map(({ item, count }) => ({ action: item.action, count })),
    (entry) => entry.count,
    (entry) => entry.action,
  );

  const failingActions = top(
    [
      ...countBy(
        events.filter((event) => event.outcome.status === "error"),
        (event) => `${event.action}\u0000${event.outcome.status === "error" && event.outcome.kind === "validation" ? (event.outcome.field ?? "") : ""}`,
      ).values(),
    ]
      .filter(({ count }) => count >= FRICTION_MIN_RECURRENCES)
      .map(({ item, count }) => {
        const field = item.outcome.status === "error" && item.outcome.kind === "validation" ? item.outcome.field : undefined;
        return { action: item.action, ...(field ? { field } : {}), count };
      }),
    (entry) => entry.count,
    (entry) => `${entry.action}.${entry.field ?? ""}`,
  );

  const byAction = new Map<string, number[]>();
  for (const event of events) byAction.set(event.action, [...(byAction.get(event.action) ?? []), event.durationMs]);
  const slowActions = top(
    [...byAction.entries()]
      .filter(([, durations]) => durations.length >= FRICTION_SLOW_MIN_CALLS)
      .map(([action, durations]) => ({ action, calls: durations.length, averageMs: Math.round(durations.reduce((sum, ms) => sum + ms, 0) / durations.length), maxMs: Math.max(...durations) }))
      .filter((entry) => entry.averageMs >= FRICTION_SLOW_AVERAGE_MS),
    (entry) => entry.averageMs,
    (entry) => entry.action,
  );

  const digest: Omit<FrictionDigest, "text" | "empty"> = {
    windowDays: FRICTION_WINDOW_DAYS,
    sentBackMissions,
    longOpenDecisions,
    explorationsAbandoned,
    dormantIdeas,
    contradictedModes: top(contradictedModes, () => 0, (entry) => `${entry.project}#${String(entry.explorationNumber).padStart(8, "0")}`),
    draftGaps: { converted, edited },
    agentFailures,
    failedRunsByRole,
    revisionConflicts,
    failingActions,
    slowActions,
  };
  const empty =
    sentBackMissions.length + longOpenDecisions.length + explorationsAbandoned.length + dormantIdeas.length + digest.contradictedModes.length + edited + agentFailures.length + failedRunsByRole.length + revisionConflicts.length + failingActions.length + slowActions.length === 0;
  return { ...digest, empty, text: empty ? "" : renderFrictionDigest(digest) };
}

const clip = (value: string, max = 80): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

function renderFrictionDigest(digest: Omit<FrictionDigest, "text" | "empty">): string {
  const lines: string[] = [`Friction over the last ${digest.windowDays} days, across the owner's projects:`];
  const section = (title: string, rows: string[]): void => {
    if (rows.length > 0) lines.push("", `${title}:`, ...rows.map((row) => `- ${row}`));
  };
  section("Missions sent back several times", digest.sentBackMissions.map((m) => `${clip(m.project)} #${m.number} "${clip(m.title)}": ${m.sendBacks} send-backs`));
  section("Decisions open for long, by kind", digest.longOpenDecisions.map((d) => `${d.kind}: ${d.count} open, oldest ${d.oldestDays} days`));
  section("Explorations abandoned or failed", digest.explorationsAbandoned.map((e) => `${clip(e.project)} exploration #${e.number} "${clip(e.title)}": ${e.reason}`));
  section("Dormant ideas", digest.dormantIdeas.map((i) => `${clip(i.project)} "${clip(i.title)}": untouched for ${i.idleDays} days`));
  section("Recommended modes the owner contradicted", digest.contradictedModes.map((m) => `${clip(m.project)} exploration #${m.explorationNumber}: recommended ${m.recommended}, chose ${m.actual}`));
  if (digest.draftGaps.edited > 0) section("Explorer drafts", [`${digest.draftGaps.edited} of ${digest.draftGaps.converted} converted drafts were edited before conversion`]);
  section("Recurring agent_failure", digest.agentFailures.map((f) => `${clip(f.project)}${f.missionNumber === undefined ? "" : ` #${f.missionNumber}`}: ${f.count} failures`));
  section("Failed agent runs by role", digest.failedRunsByRole.map((r) => `${r.role}: ${r.count} failed runs`));
  section("Revision conflicts", digest.revisionConflicts.map((c) => `${clip(c.action)}: ${c.count}`));
  section("Frequently failing actions", digest.failingActions.map((a) => `${clip(a.action)}${a.field ? ` (field ${clip(a.field, 40)})` : ""}: ${a.count} errors`));
  section("Slow actions", digest.slowActions.map((a) => `${clip(a.action)}: avg ${a.averageMs} ms, max ${a.maxMs} ms over ${a.calls} calls`));
  const text = lines.join("\n");
  return text.length > FRICTION_DIGEST_MAX_CHARS ? `${text.slice(0, FRICTION_DIGEST_MAX_CHARS - TRUNCATION_MARK.length)}${TRUNCATION_MARK}` : text;
}
