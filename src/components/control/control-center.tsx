/**
 * The control center's panels (the dashboard, and the cross-project screens
 * that open them in full). Usage figures always show tokens and cost
 * together, for the period chosen at the top of the screen.
 *
 * The control center's components, in `control-center/`: one file per screen.
 */

export { bucketLabel, formatSpent, ViewAllLink } from "./control-center/shared";
export { ChangeBadge, HealthPill, PeriodSwitch, ProjectAvatar, ProjectBanner, ProjectCard, ProjectViewSwitch, sparkSeries } from "./control-center/projects";
export { AgentCards, AgentsTeam, rosterCounts, teamRoster } from "./control-center/ai-team";
export { firstSentences, MISSION_STAGES, MissionDescription, MissionDetailLayout, MissionHeading, MissionProgress, MissionReferenceLink, MissionRelationships, missionStageIndex, SplitBadge, SplitParentLink } from "./control-center/mission-detail";
export { MissionsBoard, MissionStats, MODE_LABEL, MODE_TITLE } from "./control-center/missions-board";
export { CompactActivity } from "./control-center/activity";
export { IdeaDetailSkeleton, IdeaDetailView, IdeaList, IdeaListSkeleton, IdeaStatusBadge } from "./control-center/ideas";
export { CostTrend, ModelUsage, RECOMMENDATION_CATEGORY_LABEL, RecommendationList, type RecommendationsState, type UsageRow, UsageTable } from "./control-center/usage";
export { PullRequestTable } from "./control-center/pull-requests";
export { DocumentationUpdateDiff, NextPatchRelease } from "./control-center/releases";
