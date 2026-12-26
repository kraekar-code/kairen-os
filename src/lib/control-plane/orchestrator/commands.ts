import { createHash } from "node:crypto";
import { errorMessage } from "@/lib/error-message";
import { autoApplyDocUpdatesEnabled } from "@/lib/feature-flags";
import type { DescriptionReviewOutput } from "../agents/contracts";
import { missionMode, modeChangeRefusal, modeTrack } from "../autopilot";
import { applyDocumentationUpdate } from "../documentation-update";
import { appendInstruction, canProvideInstruction, INSTRUCTION_MAX_CHARS, instructionFeedback } from "../domain/instruction-thread";
import { canApply, canPause, developerRunInFlight, isInDevelopment, isTerminal } from "../domain/mission-machine";
import { type AgentRun, type Decision, type DocumentationUpdateProposal, type InstructionThreadEntry, type Mission, MISSION_DESCRIPTION_MAX_CHARS, type MissionAttachment, type MissionMode, type MissionSpec, type MissionSplitProposal, type Project } from "../domain/types";
import { GitHubError, type GitHubPort, withoutAgentMentions } from "../github/port";
import { markNotificationsReadForItems } from "../notifications";
import { PlanPendingError } from "../plan-tasks";
import { Coordination } from "./coordination";
import { baseBranchOf, briefDependencies, CommandError, type CommandResult, issueBody, slugify } from "./shared";

const MODE_NAME: Record<MissionMode, string> = { autopilot: "Autopilot", pair: "Pair", guided: "Guided" };

/** The most one answer to a cost ceiling may grant a mission, in dollars. */
export const MAX_COST_ALLOWANCE_USD = 1000;

/** What the owner answers and asks for on a mission. */
export abstract class HumanCommands extends Coordination {
  /** `allowanceUsd`: on a cost_limit decision's "more", the dollars granted instead of another ceiling's worth. */
  /** The findings QA or review kept are yours to weigh: the pull request goes to the merge queue as it stands, its head validated. */
  private acceptAsItIs(mission: Mission): Mission {
    const accepted = (summary: string) => `${summary} (accepted by you)`;
    let next = mission;
    if (canApply(next, "qa_passed")) {
      next = this.event({ ...next, qa: next.qa && { ...next.qa, verdict: "pass", summary: accepted(next.qa.summary) } }, { type: "qa_passed", reason: "QA findings accepted by you" });
    }
    if (canApply(next, "review_approved")) {
      next = this.event(
        { ...next, review: next.review && { ...next.review, verdict: "approve", summary: accepted(next.review.summary) }, pullRequest: next.pullRequest && { ...next.pullRequest, validatedSha: next.pullRequest.headSha } },
        { type: "review_approved", reason: "Accepted by you as it is" },
      );
    }
    return { ...next, feedback: [] };
  }

