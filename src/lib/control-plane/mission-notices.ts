import { mergesAutomatically } from "./autopilot";
import { isIntegrated, STATUS_LABELS } from "./domain/mission-machine";
import type { HeldEntry, MergeStep } from "./domain/merge-planner";
import type { AgentRole, ISODateTime, Mission, MissionStatus, Project, PullRequestRef, Release } from "./domain/types";

/**
 * The banners at the top of the Mission screen. At each step where the
 * mission waits on someone, or came back to an earlier step, they say who
 * has it now, why, and what happens next: a pull request GitHub shows as
 * mergeable can still be with the developer, because Kairen's validation
 * sent it back. Pure, from the mission's state; the decisions waiting for
 * you have their own cards and are not repeated here, nor is the developer
 * at work (the "Right now" card).
 */

export type MissionNoticeTone = "warning" | "info" | "success" | "neutral";

export type MissionNoticeId = "waiting_to_start" | "correction" | "base_red" | "conflict" | "revalidating" | "merge" | "merged_early" | "merged" | "cancelled";

export interface MissionNotice {
  id: MissionNoticeId;
  tone: MissionNoticeTone;
  title: string;
  body?: string;
  /** Since when: shown beside the title. */
  at?: ISODateTime;
  /** What the developer was sent back to fix; `open` shows the list, otherwise it is a click away. */
  asked?: { label: string; items: string[]; open: boolean };
  /** Where to go next, inside Kairen. */
  link?: { label: string; href: string };
  /** The agent role that has the mission at this step, named in the title or the body: its small portrait goes before that text. */
  mention?: { role: AgentRole; in: "title" | "body" };
}

/** The mission's place in the merge queue, while it is ready to merge. */
export interface MissionMergeQueue {
  step?: Pick<MergeStep, "position" | "kind" | "after">;
  held?: Pick<HeldEntry, "message" | "blockedBy">;
  /** The pull request that merges first, when this one is not first. */
  first?: Pick<MergeStep, "prNumber" | "missionNumber">;
}

export interface MissionNoticeInput {
  mission: Mission;
  project: Pick<Project, "slug" | "settings" | "repository">;
  developerLabel: string;
  mergeQueue?: MissionMergeQueue;
  release?: Pick<Release, "version" | "status">;
}

/** Who sent the mission back to its developer, with what: the verdict that failed last. */
export interface SendBack {
  by: "ci" | "qa" | "review";
  at: ISODateTime;
  findings: string[];
  /** Code review's major concern, which you chose to send back. */
  concern?: string;
}

export function lastSendBack(mission: Pick<Mission, "qa" | "review">): SendBack | undefined {
  const candidates: SendBack[] = [];
  // Kairen records a failing CI as a QA verdict of its own ("kairen" is never a QA agent).
  if (mission.qa?.verdict === "fail") candidates.push({ by: mission.qa.agentId === "kairen" ? "ci" : "qa", at: mission.qa.at, findings: mission.qa.findings });
  const review = mission.review;
  if (review && (review.verdict === "changes_requested" || review.majorConcern)) candidates.push({ by: "review", at: review.at, findings: review.findings, concern: review.majorConcern });
  return candidates.sort((a, b) => a.at.localeCompare(b.at)).at(-1);
}

/** Why a mission in development came back to its developer, from the transition that sent it back. */
export interface SentBackReason {
  by: "ci" | "qa" | "review" | "conflict" | "closed";
  /** What that source says, e.g. "Code review asked for 2 changes on PR #554". */
  headline: string;
  at: ISODateTime;
  /** What the developer is asked to fix this round. */
  asked: string[];
  round: number;
}

const SENT_BACK_EVENTS = ["qa_failed", "ci_failed", "changes_requested", "merge_conflict", "restart_development"] as const;

/** Undefined unless the mission is in development after a send-back (not on its first pass). */
export function sentBackReason(mission: Mission): SentBackReason | undefined {
  if (mission.status !== "in_progress") return undefined;
  const change = [...mission.history].reverse().find((entry) => entry.to === "in_progress" && entry.from !== "ready");
  const event = change?.event;
  if (!change || !event || !(SENT_BACK_EVENTS as readonly string[]).includes(event)) return undefined;
  const pr = mission.pullRequest;
  const source = lastSendBack(mission);
  const by: SentBackReason["by"] =
    event === "merge_conflict" ? "conflict" : event === "restart_development" ? "closed" : event === "ci_failed" ? "ci" : event === "qa_failed" ? "qa" : "review";
  const count = source?.findings.length || 1;
  const headline =
    by === "conflict"
      ? `${pr ? `PR #${pr.number}` : "The pull request"} conflicts with ${mission.conflict?.baseBranch ?? "the base branch"}`
      : by === "closed"
        ? "The pull request was closed without being merged"
        : by === "ci"
          ? `CI failed${pr ? ` on PR #${pr.number}` : ""}`
          : by === "qa"
            ? `QA found ${plural(count, "blocking problem")}${pr ? ` on PR #${pr.number}` : ""}`
            : source?.concern
              ? `Code review raised a major concern${pr ? ` on PR #${pr.number}` : ""}, and you sent it back`
              : `Code review asked for ${plural(count, "change")}${pr ? ` on PR #${pr.number}` : ""}`;
  const asked = by === "conflict" || by === "closed" ? [] : askedThisRound(mission);
  return { by, headline, at: change.at, asked: asked.length ? asked : (source?.findings ?? []), round: mission.corrections };
}

