"use server";

import type { ActionState } from "@/components/control/action-state";
import { track } from "./action-helpers";
import * as commands from "./actions-impl";

/**
 * Every command of the control center (see `actions-impl.ts`), each wrapped
 * in the server-side usage journal: one UsageEvent per call, with the action's
 * name, its target ids, its outcome and its duration, and never what the owner
 * typed. The event is written after the response when `after` is available.
 */

export type { ActionState };

// ----- projects ----------------------------------------------------------------------

export async function createProjectAction(...args: Parameters<typeof commands.createProjectAction>): Promise<ActionState> {
  return track("createProjectAction", {}, () => commands.createProjectAction(...args));
}

export async function updateProjectAction(...args: Parameters<typeof commands.updateProjectAction>): Promise<ActionState> {
  return track("updateProjectAction", { projectSlug: args[0] }, () => commands.updateProjectAction(...args));
}

export async function refreshDesignSystemAction(...args: Parameters<typeof commands.refreshDesignSystemAction>): Promise<ActionState> {
  return track("refreshDesignSystemAction", { projectSlug: args[0] }, () => commands.refreshDesignSystemAction(...args));
}

export async function createDesignSystemMissionAction(...args: Parameters<typeof commands.createDesignSystemMissionAction>): Promise<ActionState> {
  return track("createDesignSystemMissionAction", { projectSlug: args[0] }, () => commands.createDesignSystemMissionAction(...args));
}

export async function createDesignSystemUpdateMissionAction(...args: Parameters<typeof commands.createDesignSystemUpdateMissionAction>): Promise<ActionState> {
  return track("createDesignSystemUpdateMissionAction", { projectSlug: args[0] }, () => commands.createDesignSystemUpdateMissionAction(...args));
}

export async function saveArticleAction(...args: Parameters<typeof commands.saveArticleAction>): Promise<ActionState> {
  return track("saveArticleAction", {}, () => commands.saveArticleAction(...args));
}

export async function suggestSkillsAction(...args: Parameters<typeof commands.suggestSkillsAction>): Promise<ActionState> {
  return track("suggestSkillsAction", {}, () => commands.suggestSkillsAction(...args));
}

export async function addSuggestedSkillAction(...args: Parameters<typeof commands.addSuggestedSkillAction>): Promise<ActionState> {
  return track("addSuggestedSkillAction", {}, () => commands.addSuggestedSkillAction(...args));
}

export async function dismissSuggestedSkillAction(...args: Parameters<typeof commands.dismissSuggestedSkillAction>): Promise<ActionState> {
  return track("dismissSuggestedSkillAction", {}, () => commands.dismissSuggestedSkillAction(...args));
}

export async function setArticleRoleAction(...args: Parameters<typeof commands.setArticleRoleAction>): Promise<ActionState> {
  return track("setArticleRoleAction", {}, () => commands.setArticleRoleAction(...args));
}

export async function deleteArticleAction(...args: Parameters<typeof commands.deleteArticleAction>): Promise<ActionState> {
  return track("deleteArticleAction", {}, () => commands.deleteArticleAction(...args));
}

export async function updateSeatInstructionsAction(...args: Parameters<typeof commands.updateSeatInstructionsAction>): Promise<ActionState> {
  return track("updateSeatInstructionsAction", {}, () => commands.updateSeatInstructionsAction(...args));
}

export async function acceptVeqiInstructionsAction(...args: Parameters<typeof commands.acceptVeqiInstructionsAction>): Promise<ActionState> {
  return track("acceptVeqiInstructionsAction", {}, () => commands.acceptVeqiInstructionsAction(...args));
}

export async function updateCommunicationAction(...args: Parameters<typeof commands.updateCommunicationAction>): Promise<ActionState> {
  return track("updateCommunicationAction", {}, () => commands.updateCommunicationAction(...args));
}

export async function saveVeqiPersonalityAction(...args: Parameters<typeof commands.saveVeqiPersonalityAction>): Promise<ActionState> {
  return track("saveVeqiPersonalityAction", {}, () => commands.saveVeqiPersonalityAction(...args));
}

export async function saveVeqiVoiceAction(...args: Parameters<typeof commands.saveVeqiVoiceAction>): Promise<ActionState> {
  return track("saveVeqiVoiceAction", {}, () => commands.saveVeqiVoiceAction(...args));
}