  async answerDecision(project: Project, decisionId: string, answer: { optionId?: string; text?: string; allowanceUsd?: number }, actorId: string, by?: "autopilot"): Promise<CommandResult> {
    const decision = await this.store.getDecision(decisionId);
    if (!decision || decision.projectId !== project.id) throw new CommandError("Unknown decision");
    if (decision.status !== "open") return { ok: true, message: "Already decided" };
    if (answer.allowanceUsd !== undefined) {
      if (decision.kind !== "cost_limit" || answer.optionId !== "more") throw new CommandError("Only a cost ceiling's 'more' grants an amount");
      if (!Number.isFinite(answer.allowanceUsd) || answer.allowanceUsd <= 0 || answer.allowanceUsd > MAX_COST_ALLOWANCE_USD) throw new CommandError(`Grant between $0 and $${MAX_COST_ALLOWANCE_USD}`);
    }
    const text = answer.text?.trim();
    if (decision.options.length > 0 && !decision.options.some((option) => option.id === answer.optionId) && !(decision.allowFreeText && text)) {
      throw new CommandError("Choose one of the options");
    }
    if (decision.options.length === 0 && !text) throw new CommandError("Write an answer");
    if (decision.kind === "autopilot_question" && answer.optionId !== "cancel" && !text) throw new CommandError("Write an answer, or cancel the mission");

    if (decision.kind === "release_approval") {
      if (answer.optionId === "approve") await this.approveRelease(project, decision.releaseId!, actorId);
      else await this.store.saveDecision({ ...decision, status: "resolved", answer: { optionId: answer.optionId, text }, resolvedAt: this.now() });
      return { ok: true, message: answer.optionId === "approve" ? "Release approved" : "Release kept on hold" };
    }
    // Mission #436: with "auto-apply-doc-updates" on, documentation updates are written without asking, so
    // one left open from before the switch is neither applied nor dismissed; it is answerable again once the flag is off.
    if (decision.kind === "knowledge_update" && autoApplyDocUpdatesEnabled()) throw new CommandError("Documentation updates are now applied automatically after each release");
    if (decision.kind === "knowledge_update" && answer.optionId === "apply" && decision.documentationUpdate) {
      return this.applyKnowledgeUpdate(project, decision, decision.documentationUpdate);
    }

    await this.store.saveDecision({ ...decision, status: "resolved", answer: { optionId: answer.optionId, text }, resolvedAt: this.now(), ...(by ? { answeredBy: by } : {}) });
    if (decision.kind === "autopilot_suspended") {
      if (answer.optionId !== "resume") return { ok: true, message: "Automatic merges stay paused" };
      await this.mutateProject(project.id, (current) => (current.autopilot?.suspended?.decisionId === decision.id ? { ...current, autopilot: undefined } : undefined));
      await this.record(project, undefined, "human", "Resumed automatic merges", "info");
      return { ok: true, message: "Automatic merges resume" };
    }
    if (decision.kind === "knowledge_update") return { ok: true, message: "The brief and knowledge stay as they are" };
    if (decision.kind === "revert_refused") return { ok: true, message: "The fix of the base branch stays with you" };
    if (decision.kind === "base_repair") return answer.optionId === "create" ? this.openBaseRepairMission(project, decision, actorId) : { ok: true, message: "No repair mission opened" };
    // The only decision that does not block its mission: it keeps waiting for its agent meanwhile.
    if (decision.kind === "stalled_development") return this.answerStall(project, decision, answer.optionId);
    const missionId = decision.missionId;
    if (!missionId) return { ok: true, message: "Noted" };
    const mission = await this.store.getMission(missionId);
    // The Product Owner's question on a paused mission's edited description: its answer goes to a new review.
    if (mission?.pause?.decisionId === decision.id) return this.answerDescriptionClarification(project, mission, decision, text ?? "");
    if (!mission || mission.status !== "blocked" || mission.blocker?.decisionId !== decision.id) return { ok: true, message: "Noted" };

    if (answer.optionId === "cancel") {
      await this.cancelMission(project, missionId, decision.kind === "duplicate" ? "Cancelled as a duplicate" : "Cancelled after your decision");
      return { ok: true, message: `Mission #${mission.number} cancelled` };
    }
    if (decision.kind === "split" && answer.optionId === "split" && mission.splitProposal) return this.splitMission(project, mission, mission.splitProposal, actorId);

    // A conflict or refusal is a warning, never a block: the developer gets the round either way.
    const refreshBase = decision.kind === "correction_limit" && answer.optionId === "refresh_base";
    if (refreshBase) await this.refreshFeatureBranch(project, mission, baseBranchOf(project, mission));

    const resumed = await this.mutateMission(missionId, (current) => {
      if (current.status !== "blocked" || current.blocker?.decisionId !== decision.id) return undefined;
      let next = this.event(current, { type: "resume", reason: `${by ? "Autopilot answered" : "You answered"}: ${text || decision.options.find((option) => option.id === answer.optionId)?.label}` });
      switch (decision.kind) {
        case "clarification":
        case "duplicate":
          // Refine again with the answer.
          next = { ...next, spec: undefined };
          break;
        case "split":
          // Kept as one mission: its specification of the whole request carries on as it is.
          next = { ...next, splitProposal: undefined };
          break;
        case "architecture":
          if (answer.optionId === "accept" && canApply(next, "review_approved")) {
            next = this.event(
              { ...next, review: next.review && { ...next.review, verdict: "approve", summary: `${next.review.summary} (concern accepted by you)` }, pullRequest: next.pullRequest && { ...next.pullRequest, validatedSha: next.pullRequest.headSha } },
              { type: "review_approved", reason: "Concern accepted by you" },
            );
          } else if (canApply(next, "changes_requested")) {
            next = this.event({ ...next, corrections: next.corrections + 1, feedback: [decision.context ?? "Address the review's major concern", ...(text ? [text] : [])] }, { type: "changes_requested", reason: "Concern sent back to the developer" });
          }
          break;
        case "cost_limit": {
          if (answer.optionId === "accept" && decision.options.some((option) => option.id === "accept")) {
            // Sent back to the developer meanwhile: the pull request as it stands goes through to the merge queue.
            if (canApply(next, "pull_request_opened")) next = this.event(next, { type: "pull_request_opened", reason: "Accepted by you as it is" });
            next = this.acceptAsItIs(next);
            break;
          }
          // Another ceiling's worth granted to this mission, or the amount the owner stated.
          const granted = answer.allowanceUsd ?? project.settings.missionCostLimitUsd ?? 0;
          next = { ...next, costAllowanceUsd: (next.costAllowanceUsd ?? 0) + granted };
          break;
        }
        case "correction_limit": {
          if (answer.optionId === "accept" && decision.options.some((option) => option.id === "accept")) {
            next = this.acceptAsItIs(next);
            break;
          }
          if (!refreshBase) next = { ...next, correctionAllowance: (next.correctionAllowance ?? 0) + 1 };
          const type = next.status === "testing" ? "qa_failed" : next.status === "ready_to_merge" ? "merge_conflict" : "changes_requested";
          if (canApply(next, type)) next = this.event({ ...next, corrections: next.corrections + 1, feedback: text ? [...next.feedback, text] : next.feedback }, { type, reason: "Another correction round granted" });
          break;
        }
        case "agent_failure": {
          // A retry with an instruction (the "Provide instruction" panel): it is the next run's feedback. When the
          // round was handed over already, a new round starts from the pull request's head, granted past the limit.
          if (answer.optionId !== "retry" || !text) break;
          const handedOver = isInDevelopment(next.status) && next.dispatch?.round === next.corrections;
          next = {
            ...next,
            feedback: [...next.feedback, text],
            ...(handedOver ? { corrections: next.corrections + 1, correctionAllowance: (next.correctionAllowance ?? 0) + 1 } : {}),
          };
          break;
        }
        case "autopilot_question":
          // The answer goes to the Developer in its first brief.
          next = { ...next, launchQuestion: { ...(next.launchQuestion ?? { checkedAt: this.now() }), answer: text } };
          break;
        case "pull_request_closed":
          next = { ...next, pullRequest: undefined, dispatch: undefined };
          if (canApply(next, "restart_development")) next = this.event(next, { type: "restart_development", reason: "Development restarts after the PR was closed" });
          break;
        default:
          break;
      }
      return next;
    });
    const said = text || decision.options.find((option) => option.id === answer.optionId)?.label;
    if (resumed) await this.record(project, resumed, by ? "kairen" : "human", by ? `Autopilot answered for Mission #${resumed.number}: ${said}` : `Decided on Mission #${resumed.number}: ${said}`, "info");
    return { ok: true, message: resumed ? `Mission #${resumed.number} resumes` : "Noted" };
  }

