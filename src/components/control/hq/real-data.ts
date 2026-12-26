import type { WorkflowColumn } from "@/lib/control-plane/control-center";
import type { Activity, ActivityActor, ActivityTone, AgentRole } from "@/lib/control-plane/domain/types";
import type { WorkflowItem as ActiveWorkItem } from "@/lib/control-plane/workflows";
import { homeSeat, HQ_ROLES, isHqRole, pairingSeat, standSeat, type HqRole } from "./config";
import { idleDirective, type AgentDirective, type JournalEntry, type WorkRef } from "./world";

/**
 * Real mode: what Kairen's own data says each agent is doing, as directives
 * for the world. Only real signals move an agent; an agent without one stays
 * at home, idle, marked as unknown. Nothing here invents activity.
 */

/** A mission on the board or an open exploration, as HQ reads it. */
export interface HqItem {
  /** `mission:<id>` or `exploration:<id>`. */
  key: string;
  kind: "mission" | "exploration";
  number: number;
  title: string;
  projectName: string;
  /** Who makes the next move. */
  role: AgentRole;
  /** An agent is on it now, it waits (on a human, a run, another agent), or it is blocked. */
  status: "working" | "waiting" | "blocked";
  /** What it waits for or why it is blocked. */
  note?: string;
  pullRequest?: { number: number; url: string };
  href: string;
}

/** The missions on the board and the open explorations, as HQ items. */
export function hqItems(board: readonly WorkflowColumn[], active: readonly ActiveWorkItem[]): HqItem[] {
  const missions = board.flatMap((column) =>
    column.items.map<HqItem>((item) => ({
      key: `mission:${item.missionId}`,
      kind: "mission",
      number: item.number,
      title: item.title,
      projectName: item.projectName,
      role: item.role,
      status: item.working ? "working" : item.status === "blocked" ? "blocked" : "waiting",
      note: item.note,
      pullRequest: item.pullRequest,
      href: `/projects/${item.projectSlug}/missions/${item.number}`,
    })),
  );
  const explorations = active
    .filter((item) => item.type === "exploration")
    .map<HqItem>((item) => ({
      key: item.key,
      kind: "exploration",
      number: item.number,
      title: item.title,
      projectName: item.projectName,
      role: "explorer",
      status: item.attention?.reason === "exploration_failed" ? "blocked" : item.status === "exploring" ? "working" : "waiting",
      note: item.attention?.message || item.nextStep || undefined,
      href: item.href,
    }));
  return [...missions, ...explorations];
}

/** An entry of Kairen's activity feed, as HQ reads it. */
export interface HqActivity {
  id: string;
  at: string;
  actor: ActivityActor;
  message: string;
  tone: ActivityTone;
  projectName: string;
  href?: string;
}

export function hqActivity(activity: ReadonlyArray<Activity & { projectName: string; projectSlug: string }>): HqActivity[] {
  return activity.map((entry) => ({
    id: entry.id,
    at: entry.at,
    actor: entry.actor,
    message: entry.message,
    tone: entry.tone,
    projectName: entry.projectName,
    href:
      entry.missionNumber !== undefined && entry.projectSlug
        ? `/projects/${entry.projectSlug}/missions/${entry.missionNumber}`
        : entry.explorationNumber !== undefined && entry.projectSlug
          ? `/projects/${entry.projectSlug}/explore/${entry.explorationNumber}`
          : undefined,
  }));
}

function workRef(item: HqItem): WorkRef {
  return { kind: item.kind, label: `#${item.number}`, title: item.title, projectName: item.projectName, href: item.href, pullRequest: item.pullRequest };
}

/** The verb for an agent working on an item. */
function doing(role: HqRole, item: HqItem): string {
  if (item.kind === "exploration") return `Exploring #${item.number} ${item.title}`;
  if (role === "code_review" && item.pullRequest) return `Reviewing PR #${item.pullRequest.number} for #${item.number} ${item.title}`;
  if (role === "qa") return `Testing #${item.number} ${item.title}`;
  if (role === "merge") return `Merging #${item.number} ${item.title}`;
  if (role === "release_manager") return `Releasing #${item.number} ${item.title}`;
  return `Working on #${item.number} ${item.title}`;
}