export async function saveVeqiInstructionsAction(...args: Parameters<typeof commands.saveVeqiInstructionsAction>): Promise<ActionState> {
  return track("saveVeqiInstructionsAction", {}, () => commands.saveVeqiInstructionsAction(...args));
}

export async function updateSeatAction(...args: Parameters<typeof commands.updateSeatAction>): Promise<ActionState> {
  return track("updateSeatAction", {}, () => commands.updateSeatAction(...args));
}

export async function archiveProjectAction(...args: Parameters<typeof commands.archiveProjectAction>): Promise<ActionState> {
  return track("archiveProjectAction", { projectSlug: args[0] }, () => commands.archiveProjectAction(...args));
}

export async function unarchiveProjectAction(...args: Parameters<typeof commands.unarchiveProjectAction>): Promise<ActionState> {
  return track("unarchiveProjectAction", { projectSlug: args[0] }, () => commands.unarchiveProjectAction(...args));
}

export async function deleteProjectAction(...args: Parameters<typeof commands.deleteProjectAction>): Promise<ActionState> {
  return track("deleteProjectAction", { projectSlug: args[0] }, () => commands.deleteProjectAction(...args));
}

export async function testGitHubAction(...args: Parameters<typeof commands.testGitHubAction>): Promise<ActionState> {
  return track("testGitHubAction", { projectSlug: args[0] }, () => commands.testGitHubAction(...args));
}

export async function installDeveloperAction(...args: Parameters<typeof commands.installDeveloperAction>): Promise<ActionState> {
  return track("installDeveloperAction", { projectSlug: args[0] }, () => commands.installDeveloperAction(...args));
}

export async function checkDeveloperAction(...args: Parameters<typeof commands.checkDeveloperAction>): Promise<ActionState> {
  return track("checkDeveloperAction", { projectSlug: args[0] }, () => commands.checkDeveloperAction(...args));
}

export async function provisionProjectAction(...args: Parameters<typeof commands.provisionProjectAction>): Promise<ActionState> {
  return track("provisionProjectAction", { projectSlug: args[0] }, () => commands.provisionProjectAction(...args));
}

export async function runBusinessCoachAction(...args: Parameters<typeof commands.runBusinessCoachAction>): Promise<ActionState> {
  return track("runBusinessCoachAction", { projectSlug: args[0] }, () => commands.runBusinessCoachAction(...args));
}

export async function setBacklogItemPriorityAction(...args: Parameters<typeof commands.setBacklogItemPriorityAction>): Promise<ActionState> {
  return track("setBacklogItemPriorityAction", { projectSlug: args[0] }, () => commands.setBacklogItemPriorityAction(...args));
}

export async function runFrictionReviewAction(...args: Parameters<typeof commands.runFrictionReviewAction>): Promise<ActionState> {
  return track("runFrictionReviewAction", {}, () => commands.runFrictionReviewAction(...args));
}

export async function syncProjectAction(...args: Parameters<typeof commands.syncProjectAction>): Promise<void> {
  return track("syncProjectAction", { projectSlug: args[0] }, () => commands.syncProjectAction(...args));
}

// ----- missions ------------------------------------------------------------------------

export async function submitRequestAction(...args: Parameters<typeof commands.submitRequestAction>): Promise<ActionState> {
  return track("submitRequestAction", { projectSlug: args[0] }, () => commands.submitRequestAction(...args));
}

// ----- explorations --------------------------------------------------------------------

export async function startExplorationAction(...args: Parameters<typeof commands.startExplorationAction>): Promise<ActionState> {
  return track("startExplorationAction", { projectSlug: args[0] }, () => commands.startExplorationAction(...args));
}

export async function confirmAssistantProposalAction(...args: Parameters<typeof commands.confirmAssistantProposalAction>): Promise<ActionState> {
  return track("confirmAssistantProposalAction", { projectSlug: args[0] }, () => commands.confirmAssistantProposalAction(...args));
}

export async function exploreCoachActionAction(...args: Parameters<typeof commands.exploreCoachActionAction>): Promise<ActionState> {
  return track("exploreCoachActionAction", { projectSlug: args[0] }, () => commands.exploreCoachActionAction(...args));
}