  /**
   * The owner's instruction from the mission's "Provide instruction" panel
   * (`domain/instruction-thread.ts`): kept in the panel's thread, its file added
   * to the mission's attachments, then the decision answered with "retry" and
   * the instruction as text, so it becomes the next run's feedback.
   */
  async provideInstruction(project: Project, missionId: string, decisionId: string, input: { text: string; attachment?: MissionAttachment }, actorId: string): Promise<CommandResult> {
    const text = input.text.trim();
    if (!text) throw new CommandError("Write an instruction");
    if (text.length > INSTRUCTION_MAX_CHARS) throw new CommandError(`Keep the instruction under ${INSTRUCTION_MAX_CHARS} characters`);
    const decision = await this.store.getDecision(decisionId);
    const mission = await this.store.getMission(missionId);
    if (!decision || !mission || decision.projectId !== project.id || mission.projectId !== project.id) throw new CommandError("Unknown decision");
    if (!canProvideInstruction(mission, decision)) throw new CommandError("The mission is no longer blocked on a decision that takes an instruction");
    const { attachment } = input;
    const entry: InstructionThreadEntry = { id: this.newId(), at: this.now(), text, ...(attachment ? { attachment } : {}), decisionId, decisionKind: decision.kind, round: mission.corrections };
    const saved = await this.mutateMission(missionId, (current) => {
      if (!canProvideInstruction(current, decision)) return undefined;
      const attachments = attachment && !current.attachments?.some((existing) => existing.url === attachment.url) ? [...(current.attachments ?? []), attachment] : current.attachments;
      return { ...current, instructionThread: appendInstruction(current.instructionThread, entry), ...(attachments ? { attachments } : {}) };
    });
    if (!saved) throw new CommandError("The mission is no longer blocked on a decision that takes an instruction");
    const result = await this.answerDecision(project, decisionId, { optionId: "retry", text: instructionFeedback(text, attachment) }, actorId);
    return result.ok && result.message !== "Noted" ? { ok: true, message: `Sent to Claude Code: Mission #${saved.number} resumes` } : result;
  }

  /**
   * The human accepted the Product Owner's documentation update: it is written
   * to the project (`documentation-update.ts`) and the decision resolved. When
   * the brief or knowledge was edited since the proposal, or the write kept
   * losing to other writes, nothing is written and the decision stays open,
   * so the human can dismiss it or try again.
   */
  private async applyKnowledgeUpdate(project: Project, decision: Decision, proposal: DocumentationUpdateProposal): Promise<CommandResult> {
    const outcome = await applyDocumentationUpdate(this.store, project.id, proposal, this.now());
    if (outcome.kind === "missing") throw new CommandError("Unknown project");
    if (outcome.kind === "edited") {
      const documents = outcome.documents.join(" and ");
      return { ok: false, message: `The ${documents} changed since this update was proposed: nothing was applied. Keep them as they are, or edit them in Knowledge & settings.` };
    }
    if (outcome.kind === "conflict") return { ok: false, message: "The project kept changing while the update was applied: nothing was applied. Try again." };
    await this.store.saveDecision({ ...decision, status: "resolved", answer: { optionId: "apply" }, resolvedAt: this.now() });
    const documents = outcome.documents.join(" and ");
    if (documents) await this.record(outcome.project, undefined, "human", `Applied the Product Owner's update of the ${documents}: ${proposal.summary}`, "info");
    return { ok: true, message: documents ? `The ${documents} ${outcome.documents.length > 1 ? "are" : "is"} up to date` : "The brief and knowledge already read as proposed" };
  }