/**
 * Each agent's directive from the items it holds: working at home while one
 * of its items is worked on, standing at home when blocked, sitting idle at
 * home while its items wait, at home as unknown with none. A Code Reviewer
 * reviewing a pull request pairs with the Developer who wrote it, when the
 * Developer has nothing of its own under way.
 */
export function realDirectives(items: readonly HqItem[]): Record<HqRole, AgentDirective> {
  const byRole = new Map<HqRole, HqItem[]>(HQ_ROLES.map((role) => [role, []]));
  for (const item of items) if (isHqRole(item.role)) byRole.get(item.role)!.push(item);

  const directives = {} as Record<HqRole, AgentDirective>;
  for (const role of HQ_ROLES) {
    const held = byRole.get(role)!;
    const working = held.find((item) => item.status === "working");
    const blocked = held.find((item) => item.status === "blocked");
    const waiting = held.find((item) => item.status === "waiting");
    const base = { role, collaborators: [] as HqRole[], known: true, source: "real" as const };
    if (working) directives[role] = { ...base, state: "working", seat: homeSeat(role).id, activity: doing(role, working), work: workRef(working) };
    else if (blocked) {
      const reason = blocked.note ?? "Blocked";
      directives[role] = { ...base, state: "blocked", seat: standSeat(role).id, activity: `Blocked on #${blocked.number}: ${reason}`, work: workRef(blocked), reason };
    } else if (waiting) directives[role] = { ...base, state: "idle", seat: homeSeat(role).id, activity: `Waiting on #${waiting.number}${waiting.note ? `: ${waiting.note}` : ""}`, work: workRef(waiting) };
    else directives[role] = idleDirective(role, "real", "Nothing assigned right now");
  }

  // A pull request under review: its author (the Developer) comes over to pair, if free.
  const review = directives.code_review;
  const pairing = pairingSeat("code_review");
  if (review.state === "working" && review.work?.pullRequest && pairing && directives.developer.state !== "working" && directives.developer.state !== "blocked") {
    const pr = review.work.pullRequest;
    directives.code_review = { ...review, state: "collaborating", collaborators: ["developer"] };
    directives.developer = {
      ...directives.developer,
      state: "collaborating",
      seat: pairing.id,
      activity: `Pairing with the Code Reviewer on PR #${pr.number}`,
      work: review.work,
      collaborators: ["code_review"],
      known: true,
    };
  }
  return directives;
}

/** The agents with a success in the feed after `since` (ms): each celebrates once. */
export function realCelebrations(activity: readonly HqActivity[], since: number): HqRole[] {
  const roles = new Set<HqRole>();
  for (const entry of activity) if (entry.tone === "success" && isHqRole(entry.actor) && Date.parse(entry.at) > since) roles.add(entry.actor);
  return [...roles];
}

/** Whether real data says anything at all: Real mode is the default once it does. */
export function hasRealData(items: readonly HqItem[], activity: readonly HqActivity[]): boolean {
  return items.length > 0 || activity.length > 0;
}

/** The feed as journal lines, newest first; never marked simulated. */
export function realJournal(activity: readonly HqActivity[], actorLabel: (actor: ActivityActor) => string): JournalEntry[] {
  return activity
    .map<JournalEntry>((entry) => ({
      id: `real:${entry.id}`,
      at: Date.parse(entry.at),
      role: isHqRole(entry.actor) ? entry.actor : undefined,
      actor: actorLabel(entry.actor),
      text: entry.projectName ? `${entry.message} · ${entry.projectName}` : entry.message,
      tone: entry.tone,
      simulated: false,
      href: entry.href,
    }))
    .sort((a, b) => b.at - a.at);
}
