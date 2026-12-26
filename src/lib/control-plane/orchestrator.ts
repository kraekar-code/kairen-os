/**
 * Advances missions from request to release (architecture §E).
 * 
 * `advanceMission` performs one transition per step and repeats until the
 * mission waits on something outside Kairen (an agent, CI, a merge click, a
 * human). Every step is idempotent and safe to run from concurrent
 * invocations: writes are optimistic (revision-checked) and an agent run
 * holds a lease on its mission (`activeRun`) so the same agent is never
 * started twice.
 * 
 * The code is in `orchestrator/`: one file per stage of a mission. Each
 * stage is a class that extends the one before it, from `base.ts` to
 * `github-sync.ts`, which holds the finished `Orchestrator`.
 */

export { baseRepairTitle } from "./autopilot";
export { ciFeedback, type OrchestratorOptions } from "./orchestrator/base";
export { baseBranchOf, briefDependencies, type BriefDependency, CommandError, type CommandResult, conflictFeedback, type IntakeResult, issueBody } from "./orchestrator/shared";
export { MAX_COST_ALLOWANCE_USD } from "./orchestrator/commands";
export { revertDelayMs } from "./orchestrator/advance";
export { DOCUMENTED_MISSION_TYPES, documentedMissions, knowledgeUpdateDecisionId } from "./orchestrator/background-jobs";
export { ciRoundWithoutCommit, contestedCorrection } from "./orchestrator/supervision";
export { boundedDeveloperAnswer, citesAcceptanceCriterion, CORRECTION_HISTORY_CAP, correctionRoundSection, DEVELOPER_ANSWER_MAX_CHARS, DEVELOPER_ANSWER_TRUNCATED, reappearedDisputedFindings, REVIEW_DRIFT_ROUNDS } from "./orchestrator/validation";
export { activeHandOvers, MAX_CONCURRENT_HAND_OVERS } from "./orchestrator/development";
export { describeSplit, restoredAgreedCriteria } from "./orchestrator/refinement";
export { Orchestrator } from "./orchestrator/github-sync";
export { approvalContext } from "./orchestrator/merge-release";