  /**
   * The split the human confirmed: one mission per part, specified already (they skip the Product
   * Owner and go on to design or their issue), each waiting on the parts it needs and on whatever
   * the original waited on. Missions that waited on the original wait on every part; the original
   * is cancelled, naming the missions it became.
   */
  private async splitMission(project: Project, parent: Mission, proposal: MissionSplitProposal, actorId: string): Promise<CommandResult> {
    const at = this.now();
    const parts: Mission[] = [];
    // Parts that ship together are built on a feature branch; the original mission stays, to bring it to the base branch.
    let featureBranch: string | undefined;
    if (proposal.shipTogether) {
      featureBranch = `feature/mission-${parent.number}-${slugify(parent.title)}`;
      const github = this.github(project);
      if (github) {
        try {
          await github.createBranch(featureBranch, project.repository?.defaultBranch ?? "main");
        } catch (error) {
          // Created by an earlier attempt: the branch is there to use.
          if (!(error instanceof GitHubError && error.status === 422)) throw new CommandError(`GitHub did not create the feature branch ${featureBranch}: ${errorMessage(error)}`);
        }
      }
    }
    for (const [index, part] of proposal.parts.entries()) {
      const number = await this.store.allocateMissionNumber(project.id);
      const needs = part.dependsOn.filter((position) => position >= 1 && position <= index).map((position) => parts[position - 1].id);
      const request = `Part ${index + 1} of ${proposal.parts.length} of Mission #${parent.number} “${parent.title}”: ${part.spec.summary}\n\nThe original request:\n${parent.request}`;
      const mission: Mission = {
        id: this.newId(),
        projectId: project.id,
        number,
        title: part.title,
        request: request.slice(0, 8000),
        ...(parent.attachments?.length ? { attachments: parent.attachments } : {}),
        ...(parent.exploration ? { exploration: parent.exploration } : {}),
        splitFrom: { id: parent.id, number: parent.number },
        ...(parent.track ? { track: parent.track } : {}),
        ...(featureBranch ? { baseBranch: featureBranch } : {}),
        type: part.type,
        priority: part.priority,
        status: "inbox",
        spec: part.spec,
        dependsOn: [...new Set([...parent.dependsOn, ...needs])],
        corrections: 0,
        feedback: [],
        history: [{ from: null, to: "inbox", at, reason: `Split from Mission #${parent.number}` }],
        createdBy: actorId,
        createdAt: at,
        updatedAt: at,
        revision: 1,
      };
      await this.store.createMission(mission);
      parts.push(mission);
    }
    const ids = parts.map((part) => part.id);
    await this.clearSplitNotifications(project, parent);
    if (featureBranch) return this.keepAsFeature(project, parent, parts, featureBranch);
    for (const other of await this.store.listMissions(project.id)) {
      if (!other.dependsOn.includes(parent.id) || ids.includes(other.id)) continue;
      await this.mutateMission(other.id, (current) =>
        current.dependsOn.includes(parent.id) ? { ...current, dependsOn: [...new Set([...current.dependsOn.filter((id) => id !== parent.id), ...ids])], updatedAt: this.now() } : undefined,
      );
    }
    const names = parts.map((part) => `Mission #${part.number}`).join(", ");
    await this.cancelMission(project, parent.id, `Split into ${names}`);
    for (const part of parts) {
      const needs = part.dependsOn.filter((id) => ids.includes(id)).map((id) => `#${parts.find((other) => other.id === id)!.number}`);
      await this.record(project, part, "product_owner", `Mission #${part.number} split from Mission #${parent.number}: “${part.title}”${needs.length ? ` · after ${needs.join(", ")}` : ""}`, "info");
    }
    return { ok: true, message: `Mission #${parent.number} split into ${names}` };
  }

  /** Marks read the owner's notifications for the original's decisions, now resolved; a failure is ignored: it must not undo the split. */
  private async clearSplitNotifications(project: Project, parent: Mission): Promise<void> {
    try {
      const decisions = await this.store.listDecisions([project.id], { missionId: parent.id });
      const keys = [...decisions.filter((decision) => decision.status !== "open").map((decision) => `decision:${decision.id}`), `blocked:${parent.id}`];
      await markNotificationsReadForItems(this.store, project.ownerId, keys, this.now());
    } catch {
      // The notification stays unread; the split is done.
    }
  }

