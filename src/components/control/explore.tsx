"use client";

/**
 * An exploration's page, in `explore/`.
 */

export { CollapsibleHistory, type ConversationEndScope, DiagnosisDossier, FOLLOW_THRESHOLD_PX, JUMP_DOCK_OFFSET, JumpToLatest, QuestionForm, ReadFiles, scrollBehavior, watchConversationEnd } from "./explore/conversation";
export { DecisionActions, DecisionLock } from "./explore/shared";
export { DirectionField, DraftForm, DraftMissionButton, DraftModeChoice, type MockupChoice, MockupPicker } from "./explore/drafts";
export { DeleteExplorationDialog, ExplorationActivityBadge, ExplorationNextActionBadge, ExplorationStateBanner, NEXT_ACTION_LABEL, SaveIdeaButton, SetAsideButton } from "./explore/status";
export { choosePath, NextStepPanel, type NextStepState, nextStepState, type PathChoice, PathChooserView, PathDecision, type PathEvent, resolvedPath } from "./explore/next-step";
