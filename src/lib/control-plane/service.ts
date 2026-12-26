/**
 * The control plane's application service: every screen reads through it
 * and every Server Action calls it. It owns the one security rule of a
 * single-user product — a project, and everything in it, is only reachable
 * by its owner — and input validation. Orchestration is delegated.
 *
 * The control plane's service, in `service/`: one file per area. Each area is
 * a class that extends the one before it, from `base.ts` to `notifications.ts`,
 * which holds the finished `ControlService`.
 */

export { IdeaConvertedError } from "./explorations";
export { NotFoundError, parseAgencyRevision, parseProjectRevision, parseTeamRevision, ValidationError } from "./service/shared";
export { missionDeleteRefusal } from "./service/missions";
export { saasOverridesFingerprint } from "./service/agency";
export { parseRepository, projectSettingsFingerprint, slugFromName } from "./service/projects";
export type { AuditorView, BacklogView, BusinessCoachView, BusinessContextInput, DashboardProject, DashboardView, ExplorationView, FrictionReviewView, IdeaDetail, IdeaListItem, MissionView, OwnerExploration, ProjectInput, ProjectListResult, ProjectSettingsInput, ProvisioningStatusView, RecommendationListItem, SaasSettingsView, SidebarProject } from "./service/views";
export { IN_FLIGHT_STATUSES } from "./service/base";
export { ControlService } from "./service/notifications";