  /**
   * The original of a split whose parts ship together: it stays, specified
   * already, and waits for every part to be merged on the feature branch
   * (they are its dependencies); then it brings the branch to the base
   * branch (`openFeaturePullRequest`). Missions that waited on it keep
   * waiting on it: the feature is on the base branch only then.
   */
  private async keepAsFeature(project: Project, parent: Mission, parts: readonly Mission[], branch: string): Promise<CommandResult> {
    const ids = parts.map((part) => part.id);
    const names = parts.map((part) => `Mission #${part.number}`).join(", ");
    const saved = await this.mutateMission(parent.id, (current) => {
      if (current.status !== "blocked") return undefined;
      const resumed = this.event(current, { type: "resume", reason: `Split into ${names}, built on ${branch}` });
      return { ...resumed, splitProposal: undefined, feature: { branch, parts: ids }, dependsOn: [...new Set([...current.dependsOn, ...ids])] };
    });
    for (const part of parts) {
      const needs = part.dependsOn.filter((id) => ids.includes(id)).map((id) => `#${parts.find((other) => other.id === id)!.number}`);
      await this.record(project, part, "product_owner", `Mission #${part.number} split from Mission #${parent.number}: “${part.title}” — built on ${branch}${needs.length ? ` · after ${needs.join(", ")}` : ""}`, "info");
    }
    if (saved) await this.record(project, saved, "product_owner", `Mission #${saved.number} is built as ${names} on ${branch}; it reaches ${project.repository?.defaultBranch ?? "main"} in one pull request once they are all merged`, "info");
    return { ok: true, message: `Mission #${parent.number} split into ${names}, built together on ${branch}` };
  }

  /**
   * Switches a mission's mode once it is launched (`modeChangeRefusal` says
   * when it may). The next pass applies it: an Autopilot mission has its open
   * questions answered and is merged and released on its own; a Guided one
   * leaves them to the human again. Entering or leaving Pair rewrites the
   * GitHub issue, whose delivery instructions depend on it.
   */
  async setMissionMode(project: Project, missionId: string, mode: MissionMode): Promise<CommandResult> {
    const mission = await this.store.getMission(missionId);
    if (!mission || mission.projectId !== project.id) throw new CommandError("Unknown mission");
    const previous = missionMode(mission);
    const refusal = modeChangeRefusal(mission, mode);
    if (refusal) return { ok: false, message: refusal };
    if (previous === mode) return { ok: true, message: `Mission #${mission.number} already runs in ${MODE_NAME[mode]}` };
    const saved = await this.mutateMission(missionId, (current) =>
      missionMode(current) === previous && !modeChangeRefusal(current, mode) ? { ...current, track: modeTrack(mode) ?? undefined } : undefined,
    );
    if (!saved || missionMode(saved) !== mode) return { ok: false, message: "The mission changed meanwhile; try again" };
    const github = this.github(project);
    if (github && saved.issue && (previous === "pair" || mode === "pair")) {
      try {
        const dependencies = saved.dependsOn.length ? briefDependencies(saved, project, await this.store.listMissions(project.id)) : [];
        await github.updateIssue(saved.issue.number, { body: withoutAgentMentions(issueBody(saved, dependencies, project)) });
      } catch (error) {
        this.log("warn", "issue_sync_failed", { missionId, message: errorMessage(error) });
        await this.record(project, saved, "kairen", `Could not rewrite the GitHub issue of Mission #${saved.number} for ${MODE_NAME[mode]}: ${errorMessage(error)}`, "warning");
      }
    }
    await this.record(project, saved, "human", `Mission #${saved.number} switched from ${MODE_NAME[previous]} to ${MODE_NAME[mode]}`, "info");
    return { ok: true, message: `Mission #${saved.number} now runs in ${MODE_NAME[mode]}` };
  }

  /**
   * The owner's opt-in for workflow changes on one mission: the next hand-over
   * to Kairen's runner lets it push changes under .github/workflows/ (and, on
   * the runner repository, .github/ and scripts/runner/). Only the human sets it.
   */
  async setWorkflowChanges(project: Project, missionId: string, allowed: boolean): Promise<CommandResult> {
    const mission = await this.store.getMission(missionId);
    if (!mission || mission.projectId !== project.id) throw new CommandError("Unknown mission");
    if (isTerminal(mission.status)) return { ok: false, message: `Mission #${mission.number} is over` };
    const name = allowed ? "allowed" : "refused";
    if (Boolean(mission.allowWorkflowChanges) === allowed) return { ok: true, message: `Workflow changes are already ${name} on Mission #${mission.number}` };
    const saved = await this.mutateMission(missionId, (current) =>
      isTerminal(current.status) ? undefined : { ...current, allowWorkflowChanges: allowed ? true : undefined },
    );
    if (!saved || Boolean(saved.allowWorkflowChanges) !== allowed) return { ok: false, message: "The mission changed meanwhile; try again" };
    await this.record(project, saved, "human", `Workflow changes ${name} on Mission #${saved.number}`, "info");
    return { ok: true, message: `Workflow changes ${name} on Mission #${saved.number}${allowed ? ": its next hand-over may change CI files" : ""}` };
  }