export async function exploreFrictionLeadAction(...args: Parameters<typeof commands.exploreFrictionLeadAction>): Promise<ActionState> {
  return track("exploreFrictionLeadAction", {}, () => commands.exploreFrictionLeadAction(...args));
}

export async function keepFrictionLeadAction(...args: Parameters<typeof commands.keepFrictionLeadAction>): Promise<ActionState> {
  return track("keepFrictionLeadAction", {}, () => commands.keepFrictionLeadAction(...args));
}

export async function startBacklogAnalysisAction(...args: Parameters<typeof commands.startBacklogAnalysisAction>): Promise<ActionState> {
  return track("startBacklogAnalysisAction", { projectSlug: args[0] }, () => commands.startBacklogAnalysisAction(...args));
}

export async function refreshBacklogAction(...args: Parameters<typeof commands.refreshBacklogAction>): Promise<ActionState> {
  return track("refreshBacklogAction", { projectSlug: args[0] }, () => commands.refreshBacklogAction(...args));
}

export async function exploreBacklogItemAction(...args: Parameters<typeof commands.exploreBacklogItemAction>): Promise<ActionState> {
  return track("exploreBacklogItemAction", { projectSlug: args[0] }, () => commands.exploreBacklogItemAction(...args));
}

export async function diagnoseBlockerAction(...args: Parameters<typeof commands.diagnoseBlockerAction>): Promise<ActionState> {
  return track("diagnoseBlockerAction", { projectSlug: args[0] }, () => commands.diagnoseBlockerAction(...args));
}

export async function applyUnblockPlanAction(...args: Parameters<typeof commands.applyUnblockPlanAction>): Promise<ActionState> {
  return track("applyUnblockPlanAction", { projectSlug: args[0] }, () => commands.applyUnblockPlanAction(...args));
}

export async function draftUnblockFollowUpAction(...args: Parameters<typeof commands.draftUnblockFollowUpAction>): Promise<ActionState> {
  return track("draftUnblockFollowUpAction", { projectSlug: args[0] }, () => commands.draftUnblockFollowUpAction(...args));
}

export async function launchBacklogItemAction(...args: Parameters<typeof commands.launchBacklogItemAction>): Promise<ActionState> {
  return track("launchBacklogItemAction", { projectSlug: args[0] }, () => commands.launchBacklogItemAction(...args));
}

export async function keepCoachActionAction(...args: Parameters<typeof commands.keepCoachActionAction>): Promise<ActionState> {
  return track("keepCoachActionAction", { projectSlug: args[0] }, () => commands.keepCoachActionAction(...args));
}

export async function askExplorationAction(...args: Parameters<typeof commands.askExplorationAction>): Promise<ActionState> {
  return track("askExplorationAction", { projectSlug: args[0], number: args[1] }, () => commands.askExplorationAction(...args));
}

export async function retryExplorationAction(...args: Parameters<typeof commands.retryExplorationAction>): Promise<ActionState> {
  return track("retryExplorationAction", { projectSlug: args[0], number: args[1] }, () => commands.retryExplorationAction(...args));
}

export async function draftExplorationAction(...args: Parameters<typeof commands.draftExplorationAction>): Promise<ActionState> {
  return track("draftExplorationAction", { projectSlug: args[0], number: args[1] }, () => commands.draftExplorationAction(...args));
}

export async function convertExplorationAction(...args: Parameters<typeof commands.convertExplorationAction>): Promise<ActionState> {
  return track("convertExplorationAction", { projectSlug: args[0], number: args[1] }, () => commands.convertExplorationAction(...args));
}

export async function draftExplorationPlanAction(...args: Parameters<typeof commands.draftExplorationPlanAction>): Promise<ActionState> {
  return track("draftExplorationPlanAction", { projectSlug: args[0], number: args[1] }, () => commands.draftExplorationPlanAction(...args));
}

export async function convertExplorationPlanAction(...args: Parameters<typeof commands.convertExplorationPlanAction>): Promise<ActionState> {
  return track("convertExplorationPlanAction", { projectSlug: args[0], number: args[1] }, () => commands.convertExplorationPlanAction(...args));
}

