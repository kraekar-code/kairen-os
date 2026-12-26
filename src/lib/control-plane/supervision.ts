import { neverGotARunner, type DevelopmentObservation } from "./github/observe";

/**
 * The Coordinator's watch over a developer agent working on GitHub
 * (architecture §D, "Supervising the developer"). Kairen hands the task over
 * with a comment and waits for a pull request; an agent that never starts,
 * fails, finishes without opening the pull request or goes silent would
 * leave the mission waiting forever. From what GitHub shows of the agent
 * (`observeDevelopment`), this decides what to do: keep waiting, open the
 * pull request from the agent's branch, hand the task over again — once on
 * its own — or ask the human.
 *
 * Deterministic: no model call, so it is free to run on every check.
 */

/** No sign of the agent at all this long after the hand-over: it most likely never started. */
export const SILENT_AFTER_MS = 30 * 60_000;
/** An agent that started, then shows no progress for this long, is stuck. */
export const STALLED_AFTER_MS = 60 * 60_000;
/** Hand-overs of one round before the Coordinator asks instead: the first one, and one more on its own. */
export const AUTOMATIC_HAND_OVERS = 2;
/** Hand-overs made again, on top of `AUTOMATIC_HAND_OVERS`, for runs GitHub Actions never gave a machine to. */
export const INFRASTRUCTURE_HAND_OVERS = 3;
/** How long after such a run ends before handing over again: the runners were saturated, an immediate retry would likely queue behind the same jobs. */
export const INFRASTRUCTURE_RETRY_DELAY_MS = 10 * 60_000;
/** How often the Coordinator looks at an agent it is waiting for (each look reads GitHub). */
export const SUPERVISION_INTERVAL_MS = 5 * 60_000;
/**
 * The longest a run of Kairen's runner can take, queue included: its jobs'
 * own timeouts (about three hours for Claude Code's, minutes for the others).
 * Kairen started that run itself and GitHub accepted it, so not seeing it
 * (the runs could not be read) is no sign it never started: the Coordinator
 * waits this long before it treats the silence as one.
 */
export const RUNNER_BOUND_MS = 4 * 60 * 60_000;

export type SupervisionAction =
  | { kind: "wait" }
  /** The agent finished its work on a branch without opening the pull request: open it for the agent. */
  | { kind: "open_pull_request"; branch: string; reason: string }
  /** `infrastructure`: the run never got a machine; the hand-over does not count against `AUTOMATIC_HAND_OVERS`. */
  | { kind: "hand_over_again"; reason: string; infrastructure?: boolean }
  /** Nothing the Coordinator may still do on its own: the human decides. `branch`: work to open a pull request from. */
  | { kind: "ask"; reason: string; branch?: string };

export interface SupervisionContext {
  now: Date;
  agentLabel: string;
  /** Hand-overs of the current round so far. */
  attempt: number;
  /** The mission already has its pull request (a correction round): the agent pushes to it. */
  hasPullRequest: boolean;
  /** Hand-overs of the current round already made again for runs that never got a machine. */
  infrastructureRetries?: number;
}

function minutes(ms: number): string {
  const total = Math.round(ms / 60_000);
  return total >= 90 ? `${Math.round(total / 6) / 10} h` : `${total} min`;
}

export function superviseHandOver(observation: DevelopmentObservation, context: SupervisionContext): SupervisionAction {
  const { now, agentLabel: who, attempt, hasPullRequest } = context;
  const elapsed = now.getTime() - Date.parse(observation.since);
  const silent = now.getTime() - Date.parse(observation.lastSignAt ?? observation.since);
  const pushed = observation.commits.length > 0;
  // Work on a branch of its own that no pull request carries yet.
  const workBranch = !hasPullRequest && pushed ? observation.branch : undefined;
  const again = (reason: string): SupervisionAction => (attempt < AUTOMATIC_HAND_OVERS ? { kind: "hand_over_again", reason } : { kind: "ask", reason, branch: workBranch });

  switch (observation.health) {
    case "working":
    case "starting":
      return { kind: "wait" };
    case "finished":
      if (workBranch) return { kind: "open_pull_request", branch: workBranch, reason: `${who} finished its work on ${workBranch} without opening the pull request` };
      // New commits on the pull request: the next sync picks them up.
      if (hasPullRequest && pushed) return { kind: "wait" };
      return again(`${who} finished without pushing any change`);
    case "failed":
      if (neverGotARunner(observation.jobs)) {
        const reason = `${who}'s run never got a GitHub Actions machine (a job was cancelled in the queue): the runners were saturated`;
        if ((context.infrastructureRetries ?? 0) >= INFRASTRUCTURE_HAND_OVERS) return { kind: "ask", reason, branch: workBranch };
        const ended = observation.run?.updatedAt ? now.getTime() - Date.parse(observation.run.updatedAt) : Number.POSITIVE_INFINITY;
        return ended < INFRASTRUCTURE_RETRY_DELAY_MS ? { kind: "wait" } : { kind: "hand_over_again", reason, infrastructure: true };
      }
      // In the project's own repository a run stopped midway (its spending limit, an outage) leaves what it pushed:
      // validation says what is missing, rather than paying for the same work from the start.
      if (workBranch && !observation.runner && attempt < AUTOMATIC_HAND_OVERS) return { kind: "open_pull_request", branch: workBranch, reason: `${who}'s run stopped before the end, with work pushed on ${workBranch}` };
      return again(observation.run ? `${who}'s run ${observation.run.conclusion === "cancelled" ? "was cancelled" : "failed"}` : `${who} reported an error`);
    case "not_started":
      // The workflow ran and skipped the job: its configuration refuses Kairen's mention, a new one would be skipped too.
      if (observation.run?.conclusion === "skipped") return { kind: "ask", reason: `The ${observation.run.name} workflow skipped ${who}'s job`, branch: workBranch };
      if (elapsed < SILENT_AFTER_MS) return { kind: "wait" };
      return again(`No workflow run started for ${who} ${minutes(elapsed)} after the hand-over`);
    case "unknown":
      if (observation.runner) {
        if (elapsed < RUNNER_BOUND_MS) return { kind: "wait" };
        return again(`Kairen still could not see ${who}'s run on ${observation.runner} ${minutes(elapsed)} after the hand-over`);
      }
      if (elapsed < SILENT_AFTER_MS) return { kind: "wait" };
      return again(`No sign of ${who} ${minutes(elapsed)} after the hand-over: no comment, no commit`);
    case "quiet":
      if (silent < STALLED_AFTER_MS) return { kind: "wait" };
      // Kairen cannot stop a run, and a second agent would work on top of the first.
      if (observation.run && observation.run.status !== "completed") {
        return { kind: "ask", reason: `${who}'s run is still going but has shown no progress for ${minutes(silent)}`, branch: workBranch };
      }
      return again(`No progress from ${who} for ${minutes(silent)}`);
  }
}