  /**
   * The owner's Pause: no agent step starts on the mission any more (a run
   * already going ends on its own, and a developer round already handed over
   * is still followed until its work arrives), and its description becomes
   * editable. Only a specified mission not yet decided for merge pauses.
   */
  async pauseMission(project: Project, missionId: string, actorId: string): Promise<CommandResult> {
    const mission = await this.store.getMission(missionId);
    if (!mission || mission.projectId !== project.id) throw new CommandError("Unknown mission");
    if (mission.pause) return { ok: true, message: `Mission #${mission.number} is already paused` };
    if (!canPause(mission)) return { ok: false, message: `Mission #${mission.number} cannot be paused while ${mission.status.replaceAll("_", " ")}` };
    const saved = await this.mutateMission(missionId, (current) =>
      canPause(current) && !current.pause ? { ...current, pause: { since: this.now(), by: actorId, description: current.spec!.summary }, updatedAt: this.now() } : undefined,
    );
    if (!saved?.pause) return { ok: false, message: "The mission changed meanwhile; try again" };
    const running = saved.activeRun || developerRunInFlight(saved);
    await this.record(project, saved, "human", `Mission #${saved.number} paused${running ? ": the run in progress ends on its own" : ""}`, "info");
    return { ok: true, message: `Mission #${saved.number} paused: edit its description, then resume it` };
  }

  /** Saves the description of a paused mission as the owner edited it: stored only, no agent runs. */
  async saveMissionDescription(project: Project, missionId: string, description: string): Promise<CommandResult> {
    const mission = await this.store.getMission(missionId);
    if (!mission || mission.projectId !== project.id) throw new CommandError("Unknown mission");
    const text = description.trim();
    if (!text) return { ok: false, message: "Write a description" };
    if (text.length > MISSION_DESCRIPTION_MAX_CHARS) return { ok: false, message: `Keep the description under ${MISSION_DESCRIPTION_MAX_CHARS} characters` };
    if (!mission.pause) return { ok: false, message: `Pause Mission #${mission.number} before editing its description` };
    const saved = await this.mutateMission(missionId, (current) => (current.pause ? { ...current, pause: { ...current.pause, description: text }, updatedAt: this.now() } : undefined));
    if (saved?.pause?.description !== text) return { ok: false, message: "The mission changed meanwhile; try again" };
    return { ok: true, message: "Description saved: resume the mission to send it to the Product Owner" };
  }

  /**
   * The owner's Resume: the Product Owner reviews the edited description
   * before any further agent work. Approved: the description becomes the
   * specification's, the pause lifts and the mission goes on from its step
   * (with only the developer changes the difference needs, when it was in
   * development). Rejected: still paused, with the reason. Clarification: still
   * paused, with a decision for the owner whose answer starts a new review.
   */
  async resumeMission(project: Project, missionId: string): Promise<CommandResult> {
    const mission = await this.store.getMission(missionId);
    if (!mission || mission.projectId !== project.id) throw new CommandError("Unknown mission");
    const pause = mission.pause;
    if (!pause) return { ok: true, message: `Mission #${mission.number} is not paused` };
    if (pause.decisionId) return { ok: false, message: "Answer the Product Owner's question in Needs your attention first" };
    if (this.agentAtWork(mission) || developerRunInFlight(mission)) {
      return { ok: false, message: `An agent is still working on Mission #${mission.number}: resume it once its run ends` };
    }
    if (!mission.spec) return this.applyDescriptionReview(project, mission, { outcome: "approved", reason: "No specification yet: the description is taken as written.", developerInstructions: "" });
    const { spec } = mission;
    const answers = pause.answers ?? [];
    // One review for this wording and these answers: an edit meanwhile gets its own.
    const wording = createHash("sha256").update(JSON.stringify([pause.description, answers])).digest("hex").slice(0, 16);
    const step = await this.plan.step({ scope: `mission:${mission.id}:description:${wording}`, ownerId: project.ownerId, projectId: project.id, role: "product_owner", resume: { operation: "description", args: [project.id, mission.id] } });
    let review: DescriptionReviewOutput | undefined;
    try {
      review = await step.run(() => this.reviewDescription(project, mission, spec, pause.description, answers));
    } catch (error) {
      if (!(error instanceof PlanPendingError)) throw error;
      return { ok: true, message: `The Product Owner is reviewing the description. ${error.message}` };
    }
    if (!review) return { ok: false, message: "The Product Owner could not review the description; try again" };
    await this.record(project, mission, "human", `Resumed Mission #${mission.number}: its description goes to the Product Owner`, "info");
    return this.applyDescriptionReview(project, mission, review);
  }

  /** The owner answered the Product Owner's question on an edited description: kept with the pause, then the description is reviewed again. */
  private async answerDescriptionClarification(project: Project, mission: Mission, decision: Decision, text: string): Promise<CommandResult> {
    const saved = await this.mutateMission(mission.id, (current) =>
      current.pause?.decisionId === decision.id ? { ...current, pause: { ...current.pause, decisionId: undefined, answers: [...(current.pause.answers ?? []), { question: decision.question, answer: text }] }, updatedAt: this.now() } : undefined,
    );
    if (!saved?.pause || saved.pause.decisionId) return { ok: true, message: "Noted" };
    await this.record(project, saved, "human", `Answered the Product Owner on Mission #${saved.number}'s description: ${text}`, "info");
    return this.resumeMission(project, saved.id);
  }