export async function draftMarathonBriefAction(...args: Parameters<typeof commands.draftMarathonBriefAction>): Promise<ActionState> {
  return track("draftMarathonBriefAction", { projectSlug: args[0], number: args[1] }, () => commands.draftMarathonBriefAction(...args));
}

export async function saveMarathonSectionAction(...args: Parameters<typeof commands.saveMarathonSectionAction>): Promise<ActionState> {
  return track("saveMarathonSectionAction", { projectSlug: args[0], number: args[1] }, () => commands.saveMarathonSectionAction(...args));
}

export async function reviseMarathonSectionAction(...args: Parameters<typeof commands.reviseMarathonSectionAction>): Promise<ActionState> {
  return track("reviseMarathonSectionAction", { projectSlug: args[0], number: args[1] }, () => commands.reviseMarathonSectionAction(...args));
}

export async function challengeMarathonBriefAction(...args: Parameters<typeof commands.challengeMarathonBriefAction>): Promise<ActionState> {
  return track("challengeMarathonBriefAction", { projectSlug: args[0], number: args[1] }, () => commands.challengeMarathonBriefAction(...args));
}

export async function launchMarathonAction(...args: Parameters<typeof commands.launchMarathonAction>): Promise<ActionState> {
  return track("launchMarathonAction", { projectSlug: args[0], number: args[1] }, () => commands.launchMarathonAction(...args));
}

export async function acceptMarathonRevisionAction(...args: Parameters<typeof commands.acceptMarathonRevisionAction>): Promise<ActionState> {
  return track("acceptMarathonRevisionAction", { projectSlug: args[0], number: args[1] }, () => commands.acceptMarathonRevisionAction(...args));
}

export async function discardMarathonRevisionAction(...args: Parameters<typeof commands.discardMarathonRevisionAction>): Promise<ActionState> {
  return track("discardMarathonRevisionAction", { projectSlug: args[0], number: args[1] }, () => commands.discardMarathonRevisionAction(...args));
}

export async function launchAnalysisAction(...args: Parameters<typeof commands.launchAnalysisAction>): Promise<ActionState> {
  return track("launchAnalysisAction", { projectSlug: args[0], number: args[1] }, () => commands.launchAnalysisAction(...args));
}

export async function declineAnalysisAction(...args: Parameters<typeof commands.declineAnalysisAction>): Promise<ActionState> {
  return track("declineAnalysisAction", { projectSlug: args[0], number: args[1] }, () => commands.declineAnalysisAction(...args));
}

export async function setCustomersConnectionAction(...args: Parameters<typeof commands.setCustomersConnectionAction>): Promise<ActionState> {
  return track("setCustomersConnectionAction", { projectSlug: args[0] }, () => commands.setCustomersConnectionAction(...args));
}

export async function testCustomersConnectionAction(...args: Parameters<typeof commands.testCustomersConnectionAction>): Promise<ActionState> {
  return track("testCustomersConnectionAction", { projectSlug: args[0] }, () => commands.testCustomersConnectionAction(...args));
}

export async function saveIdeaAction(...args: Parameters<typeof commands.saveIdeaAction>): Promise<ActionState> {
  return track("saveIdeaAction", { projectSlug: args[0], number: args[1] }, () => commands.saveIdeaAction(...args));
}

export async function launchIdeaAction(...args: Parameters<typeof commands.launchIdeaAction>): Promise<ActionState> {
  return track("launchIdeaAction", { ideaId: args[0] }, () => commands.launchIdeaAction(...args));
}

export async function createMissionFromIdeaAction(...args: Parameters<typeof commands.createMissionFromIdeaAction>): Promise<ActionState> {
  return track("createMissionFromIdeaAction", { ideaId: args[0] }, () => commands.createMissionFromIdeaAction(...args));
}

export async function deleteIdeaAction(...args: Parameters<typeof commands.deleteIdeaAction>): Promise<ActionState> {
  return track("deleteIdeaAction", { ideaId: args[0] }, () => commands.deleteIdeaAction(...args));
}

// ----- idea sessions -------------------------------------------------------------------

export async function createIdeaSessionAction(...args: Parameters<typeof commands.createIdeaSessionAction>): Promise<ActionState & { id?: string }> {
  return track("createIdeaSessionAction", {}, () => commands.createIdeaSessionAction(...args));
}

