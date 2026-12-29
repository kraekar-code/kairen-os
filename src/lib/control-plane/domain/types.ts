/**
 * The control plane's domain model (docs/control-center/architecture.md §C),
 * in `types/`: one file per area.
 * 
 * Kairen stores orchestration state only. Engineering artifacts — issues,
 * branches, pull requests, CI, releases — live on GitHub; a mission keeps
 * references to them (numbers, URLs, file lists, verdicts), never copies.
 */

/**
 * Veqi's personality is defined once, in Veqi Core (src/veqi/core/types.ts);
 * Kairen's Assistant seat keeps a copy while Kairen still edits it.
 */
export {
  VEQI_PERSONALITY_PRESETS,
  VEQI_PERSONALITY_SLIDERS,
  VEQI_CUSTOM_INSTRUCTIONS_MAX_CHARS,
  type VeqiPersonalityPreset,
  type VeqiPersonalitySlider,
  type VeqiPersonality,
} from "@/veqi/core/types";
export type { ISODateTime } from "./types/common";
export { AGENT_ARTICLE_KINDS, AGENT_EFFORTS, AGENT_ROLES, type AgentArticle, type AgentArticleKind, type AgentEffort, type AgentProviderId, type AgentRole, type BranchEvent, type BranchEventKind, type ChannelNumber, COMMUNICATION_CHANNELS, type CommunicationChannel, type CommunicationPreferences, type MessagingChannel, type ModelCall, type Notification, NOTIFICATION_PRIORITIES, type NotificationPriority, type OwnerSettings, type OwnerTeam, type PreferredChannel, type ProjectVisit, type PushSubscriptionRecord, type SeatArticle, type SkillEvidence, type SkillLearning, type SkillSuggestion, SEAT_INSTRUCTIONS_MAX_CHARS, type TeamAssignment, TELEGRAM_NOTIFICATION_TYPES, type TelegramNotificationType, type UsageEvent, type UsageOutcome, type UsageTarget, VEQI_AGENT, type VeqiChannel } from "./types/agents";
export { type AutopilotState, BUSINESS_CONTEXT_FIELD_MAX_CHARS, BUSINESS_STAGES, type BusinessContext, type BusinessStage, type CoordinatedMergeOrder, type CoreProjectSettings, DEFAULT_DESIGN_SYSTEM_PATH, DESIGN_SYSTEM_MAX_CHARS, type DesignSystemSnapshot, type DesignSystemStatus, DEVELOPER_BILLINGS, type DeveloperBilling, type FlagAdditionProposal, type FlagGroup, type FlagGroupProposal, type MergePolicy, MISSION_MODES, MISSION_TRACKS, type MissionMode, type MissionTrack, PATCH_RELEASE_CADENCES, type PatchReleaseCadence, patchReleaseCadenceOf, type Project, PROJECT_DOCUMENT_MAX_CHARS, PROJECT_IMAGE_FIELD, PROJECT_IMAGE_KINDS, type ProjectCoordination, type ProjectDocumentationUpdate, type ProjectImageKind, type ProjectProvisioning, type ProjectProvisioningUpdate, type ProjectSettings, type ProjectStatus, type ProposedFlagChange, PROVISIONING_STEP_STATUSES, PROVISIONING_STEPS, provisioningOf, type ProvisioningStep, type ProvisioningStepState, type ProvisioningStepStatus, type ReleasePolicy, type RepositoryRef, type StaleDesignSystemPullRequest } from "./types/projects";
export { type ActiveRun, type AgentRetry, type BaseRedRecord, type BlockerKind, type CheckState, type CorrectionHistoryEntry, type DescriptionReviewOutcome, type DevelopmentDispatchRecord, type DispatchSupervision, FLAG_NAME_MAX_LENGTH, FLAG_NAME_PATTERN, FLAG_NAME_RULE, flagNameError, type InstructionThreadEntry, isFlagName, type MergeConflictRecord, type Mission, MISSION_DESCRIPTION_MAX_CHARS, MISSION_SIZES, MISSION_STATUSES, type MissionAttachment, type MissionBlocker, type MissionPause, type MissionPriority, type MissionSize, type MissionSpec, type MissionSplitPart, type MissionSplitProposal, type MissionStatus, type MissionType, type MissionWaiting, PAUSABLE_STATUSES, type PendingVerdict, type PullRequestRef, type QaScreenshot, type ReviewVerdict, type RunnerDispatch, type StatusChange, type ValidationVerdict } from "./types/missions";
export { type Activity, type ActivityActor, type ActivityTone, type AgentRun, type AgentRunStatus, type Decision, type DecisionKind, type DecisionOption, type DeveloperUsage, type DeveloperUsageReport, type RunArticle, LAUNCH_QUESTION_TOPICS, type LaunchQuestionRecord, type LaunchQuestionTopic, type RunOutcome, type TokenUsage } from "./types/runs";
export { ANALYSIS_STATUSES, type AnalysisProposal, type AnalysisStatus, type Exploration, EXPLORATION_STATUSES, type ExplorationAnalysis, type ExplorationDiagnosis, type ExplorationDraft, type ExplorationListing, type ExplorationMessage, type ExplorationMockup, type ExplorationPlan, type ExplorationPlanItem, type ExplorationStatus, type Idea, IDEA_SESSION_STATUSES, IDEA_STATUSES, type IdeaSession, type IdeaSessionLaunch, type IdeaSessionMessage, type IdeaSessionStatus, type IdeaStatus, type MockupScreen, mockupScreenKey, type MockupVersion, type MockupVersionDraft, type WebSource } from "./types/explorations";
export type { Deliverable, DeliverableSource, DocumentationJob, DocumentationUpdateProposal, DocumentChange, Release, ReleasePlan, ReleaseStatus } from "./types/releases";
export { AUDIT_CONFIDENCES, AUDIT_PRIORITIES, AUDIT_ROLES, AUDIT_SEVERITIES, AUDIT_VERDICTS, type AuditConfidence, type AuditPriority, type AuditRole, type AuditRun, type AuditSeverity, type AuditVerdict, BACKLOG_ITEM_STATUSES, BACKLOG_PRIORITIES, type BacklogAudit, type BacklogItem, type BacklogItemStatus, type BacklogJob, type BacklogPriority, COACH_ACTION_KINDS, type CoachAction, type CoachActionKind, type CoachRun, type FrictionLead, type FrictionReview } from "./types/backlog";
