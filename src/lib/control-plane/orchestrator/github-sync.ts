import { errorMessage } from "@/lib/error-message";
import { designSystemPathOf } from "../design-system";
import { canApply, isInDevelopment } from "../domain/mission-machine";
import type { Decision, DeveloperUsageReport, Mission, MissionStatus, Project } from "../domain/types";
import { type GitHubPort, pullRequestMatchesMission, toPullRequestRef } from "../github/port";
import { projectSkills, type SkillSync, syncProjectSkills } from "../github/project-skills";
import { RevisionConflictError } from "../store/store";
import { parseUsageComment } from "../usage";
import { Advance } from "./advance";

/** How often the window of comments read for developer usage moves forward when none arrived. */
const USAGE_WINDOW_MS = 15 * 60_000;

/** What a GitHub sync reads: missions in development, and blocked ones (kept when blocked from development). */
const SYNC_STATUSES: MissionStatus[] = ["in_progress", "testing", "review", "ready_to_merge", "blocked"];

/** The finished orchestrator: every stage above, plus reading GitHub back into the missions. */
export class Orchestrator extends Advance {
  /**
   * The usage comments a developer agent's workflow posted on the mission's
   * issue and pull request since the last look (usage.ts). Only bots' comments
   * count: anyone can comment on a public repository. A thread first seen
   * here (a pull request attached after the last look) is read from the
   * mission's start: its comments may predate that look.
   */
  private async collectDeveloperUsage(github: GitHubPort, mission: Mission): Promise<void> {
    if (!mission.dispatch || mission.dispatch.mode !== "external") return;
    const threads = [mission.issue?.number, mission.pullRequest && !mission.pullRequest.simulated ? mission.pullRequest.number : undefined].filter(
      (number, index, all): number is number => number !== undefined && all.indexOf(number) === index,
    );
    if (threads.length === 0) return;
    const checkedAt = this.now();
    const previous = mission.developerUsage?.checkedAt;
    const read = new Set(previous ? mission.developerUsage?.threads ?? [] : []);
    const fresh = threads.some((thread) => !read.has(thread));
    const known = new Set((mission.developerUsage?.reports ?? []).map((report) => report.commentId));
    const found: DeveloperUsageReport[] = [];
    for (const thread of threads) {
      const since = read.has(thread) && previous ? previous : mission.createdAt;
      for (const comment of await github.listComments(thread, since)) {
        if (!comment.authorIsBot || known.has(comment.id)) continue;
        const report = parseUsageComment(comment, this.prices);
        if (report) {
          found.push(report);
          known.add(comment.id);
        }
      }
    }
    // Nothing new on the same threads: move the window forward now and then, not on every sync (each write bumps the mission's revision).
    if (found.length === 0 && !fresh && previous && Date.parse(checkedAt) - Date.parse(previous) < USAGE_WINDOW_MS) return;
    await this.mutateMission(mission.id, (current) => {
      const reports = current.developerUsage?.reports ?? [];
      const added = found.filter((report) => !reports.some((existing) => existing.commentId === report.commentId));
      return { ...current, developerUsage: { reports: [...reports, ...added].sort((a, b) => a.at.localeCompare(b.at)), checkedAt, threads } };
    });
  }

  /** Pulls PR state from GitHub for every mission in development; attaches PRs opened by external agents. */
  /**
   * Keeps Kairen's Claude Code skills in the project's repository
   * (`project-skills.ts`). What it wrote goes in the activity feed; a write
   * GitHub refuses is logged, and shown there too when the human asked for
   * the sync, so that a background sync does not repeat it every time.
   */
  private async syncSkills(project: Project, github: GitHubPort, force: boolean): Promise<void> {
    let results: SkillSync[];
    try {
      results = await syncProjectSkills(github, projectSkills(designSystemPathOf(project)));
    } catch (error) {
      this.log("warn", "skills_sync_failed", { projectId: project.id, message: errorMessage(error) });
      return;
    }
    for (const result of results) {
      if (result.status === "installed" || result.status === "updated") {
        await this.record(project, undefined, "kairen", `${result.status === "installed" ? "Added" : "Updated"} the ${result.name} skill for Claude Code (${result.path})`, "info");
      } else if (result.status === "blocked") {
        this.log("warn", "skills_sync_blocked", { projectId: project.id, skill: result.name, message: result.message });
        if (force) await this.record(project, undefined, "kairen", `Could not keep the ${result.name} skill up to date: ${result.message}`, "warning");
      }
    }
  }