  /** The Product Owner's review of an edited description, recorded as its run; undefined when it failed. Without a review method, accepted as written. */
  private async reviewDescription(project: Project, mission: Mission, spec: MissionSpec, description: string, answers: Array<{ question: string; answer: string }>): Promise<DescriptionReviewOutput | undefined> {
    const productOwner = this.agents.resolve(project, "product_owner");
    if (!productOwner.ok) return undefined;
    if (!productOwner.provider.reviewMissionDescription) return { outcome: "approved", reason: "Accepted as written: the Product Owner's seat does not review descriptions.", developerInstructions: "" };
    const run: AgentRun = {
      id: this.newId(),
      projectId: project.id,
      missionId: mission.id,
      role: "product_owner",
      agentId: productOwner.agent.id,
      model: productOwner.model,
      status: "running",
      activity: "Reviewing the edited description",
      startedAt: this.startedAt(),
    };
    await this.store.saveRun(run);
    const meter = this.usageMeter();
    try {
      const output = await productOwner.provider.reviewMissionDescription(
        { project, assignment: productOwner.assignment, model: productOwner.model, github: this.github(project), onUsage: meter.onUsage },
        {
          mission,
          spec,
          description,
          answers,
          ...(mission.pullRequest ? { pullRequest: { number: mission.pullRequest.number, title: mission.pullRequest.title, files: mission.pullRequest.files } } : {}),
        },
      );
      await this.store.saveRun({ ...run, status: "succeeded", summary: `${output.outcome}: ${output.reason}`, usage: meter.usage(), finishedAt: this.now() });
      return output;
    } catch (error) {
      const message = errorMessage(error);
      this.log("warn", "description_review_failed", { missionId: mission.id, message });
      await this.store.saveRun({ ...run, status: "failed", error: message, usage: meter.usage(), finishedAt: this.now() });
      return undefined;
    }
  }

  private async applyDescriptionReview(project: Project, mission: Mission, review: DescriptionReviewOutput): Promise<CommandResult> {
    const since = mission.pause!.since;
    const samePause = (current: Mission) => current.pause?.since === since && !current.pause.decisionId;
    if (review.outcome === "rejected") {
      const saved = await this.mutateMission(mission.id, (current) => (samePause(current) ? { ...current, pause: { ...current.pause!, review: { outcome: "rejected", reason: review.reason, at: this.now() } }, updatedAt: this.now() } : undefined));
      if (saved?.pause?.review?.reason !== review.reason) return { ok: false, message: "The mission changed meanwhile; try again" };
      await this.record(project, saved, "product_owner", `Rejected the edited description of Mission #${saved.number}: ${review.reason}`, "warning");
      return { ok: false, message: `The Product Owner rejected the description: ${review.reason}` };
    }
    if (review.outcome === "clarification") {
      const decision = this.newDecision(project, mission, "clarification", review.reason, [], { allowFreeText: true, context: `Mission #${mission.number} stays paused until you answer: the Product Owner then reviews its edited description again.\n\n${mission.pause!.description}` });
      const saved = await this.mutateMission(mission.id, (current) =>
        samePause(current) ? { ...current, pause: { ...current.pause!, decisionId: decision.id, review: { outcome: "clarification", reason: review.reason, at: this.now() } }, updatedAt: this.now() } : undefined,
      );
      if (saved?.pause?.decisionId !== decision.id) return { ok: false, message: "The mission changed meanwhile; try again" };
      await this.store.saveDecision(decision);
      await this.record(project, saved, "product_owner", `Mission #${saved.number} needs your decision: ${decision.question}`, "attention");
      return { ok: false, message: `The Product Owner needs a detail first: ${review.reason}` };
    }
    const saved = await this.mutateMission(mission.id, (current) => (samePause(current) ? this.approvedDescription(current, review.developerInstructions) : undefined));
    if (!saved || saved.pause) return { ok: false, message: "The mission changed meanwhile; try again" };
    const github = this.github(project);
    if (github && saved.issue) {
      try {
        const dependencies = saved.dependsOn.length ? briefDependencies(saved, project, await this.store.listMissions(project.id)) : [];
        // Without mentions: rewriting the issue must not start an agent on GitHub.
        await github.updateIssue(saved.issue.number, { body: withoutAgentMentions(issueBody(saved, dependencies, project)) });
      } catch (error) {
        this.log("warn", "issue_sync_failed", { missionId: saved.id, message: errorMessage(error) });
      }
    }
    await this.record(project, saved, "product_owner", `Approved the edited description of Mission #${saved.number}: ${review.reason}${review.developerInstructions ? ` · For the developer: ${review.developerInstructions}` : ""}`, "info");
    return { ok: true, message: `Mission #${saved.number} resumes` };
  }

