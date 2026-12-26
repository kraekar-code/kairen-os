/**
 * Explorations, in `explorations/`. The desk is a chain of classes, each
 * extending the one before it, from `base.ts` to `marathon.ts`, which holds the
 * finished `ExplorationDesk`.
 */

export { MAX_MISSION_MOCKUPS } from "./domain/mockups";
export { conversationForModel, ExplorationError, explorationImages, explorationMockups, type ExplorationNextAction, explorationNextAction, MAX_EXPLORATION_MESSAGE, type MissionDraftInput, NEXT_ACTIONS } from "./explorations/shared";
export { citedPaths, EXPLORER_FILE_CHARS, EXPLORER_TOTAL_CHARS, EXPLORER_TOTAL_FILES, filesForDrawing, importedPaths, type ReadingBudget, readingBudget, readRepositoryFiles } from "./explorations/repository-files";
export { chosenMockups, IdeaConvertedError, type PlanInput } from "./explorations/deciding";
export { type ExplorationActivity, explorationActivity, type ExplorationDeskOptions } from "./explorations/base";
export { backlogItemQuestion, backlogItemRequest, blockerDossierQuestion, coachActionIdea, coachActionQuestion, explorationDiagnosis, explorationRequest, EXPLORER_DOSSIER_CHARS, EXPLORER_DOSSIER_FILES, frictionLeadIdea, frictionLeadQuestion, ideaMissionDraft } from "./explorations/questions";
export { ExplorationDesk } from "./explorations/marathon";
export type { AnalysisRequest, ExtensionAnalysisRequest } from "./explorations/analyses";