export async function editIdeaBriefSectionAction(...args: Parameters<typeof commands.editIdeaBriefSectionAction>): Promise<ActionState> {
  return track("editIdeaBriefSectionAction", {}, () => commands.editIdeaBriefSectionAction(...args));
}

export async function applyIdeaBriefProposalAction(...args: Parameters<typeof commands.applyIdeaBriefProposalAction>): Promise<ActionState> {
  return track("applyIdeaBriefProposalAction", {}, () => commands.applyIdeaBriefProposalAction(...args));
}

export async function validateIdeaStackAction(...args: Parameters<typeof commands.validateIdeaStackAction>): Promise<ActionState> {
  return track("validateIdeaStackAction", {}, () => commands.validateIdeaStackAction(...args));
}

export async function launchIdeaProjectAction(...args: Parameters<typeof commands.launchIdeaProjectAction>): Promise<ActionState> {
  return track("launchIdeaProjectAction", {}, () => commands.launchIdeaProjectAction(...args));
}

export async function decideConceptAction(...args: Parameters<typeof commands.decideConceptAction>): Promise<ActionState> {
  return track("decideConceptAction", {}, () => commands.decideConceptAction(...args));
}

export async function launchConceptAction(...args: Parameters<typeof commands.launchConceptAction>): Promise<ActionState> {
  return track("launchConceptAction", {}, () => commands.launchConceptAction(...args));
}

export async function importIdeaLabHistoryAction(...args: Parameters<typeof commands.importIdeaLabHistoryAction>): Promise<ActionState> {
  return track("importIdeaLabHistoryAction", {}, () => commands.importIdeaLabHistoryAction(...args));
}

export async function semanticIdeaLabSearchAction(...args: Parameters<typeof commands.semanticIdeaLabSearchAction>): ReturnType<typeof commands.semanticIdeaLabSearchAction> {
  return track("semanticIdeaLabSearchAction", {}, () => commands.semanticIdeaLabSearchAction(...args));
}

export async function updatePreferenceAction(...args: Parameters<typeof commands.updatePreferenceAction>): Promise<ActionState> {
  return track("updatePreferenceAction", {}, () => commands.updatePreferenceAction(...args));
}

export async function deletePreferenceAction(...args: Parameters<typeof commands.deletePreferenceAction>): Promise<ActionState> {
  return track("deletePreferenceAction", {}, () => commands.deletePreferenceAction(...args));
}

export async function saveIdeaLabThemesAction(...args: Parameters<typeof commands.saveIdeaLabThemesAction>): Promise<ActionState> {
  return track("saveIdeaLabThemesAction", {}, () => commands.saveIdeaLabThemesAction(...args));
}

export async function archiveExplorationAction(...args: Parameters<typeof commands.archiveExplorationAction>): Promise<ActionState> {
  return track("archiveExplorationAction", { projectSlug: args[0], number: args[1] }, () => commands.archiveExplorationAction(...args));
}

export async function deleteExplorationAction(...args: Parameters<typeof commands.deleteExplorationAction>): Promise<ActionState> {
  return track("deleteExplorationAction", { projectSlug: args[0], number: args[1] }, () => commands.deleteExplorationAction(...args));
}

export async function confirmDeleteExplorationAction(...args: Parameters<typeof commands.confirmDeleteExplorationAction>): Promise<ActionState> {
  return track("confirmDeleteExplorationAction", { projectSlug: args[0], number: args[1] }, () => commands.confirmDeleteExplorationAction(...args));
}

export async function confirmDeleteMissionAction(...args: Parameters<typeof commands.confirmDeleteMissionAction>): Promise<ActionState> {
  return track("confirmDeleteMissionAction", { projectSlug: args[0], number: args[1] }, () => commands.confirmDeleteMissionAction(...args));
}

export async function reopenExplorationAction(...args: Parameters<typeof commands.reopenExplorationAction>): Promise<ActionState> {
  return track("reopenExplorationAction", { projectSlug: args[0], number: args[1] }, () => commands.reopenExplorationAction(...args));
}

export async function answerDecisionAction(...args: Parameters<typeof commands.answerDecisionAction>): Promise<ActionState> {
  return track("answerDecisionAction", { decisionId: args[0] }, () => commands.answerDecisionAction(...args));
}