/** What the current correction round asks: with its hand-over once handed over, on the mission until then. */
function askedThisRound(mission: Mission): string[] {
  const dispatch = mission.dispatch;
  if (dispatch && dispatch.round === mission.corrections && dispatch.feedback?.length) return dispatch.feedback;
  return mission.feedback;
}

function lastEntered(mission: Mission, status: MissionStatus): { at: ISODateTime; from: MissionStatus | null; reason: string } | undefined {
  return [...mission.history].reverse().find((change) => change.to === status);
}

/** Where a mission merged on GitHub directly still was in Kairen. */
const MERGED_WHILE: Partial<Record<MissionStatus, string>> = { in_progress: "still in development", testing: "still in QA", review: "still in code review" };

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function openPullRequest(mission: Mission): PullRequestRef | undefined {
  return mission.pullRequest?.state === "open" ? mission.pullRequest : undefined;
}

function waitingToStart(input: MissionNoticeInput): MissionNotice | undefined {
  const { mission, project } = input;
  const waiting = mission.waiting;
  if (mission.status !== "ready" || !waiting) return undefined;
  const body =
    waiting.reason === "dependency"
      ? "Kairen starts it on its own once they are merged."
      : waiting.reason === "conflict"
        ? "Kairen starts it once that mission is merged, so that two missions never change the same files at the same time."
        : waiting.reason === "capacity"
          ? `The project develops at most ${project.settings.maxParallelDevelopment} missions at a time: Kairen starts this one when one of them is done.`
          : undefined;
  if (!body) return undefined;
  return { id: "waiting_to_start", tone: "neutral", title: waiting.message, body };
}

function conflict(input: MissionNoticeInput): MissionNotice | undefined {
  const { mission, developerLabel } = input;
  const record = mission.conflict;
  if (!record) return undefined;
  const pr = mission.pullRequest;
  return {
    id: "conflict",
    tone: "warning",
    title: `${pr ? `PR #${pr.number}` : "The pull request"} conflicts with ${record.baseBranch}${record.causedBy.length ? ` after #${record.causedBy.join(", #")} merged` : ""}`,
    body: `Sent back to ${developerLabel} to resolve${record.files.length ? ` (${record.files.join(", ")})` : ""}. Kairen revalidates it with QA and review before it goes back into the merge queue.`,
    at: record.detectedAt,
    mention: { role: "developer", in: "body" },
  };
}

function correction(input: MissionNoticeInput): MissionNotice | undefined {
  const { mission, project, developerLabel: developer } = input;
  const pr = openPullRequest(mission);
  // A conflict has its own banner; without a pull request, development starts over (its PR was closed).
  if (mission.status !== "in_progress" || mission.corrections === 0 || mission.conflict || !pr) return undefined;
  const round = mission.corrections;
  const limit = project.settings.maxCorrectionRounds + (mission.correctionAllowance ?? 0);
  const source = lastSendBack(mission);
  const asked = askedThisRound(mission);
  const items = asked.length ? asked : (source?.findings ?? []);
  const count = source?.findings.length || 1;
  const why = !source
    ? `Kairen sent PR #${pr.number} back`
    : source.by === "ci"
      ? `CI failed on PR #${pr.number}`
      : source.by === "qa"
        ? `QA found ${plural(count, "blocking problem")} on PR #${pr.number}`
        : source.concern
          ? `Code review raised a major concern on PR #${pr.number}, and you sent it back`
          : `Code review asked for ${plural(count, "change")} on PR #${pr.number}`;
  const last = round >= limit ? " This is the last round: if it still fails, Kairen asks you what to do." : "";
  return {
    id: "correction",
    tone: "warning",
    title: `Sent back to ${developer} — correction round ${round}${limit >= round ? ` of ${limit}` : ""}`,
    body:
      `${why}. ${developer} pushes the fixes to the pull request; CI, QA and code review then check them again before it goes to the merge queue.${last} ` +
      "GitHub can show the pull request as ready to merge meanwhile: Kairen's validation is a step of its own.",
    at: source?.at,
    asked: items.length ? { label: "What it has to fix", items, open: true } : undefined,
    mention: { role: "developer", in: "title" },
  };
}