  async syncProject(project: Project, force = false): Promise<void> {
    const github = this.github(project);
    if (!github) return;
    const last = project.lastSyncedAt ? Date.parse(project.lastSyncedAt) : 0;
    if (!force && this.clock().getTime() - last < this.syncIntervalMs) return;
    try {
      // Claiming the sync slot with the project revision: a concurrent sync loses and skips.
      project = await this.store.updateProject({ ...project, lastSyncedAt: this.now() });
    } catch (error) {
      if (error instanceof RevisionConflictError) return;
      throw error;
    }

    await this.syncSkills(project, github, force);

    // A mission blocked while in development is read too: its owner may have merged the PR by hand.
    const blockedInDevelopment = (mission: Mission) => mission.status === "blocked" && !!mission.blocker && isInDevelopment(mission.blocker.resumeStatus);
    const missions = (await this.store.listMissionsInStatuses(project.id, SYNC_STATUSES)).filter((mission) => isInDevelopment(mission.status) || blockedInDevelopment(mission));
    let openPulls: Awaited<ReturnType<GitHubPort["listPullRequests"]>> | undefined;
    let recentPulls: Awaited<ReturnType<GitHubPort["listPullRequests"]>> | undefined;
    for (const mission of missions) {
      if (mission.status !== "blocked") {
        try {
          await this.collectDeveloperUsage(github, mission);
        } catch (error) {
          this.log("warn", "usage_sync_failed", { projectId: project.id, missionId: mission.id, message: errorMessage(error) });
        }
      }
      try {
        let number = mission.pullRequest && !mission.pullRequest.simulated ? mission.pullRequest.number : undefined;
        if (!number && (mission.dispatch?.mode === "external" || mission.dispatch?.mode === "human" || mission.dispatch?.mode === "feature")) {
          openPulls ??= await github.listPullRequests("open", 100);
          number = openPulls.find((pr) => pullRequestMatchesMission(pr, mission))?.number;
          if (!number) {
            // A pull request merged between two syncs is no longer open: the recently updated merged ones, never a closed one.
            recentPulls ??= await github.listPullRequests("all", 100);
            number = recentPulls.find((pr) => pr.state === "merged" && pullRequestMatchesMission(pr, mission))?.number;
          }
        }
        if (!number) continue;
        const detail = await github.getPullRequest(number);
        const files = (await github.listPullRequestFiles(number)).map((file) => file.filename);
        const checks = detail.state === "open" ? await github.getChecks(detail.headSha) : mission.pullRequest?.checks ?? "none";
        const ref = toPullRequestRef(detail, files, checks, mission.pullRequest);
        const attached = !mission.pullRequest;

        let closedDecision: Decision | undefined;
        let resolvedDecisionId: string | undefined;
        const saved = await this.mutateMission(mission.id, (current) => {
          if (blockedInDevelopment(current)) {
            // Only a merge counts for a blocked mission; a closed or open PR leaves it as it is.
            if (detail.state !== "merged" || !current.blocker?.decisionId || !canApply(current, "resume")) return undefined;
            resolvedDecisionId = current.blocker.decisionId;
            let resumed = this.event({ ...current, pullRequest: ref }, { type: "resume", reason: `PR #${number} merged on GitHub` });
            if (canApply(resumed, "merged")) resumed = this.event(resumed, { type: "merged", reason: `PR #${number} merged on GitHub` });
            return resumed;
          }
          if (!isInDevelopment(current.status)) return undefined;
          let next: Mission = { ...current, pullRequest: ref };
          if (detail.state === "merged" && canApply(next, "merged")) {
            next = this.event(next, { type: "merged", reason: `PR #${number} merged on GitHub` });
          } else if (detail.state === "closed") {
            closedDecision = this.newDecision(project, current, "pull_request_closed", `PR #${number} for Mission #${current.number} was closed without merging`, [
              { id: "retry", label: "Ask the developer again" },
              { id: "cancel", label: "Cancel the mission" },
            ]);
            next = this.event(next, { type: "block", reason: `PR #${number} closed`, blocker: { kind: "decision", message: `PR #${number} was closed without merging`, decisionId: closedDecision.id } });
          }
          return JSON.stringify(next) === JSON.stringify(current) ? undefined : next;
        });
        if (!saved) continue;
        if (resolvedDecisionId) {
          const decision = await this.store.getDecision(resolvedDecisionId);
          if (decision?.status === "open") {
            await this.store.saveDecision({ ...decision, status: "resolved", answer: { text: "PR merged on GitHub" }, resolvedAt: this.now() });
          }
        }
        if (closedDecision &&saved.blocker?.decisionId === closedDecision.id) {
          await this.store.saveDecision(closedDecision);
          await this.record(project, saved, "github", `PR #${number} was closed without merging`, "attention");
          await this.postBlockerToVeqiThread(project, closedDecision);
        } else if (saved.status === "merged" && mission.status !== "merged") {
          await this.missionCompleted(saved);
          await this.refreshDependentFeatureBranches(project, saved);
          await this.record(project, saved, "github", `PR #${number} was merged on GitHub`, "success");
        } else if (attached) {
          await this.record(project, saved, "github", `PR #${number} opened for Mission #${saved.number}: “${detail.title}”`, "info");
        } else if (ref.checks !== mission.pullRequest?.checks && (ref.checks === "failing" || ref.checks === "passing")) {
          await this.record(project, saved, "github", `CI ${ref.checks === "failing" ? "failed" : "passed"} on PR #${number}`, ref.checks === "failing" ? "warning" : "info");
        }
      } catch (error) {
        this.log("warn", "sync_failed", { projectId: project.id, missionId: mission.id, message: errorMessage(error) });
      }
    }
  }
}