export async function setMissionModeAction(...args: Parameters<typeof commands.setMissionModeAction>): Promise<ActionState> {
  return track("setMissionModeAction", { projectSlug: args[0], number: args[1] }, () => commands.setMissionModeAction(...args));
}

export async function pauseMissionAction(...args: Parameters<typeof commands.pauseMissionAction>): Promise<ActionState> {
  return track("pauseMissionAction", { projectSlug: args[0], number: args[1] }, () => commands.pauseMissionAction(...args));
}

export async function saveMissionDescriptionAction(...args: Parameters<typeof commands.saveMissionDescriptionAction>): Promise<ActionState> {
  return track("saveMissionDescriptionAction", { projectSlug: args[0], number: args[1] }, () => commands.saveMissionDescriptionAction(...args));
}

export async function resumeMissionAction(...args: Parameters<typeof commands.resumeMissionAction>): Promise<ActionState> {
  return track("resumeMissionAction", { projectSlug: args[0], number: args[1] }, () => commands.resumeMissionAction(...args));
}

export async function setWorkflowChangesAction(...args: Parameters<typeof commands.setWorkflowChangesAction>): Promise<ActionState> {
  return track("setWorkflowChangesAction", { projectSlug: args[0], number: args[1] }, () => commands.setWorkflowChangesAction(...args));
}

export async function cancelMissionAction(...args: Parameters<typeof commands.cancelMissionAction>): Promise<void> {
  return track("cancelMissionAction", { projectSlug: args[0], number: args[1] }, () => commands.cancelMissionAction(...args));
}

export async function unblockDevelopmentAction(...args: Parameters<typeof commands.unblockDevelopmentAction>): Promise<ActionState> {
  return track("unblockDevelopmentAction", { projectSlug: args[0], number: args[1] }, () => commands.unblockDevelopmentAction(...args));
}

export async function recordMergedPullRequestAction(...args: Parameters<typeof commands.recordMergedPullRequestAction>): Promise<ActionState> {
  return track("recordMergedPullRequestAction", { projectSlug: args[0], number: args[1] }, () => commands.recordMergedPullRequestAction(...args));
}

// ----- merge and release ---------------------------------------------------------------

export async function executeMergeAction(...args: Parameters<typeof commands.executeMergeAction>): Promise<ActionState> {
  return track("executeMergeAction", { projectSlug: args[0], missionId: args[1] }, () => commands.executeMergeAction(...args));
}

export async function coordinateAction(...args: Parameters<typeof commands.coordinateAction>): Promise<ActionState> {
  return track("coordinateAction", { projectSlug: args[0] }, () => commands.coordinateAction(...args));
}

export async function prepareReleaseAction(...args: Parameters<typeof commands.prepareReleaseAction>): Promise<ActionState> {
  return track("prepareReleaseAction", { projectSlug: args[0] }, () => commands.prepareReleaseAction(...args));
}

export async function regenerateNotesAction(...args: Parameters<typeof commands.regenerateNotesAction>): Promise<ActionState> {
  return track("regenerateNotesAction", { projectSlug: args[0] }, () => commands.regenerateNotesAction(...args));
}

export async function approveReleaseAction(...args: Parameters<typeof commands.approveReleaseAction>): Promise<ActionState> {
  return track("approveReleaseAction", { projectSlug: args[0] }, () => commands.approveReleaseAction(...args));
}

export async function publishMajorReleaseAction(...args: Parameters<typeof commands.publishMajorReleaseAction>): Promise<ActionState> {
  return track("publishMajorReleaseAction", { projectSlug: args[0] }, () => commands.publishMajorReleaseAction(...args));
}

export async function planIntoReleaseAction(...args: Parameters<typeof commands.planIntoReleaseAction>): Promise<void> {
  return track("planIntoReleaseAction", { projectSlug: args[0], missionId: args[2] }, () => commands.planIntoReleaseAction(...args));
}

// ----- notifications and push ----------------------------------------------------------

export async function markNotificationReadAction(...args: Parameters<typeof commands.markNotificationReadAction>): Promise<void> {
  return track("markNotificationReadAction", {}, () => commands.markNotificationReadAction(...args));
}