/** The pull request's CI fails only on checks its base branch fails too: no correction round until the base is green. */
function baseRed(input: MissionNoticeInput): MissionNotice | undefined {
  const { mission } = input;
  const record = mission.waiting?.reason === "base_red" ? mission.waiting.baseRed : undefined;
  const pr = openPullRequest(mission);
  if (!record || !pr) return undefined;
  return {
    id: "base_red",
    tone: "warning",
    title: `CI on PR #${pr.number} fails only on checks already red on ${record.baseBranch}`,
    body:
      `${record.baseBranch}'s latest completed run (commit ${record.sha.slice(0, 7)}, ${record.url}) fails the same checks. ` +
      `Kairen sends no correction round and adds no cost meanwhile: it resumes once a newer run on ${record.baseBranch} no longer fails them.`,
    at: record.since,
    asked: { label: `Already red on ${record.baseBranch}`, items: record.shared, open: true },
  };
}

function revalidating(input: MissionNoticeInput): MissionNotice | undefined {
  const { mission, project } = input;
  const pr = openPullRequest(mission);
  if ((mission.status !== "testing" && mission.status !== "review") || !pr) return undefined;
  // Waiting for a red base branch: its own banner says so.
  if (mission.waiting?.reason === "base_red") return undefined;
  // A Pair mission has no QA or review: its card on the timeline says where its CI is.
  if (mission.track === "pair") return undefined;
  const dispatch = mission.dispatch;
  const next =
    mission.status === "review"
      ? "QA passed; code review checks it now"
      : pr.checks === "pending"
        ? "CI runs on the new commits, then QA and code review check them"
        : "QA checks it now, then code review";
  // When the new commits sent it back to validation.
  const at = lastEntered(mission, "testing")?.at;
  const mention = { role: mission.status === "review" ? "code_review" : "qa", in: "body" } as const;
  // Validated after this round's hand-over: whatever changed since, the round's corrections were approved.
  const approvedSince = mission.review?.verdict === "approve" && (!dispatch || mission.review.at > dispatch.at);
  if (mission.corrections > 0 && dispatch?.round === mission.corrections && !approvedSince) {
    const round = mission.corrections;
    return {
      id: "revalidating",
      tone: "info",
      title: `Round ${round} pushed to PR #${pr.number} — Kairen validates it again`,
      body: `${next}, making sure what round ${round} asked for is fixed, before it goes to the merge queue.`,
      at,
      asked: dispatch.feedback?.length ? { label: `What round ${round} asked for`, items: dispatch.feedback, open: false } : undefined,
      mention,
    };
  }
  if (pr.validatedSha && pr.headSha && pr.headSha !== pr.validatedSha) {
    return {
      id: "revalidating",
      tone: "info",
      title: `PR #${pr.number} changed after it was validated — Kairen validates it again`,
      body: `New commits arrived after QA and code review approved it: an update from ${project.repository?.defaultBranch ?? "main"} before merging, or a push to its branch. ${next} before it can merge.`,
      at,
      mention,
    };
  }
  return undefined;
}