  /**
   * The approved description written to the specification and the pause
   * lifted. When the Product Owner has instructions for the developer and
   * development is under way, they are the next round, granted past the
   * correction limit; before the first hand-over, they join its feedback.
   */
  private approvedDescription(current: Mission, instructions: string): Mission {
    const description = current.pause!.description;
    const next: Mission = { ...current, pause: undefined, spec: current.spec ? { ...current.spec, summary: description } : current.spec, updatedAt: this.now() };
    if (!instructions || next.status === "ready") return next;
    const feedback = `The owner changed the mission's description; the Product Owner asks only for this change: ${instructions}`;
    const granted = { corrections: next.corrections + 1, correctionAllowance: (next.correctionAllowance ?? 0) + 1, feedback: [feedback] };
    if (next.status === "testing") return this.event({ ...next, ...granted }, { type: "qa_failed", reason: "The edited description sent to the developer" });
    if (next.status === "review") return this.event({ ...next, ...granted }, { type: "changes_requested", reason: "The edited description sent to the developer" });
    if (next.status === "in_progress" && next.dispatch?.round === next.corrections) return { ...next, ...granted };
    return { ...next, feedback: [...next.feedback, feedback] };
  }

  async cancelMission(project: Project, missionId: string, reason = "Cancelled by you"): Promise<void> {
    const cancelled = await this.mutateMission(missionId, (current) => (canApply(current, "cancel") ? this.event(current, { type: "cancel", reason }) : undefined));
    if (!cancelled || cancelled.status !== "cancelled") return;
    for (const decision of await this.store.listDecisions([project.id], { missionId, status: "open" })) {
      await this.store.saveDecision({ ...decision, status: "resolved", answer: { text: "Mission cancelled" }, resolvedAt: this.now() });
    }
    if (cancelled.releaseId) {
      await this.mutateRelease(cancelled.releaseId, (current) => (current.status === "released" ? undefined : { ...current, missionIds: current.missionIds.filter((id) => id !== missionId), notes: undefined }));
    }
    const github = this.github(project);
    if (github && cancelled.issue) {
      try {
        await github.comment(cancelled.issue.number, withoutAgentMentions(`${reason} in Kairen.`));
        await github.updateIssue(cancelled.issue.number, { state: "closed" });
      } catch (error) {
        this.log("warn", "issue_close_failed", { missionId, message: errorMessage(error) });
      }
    }
    await this.record(project, cancelled, "human", `Mission #${cancelled.number} cancelled: ${reason}`, "info");
    if (github) await this.cleanUpCancelledMission(project, cancelled, github);
  }

  /** Closes the cancelled mission's open pull request (unmerged) and deletes its branch; a GitHub failure is logged and recorded, never thrown. */
  private async cleanUpCancelledMission(project: Project, mission: Mission, github: GitHubPort): Promise<void> {
    const done: string[] = [];
    const failed: string[] = [];
    const pullRequest = mission.pullRequest;
    if (pullRequest && pullRequest.state === "open") {
      try {
        await github.closePullRequest(pullRequest.number);
        done.push(`closed pull request #${pullRequest.number}`);
      } catch (error) {
        failed.push(`could not close pull request #${pullRequest.number}`);
        this.log("warn", "cancel_pr_close_failed", { missionId: mission.id, message: errorMessage(error) });
      }
    }
    const branch = mission.branch ?? pullRequest?.branch;
    if (branch && branch !== (project.repository?.defaultBranch ?? "main")) {
      try {
        await github.deleteBranch(branch);
        done.push(`deleted branch ${branch}`);
      } catch (error) {
        failed.push(`could not delete branch ${branch}`);
        this.log("warn", "cancel_branch_delete_failed", { missionId: mission.id, message: errorMessage(error) });
      }
    }
    if (done.length === 0 && failed.length === 0) return;
    const text = [...done, ...failed].join(", ");
    await this.record(project, mission, "kairen", `Mission #${mission.number} cleanup on GitHub: ${text}`, failed.length > 0 ? "warning" : "info");
  }

  async setDependencies(project: Project, missionId: string, dependsOn: string[]): Promise<void> {
    const missions = await this.store.listMissions(project.id);
    const ids = new Set(missions.map((mission) => mission.id));
    const wanted = [...new Set(dependsOn)].filter((id) => id !== missionId && ids.has(id));
    // Refuse cycles: nothing wanted may (transitively) depend on this mission.
    const byId = new Map(missions.map((mission) => [mission.id, mission]));
    const reaches = (from: string, target: string, seen = new Set<string>()): boolean => {
      if (from === target) return true;
      if (seen.has(from)) return false;
      seen.add(from);
      return (byId.get(from)?.dependsOn ?? []).some((next) => reaches(next, target, seen));
    };
    const cyclic = wanted.find((id) => reaches(id, missionId));
    if (cyclic) throw new CommandError(`Mission #${byId.get(cyclic)?.number} already depends on this mission`);
    await this.mutateMission(missionId, (current) => ({ ...current, dependsOn: wanted, updatedAt: this.now() }));
  }
}