export async function subscribePushAction(...args: Parameters<typeof commands.subscribePushAction>): Promise<boolean> {
  return track("subscribePushAction", {}, () => commands.subscribePushAction(...args));
}

export async function hasPushSubscriptionAction(...args: Parameters<typeof commands.hasPushSubscriptionAction>): Promise<boolean> {
  return track("hasPushSubscriptionAction", {}, () => commands.hasPushSubscriptionAction(...args));
}

export async function unsubscribePushAction(...args: Parameters<typeof commands.unsubscribePushAction>): Promise<void> {
  return track("unsubscribePushAction", {}, () => commands.unsubscribePushAction(...args));
}

export async function markAllNotificationsReadAction(...args: Parameters<typeof commands.markAllNotificationsReadAction>): Promise<void> {
  return track("markAllNotificationsReadAction", {}, () => commands.markAllNotificationsReadAction(...args));
}

export async function renameDeliverableAction(...args: Parameters<typeof commands.renameDeliverableAction>): Promise<ActionState> {
  return track("renameDeliverableAction", { projectSlug: args[0] }, () => commands.renameDeliverableAction(...args));
}

export async function setDeliverableReleaseFlagAction(...args: Parameters<typeof commands.setDeliverableReleaseFlagAction>): Promise<ActionState> {
  return track("setDeliverableReleaseFlagAction", { projectSlug: args[0] }, () => commands.setDeliverableReleaseFlagAction(...args));
}

export async function toggleFeatureFlagAction(...args: Parameters<typeof commands.toggleFeatureFlagAction>): Promise<ActionState> {
  return track("toggleFeatureFlagAction", { projectSlug: args[0] }, () => commands.toggleFeatureFlagAction(...args));
}

export async function createFlagGroupAction(...args: Parameters<typeof commands.createFlagGroupAction>): Promise<ActionState> {
  return track("createFlagGroupAction", { projectSlug: args[0] }, () => commands.createFlagGroupAction(...args));
}

export async function renameFlagGroupAction(...args: Parameters<typeof commands.renameFlagGroupAction>): Promise<ActionState> {
  return track("renameFlagGroupAction", { projectSlug: args[0] }, () => commands.renameFlagGroupAction(...args));
}

export async function ungroupFlagGroupAction(...args: Parameters<typeof commands.ungroupFlagGroupAction>): Promise<ActionState> {
  return track("ungroupFlagGroupAction", { projectSlug: args[0] }, () => commands.ungroupFlagGroupAction(...args));
}

export async function acceptFlagGroupProposalAction(...args: Parameters<typeof commands.acceptFlagGroupProposalAction>): Promise<ActionState> {
  return track("acceptFlagGroupProposalAction", { projectSlug: args[0] }, () => commands.acceptFlagGroupProposalAction(...args));
}

export async function dismissFlagGroupProposalAction(...args: Parameters<typeof commands.dismissFlagGroupProposalAction>): Promise<ActionState> {
  return track("dismissFlagGroupProposalAction", { projectSlug: args[0] }, () => commands.dismissFlagGroupProposalAction(...args));
}

export async function refreshFeatureFlagsAction(...args: Parameters<typeof commands.refreshFeatureFlagsAction>): Promise<ActionState> {
  return track("refreshFeatureFlagsAction", { projectSlug: args[0] }, () => commands.refreshFeatureFlagsAction(...args));
}

export async function acceptFlagAdditionProposalAction(...args: Parameters<typeof commands.acceptFlagAdditionProposalAction>): Promise<ActionState> {
  return track("acceptFlagAdditionProposalAction", { projectSlug: args[0] }, () => commands.acceptFlagAdditionProposalAction(...args));
}

export async function dismissFlagAdditionProposalAction(...args: Parameters<typeof commands.dismissFlagAdditionProposalAction>): Promise<ActionState> {
  return track("dismissFlagAdditionProposalAction", { projectSlug: args[0] }, () => commands.dismissFlagAdditionProposalAction(...args));
}

export async function moveMissionToDeliverableAction(...args: Parameters<typeof commands.moveMissionToDeliverableAction>): Promise<ActionState> {
  return track("moveMissionToDeliverableAction", { projectSlug: args[0] }, () => commands.moveMissionToDeliverableAction(...args));
}