function merge(input: MissionNoticeInput): MissionNotice | undefined {
  const { mission, project, mergeQueue: queue } = input;
  const pr = openPullRequest(mission);
  if (mission.status !== "ready_to_merge" || !pr) return undefined;
  if (mission.track === "pair") {
    return {
      id: "merge",
      tone: "success",
      title: `PR #${pr.number} is ready — merge it on GitHub`,
      body: "CI validated it; a Pair mission is yours to merge. Kairen records the merge and the release that follows.",
      at: lastEntered(mission, "ready_to_merge")?.at,
    };
  }
  const manual = !mergesAutomatically(project, mission);
  const base = project.repository?.defaultBranch ?? "main";
  const validated = `QA and code review approved PR #${pr.number}.`;
  const link = { label: "Open the merge queue", href: `/projects/${project.slug}/merge-queue` };
  const at = mission.review?.verdict === "approve" ? mission.review.at : lastEntered(mission, "ready_to_merge")?.at;
  const notice = { id: "merge" as const, tone: "success" as const, at, link };
  const blocker = queue?.held?.blockedBy;
  if (blocker && isIntegrated(blocker.status)) {
    // The mission it waited for is merged already: what is left is this pull request's own update from the base branch.
    return {
      ...notice,
      tone: "warning",
      title: `Mission #${blocker.missionNumber} is merged — waiting for ${base} to be refreshed`,
      body: `${validated} The mission it depended on is merged; Kairen updates PR #${pr.number} from ${base} and validates it again before it joins the queue.`,
    };
  }
  if (queue?.held) {
    // A dependency hold leads to the mission that holds it up: its page shows its state and what it needs to merge.
    const blockerLink = blocker ? { label: `Open Mission #${blocker.missionNumber}`, href: `/projects/${project.slug}/missions/${blocker.missionNumber}` } : link;
    return { ...notice, link: blockerLink, tone: "warning", title: "Validated, but held back from the merge queue", body: `${validated} ${queue.held.message}: it joins the queue once that clears.` };
  }
  const step = queue?.step;
  if (step?.position === 1 && step.kind === "update_then_merge") {
    return {
      ...notice,
      title: manual ? "Ready to merge — first update it, on your approval" : "Ready to merge — Kairen updates it first",
      body:
        `${validated} It is first in the merge queue, but shares files with ${step.after.length ? `#${step.after.join(", #")}` : "a pull request"} merged since: ` +
        `Kairen updates it from ${base} and validates it again before merging. ${manual ? "Update the branch here or from the merge queue." : "The Merge Agent does it on its next pass."}`,
    };
  }
  if (step?.position === 1) {
    return {
      ...notice,
      title: manual ? "Ready to merge — waiting for your approval" : "Ready to merge — merging next",
      body: `${validated} It is first in the merge queue: ${manual ? "merge it here or from the merge queue" : "the Merge Agent merges it on its next pass"}. Kairen merges validated pull requests one at a time, in a safe order.`,
    };
  }
  if (step) {
    const ahead = queue?.first ? `PR #${queue.first.prNumber} (Mission #${queue.first.missionNumber}) merges first` : "other pull requests merge first";
    return {
      ...notice,
      title: `Validated — position ${step.position} in the merge queue`,
      body: `${validated} ${ahead}; ${manual ? "each merge waits for your approval" : "the Merge Agent merges them in turn"}.`,
    };
  }
  return { ...notice, title: "Validated — ready to merge", body: `${validated} ${mission.waiting?.message ?? "It waits in the merge queue"}.` };
}

function merged(input: MissionNoticeInput): MissionNotice | undefined {
  const { mission, project, release } = input;
  if (mission.status !== "merged" && mission.status !== "ready_for_release") return undefined;
  const entry = lastEntered(mission, "merged");
  const pr = mission.pullRequest;
  // A part of a feature that ships together: merged on the feature branch, it reaches production with the feature.
  if (mission.baseBranch && mission.splitFrom && mission.status === "merged") {
    return {
      id: "merged",
      tone: "success",
      title: `${pr ? `PR #${pr.number} merged` : "Merged"} into ${mission.baseBranch}`,
      body: `It reaches ${project.repository?.defaultBranch ?? "main"}, and production, with Mission #${mission.splitFrom.number}, once every part of it is merged.`,
      at: entry?.at,
    };
  }
  const ships = release
    ? `It ships with v${release.version}${release.status === "ready" ? ", ready to release" : ""}.`
    : "It ships with the next release.";
  const next = `${ships} Production already runs it; the release tags it.`;
  const link = { label: "Open the releases", href: `/projects/${project.slug}/releases` };
  // A pull request can be merged on GitHub directly, before Kairen finished validating it.
  if (entry?.from && entry.from !== "ready_to_merge" && pr) {
    const missing =
      mission.track === "pair" ? "its CI had not passed yet" : entry.from === "review" ? "QA passed, but code review had not approved it" : "QA and code review had not approved this version";
    return {
      id: "merged_early",
      tone: "warning",
      title: `PR #${pr.number} was merged on GitHub before Kairen finished validating it`,
      body: `It was merged while the mission was ${MERGED_WHILE[entry.from] ?? STATUS_LABELS[entry.from].toLowerCase()}: ${missing}. Check it before it goes to production. ${next}`,
      at: entry.at,
      link,
    };
  }
  return {
    id: "merged",
    tone: "success",
    title: `${pr ? `PR #${pr.number} merged` : "Merged"} into ${project.repository?.defaultBranch ?? "main"}`,
    body: next,
    at: entry?.at,
    link,
  };
}

function cancelled(input: MissionNoticeInput): MissionNotice | undefined {
  const { mission } = input;
  if (mission.status !== "cancelled") return undefined;
  const entry = lastEntered(mission, "cancelled");
  const reason = entry?.reason ?? "Cancelled";
  const pr = openPullRequest(mission);
  return {
    id: "cancelled",
    tone: "neutral",
    title: /^cancelled\b/i.test(reason) ? reason : `Cancelled — ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`,
    body: pr && !pr.simulated ? `PR #${pr.number} is still open on GitHub: close it there if its changes should not be merged.` : undefined,
    at: entry?.at,
  };
}

/** The banners the Mission screen shows for the mission's current step, most pressing first. */
export function missionNotices(input: MissionNoticeInput): MissionNotice[] {
  return [conflict, correction, baseRed, revalidating, merge, merged, waitingToStart, cancelled].map((notice) => notice(input)).filter((notice): notice is MissionNotice => Boolean(notice));
}