// ----- agency profile ----------------------------------------------------------------

export async function updateAgencyDefaultsAction(...args: Parameters<typeof commands.updateAgencyDefaultsAction>): Promise<ActionState> {
  return track("updateAgencyDefaultsAction", {}, () => commands.updateAgencyDefaultsAction(...args));
}

export async function saveLegalEntityAction(...args: Parameters<typeof commands.saveLegalEntityAction>): Promise<ActionState> {
  return track("saveLegalEntityAction", {}, () => commands.saveLegalEntityAction(...args));
}

export async function deleteLegalEntityAction(...args: Parameters<typeof commands.deleteLegalEntityAction>): Promise<ActionState> {
  return track("deleteLegalEntityAction", {}, () => commands.deleteLegalEntityAction(...args));
}

export async function saveStripeConnectionAction(...args: Parameters<typeof commands.saveStripeConnectionAction>): Promise<ActionState> {
  return track("saveStripeConnectionAction", {}, () => commands.saveStripeConnectionAction(...args));
}

export async function deleteStripeConnectionAction(...args: Parameters<typeof commands.deleteStripeConnectionAction>): Promise<ActionState> {
  return track("deleteStripeConnectionAction", {}, () => commands.deleteStripeConnectionAction(...args));
}

export async function updateProjectSaasSettingsAction(...args: Parameters<typeof commands.updateProjectSaasSettingsAction>): Promise<ActionState> {
  return track("updateProjectSaasSettingsAction", { projectSlug: args[0] }, () => commands.updateProjectSaasSettingsAction(...args));
}

export async function updateProjectLogoAction(...args: Parameters<typeof commands.updateProjectLogoAction>): Promise<ActionState> {
  return track("updateProjectLogoAction", { projectSlug: args[0] }, () => commands.updateProjectLogoAction(...args));
}

export async function updateProjectFaviconAction(...args: Parameters<typeof commands.updateProjectFaviconAction>): Promise<ActionState> {
  return track("updateProjectFaviconAction", { projectSlug: args[0] }, () => commands.updateProjectFaviconAction(...args));
}

export async function launchSaasAction(...args: Parameters<typeof commands.launchSaasAction>): Promise<ActionState> {
  return track("launchSaasAction", { projectSlug: args[0] }, () => commands.launchSaasAction(...args));
}

export async function saveVeqiModelAction(...args: Parameters<typeof commands.saveVeqiModelAction>): Promise<ActionState> {
  return track("saveVeqiModelAction", {}, () => commands.saveVeqiModelAction(...args));
}

export async function setAiModeAction(...args: Parameters<typeof commands.setAiModeAction>): Promise<ActionState> {
  return track("setAiModeAction", {}, () => commands.setAiModeAction(...args));
}

export async function saveAiKeyAction(...args: Parameters<typeof commands.saveAiKeyAction>): Promise<ActionState> {
  return track("saveAiKeyAction", {}, () => commands.saveAiKeyAction(...args));
}

export async function saveCompatibleAction(...args: Parameters<typeof commands.saveCompatibleAction>): Promise<ActionState> {
  return track("saveCompatibleAction", {}, () => commands.saveCompatibleAction(...args));
}

export async function removeCompatibleAction(...args: Parameters<typeof commands.removeCompatibleAction>): Promise<ActionState> {
  return track("removeCompatibleAction", {}, () => commands.removeCompatibleAction(...args));
}

export async function invitePersonAction(...args: Parameters<typeof commands.invitePersonAction>): Promise<ActionState> {
  return track("invitePersonAction", {}, () => commands.invitePersonAction(...args));
}

export async function disconnectAppAction(...args: Parameters<typeof commands.disconnectAppAction>): Promise<ActionState> {
  return track("disconnectAppAction", {}, () => commands.disconnectAppAction(...args));
}

export async function removePersonAction(...args: Parameters<typeof commands.removePersonAction>): Promise<ActionState> {
  return track("removePersonAction", {}, () => commands.removePersonAction(...args));
}

export async function removeAiKeyAction(...args: Parameters<typeof commands.removeAiKeyAction>): Promise<ActionState> {
  return track("removeAiKeyAction", {}, () => commands.removeAiKeyAction(...args));
}
