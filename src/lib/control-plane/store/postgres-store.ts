import type { AppConnection } from "@/lib/connector/connections";
import type { Member } from "@/lib/auth/membership";
import type { Erasure } from "./contract";
import type { GitHubIdentity } from "../github/access";
import { extensionSchema } from "@/extensions/registry";
import { type DataMigration, migrateSchema } from "@/lib/council/schema-migration";
import type { SqlClient } from "@/lib/council/sql";
import { errorMessage } from "@/lib/error-message";
import { CREATE_DESIGN_SYSTEM_TITLE } from "../design-system";
import { type AgencyProfile, workspaceIdOf } from "../domain/agency";
import type { AiConnectionRecord, PlanTask } from "../domain/ai";
import { type Activity, type AgentRole, type AgentRun, type AuditRole, type AuditRun, type BacklogItem, type BacklogJob, type BranchEvent, type ChannelNumber, type CoachRun, type Decision, type Deliverable, type DocumentationJob, type Exploration, type ExplorationListing, type FrictionReview, type Idea, type IdeaSession, type IdeaSessionLaunch, type IdeaSessionMessage, type IdeaSessionStatus, type IdeaStatus, type ISODateTime, type MessagingChannel, type Mission, type MissionStatus, type MockupScreen, mockupScreenKey, type MockupVersion, type MockupVersionDraft, type ModelCall, type Notification, type OwnerSettings, type OwnerTeam, PATCH_RELEASE_CADENCES, type Project, type ProjectProvisioningUpdate, type ProjectVisit, type PushSubscriptionRecord, type Release, type UsageEvent } from "../domain/types";
import type { ProjectBrief } from "../project-brief";
import type { Recommendation, RecommendationJob } from "../recommendations";
import type { RunnerProgress } from "../runner-progress";
import { runOutcome, type RunUsage } from "../usage";
import { CONTROL_DATA_MIGRATIONS } from "./data-migrations";
import type { ArticleRun } from "../agents/article-effect";
import { teamWithLibrary } from "../agents/library";
import { inferOwnerTeam } from "./owner-team";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS, TITLE_KEY } from "./postgres-schema";
import { type ControlStore, DuplicateDesignSystemMissionError, DuplicateIdeaMissionError, DuplicateRecommendationMissionError, DuplicateSlugError, type ExtensionStorage, groupMockupScreens, isOpenDesignSystemMission, type ListOptions, type MissionStatusCount, type ProjectCount, RevisionConflictError } from "./store";

export { CONTROL_POSTGRES_SCHEMA_SQL, CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "./postgres-schema";

/**
 * The control plane on Postgres (Neon in production, PGlite in tests), in
 * the council store's proven shape: one table per aggregate, the columns
 * queries filter on, the document as JSONB. Every statement is atomic;
 * optimistic concurrency is a `WHERE revision = $n` on the update.
 */

interface DataRow extends Record<string, unknown> {
  data: unknown;
}

function decode<T>(raw: unknown): T {
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as T;
}

function decodeAll<T>(rows: DataRow[]): T[] {
  return rows.map((row) => decode<T>(row.data));
}

/** The columns a project is read from: its JSON document, and the settings kept in their own column. */
const PROJECT_COLUMNS = "data, patch_release_cadence";

interface ProjectRow extends DataRow {
  patch_release_cadence: string | null;
}

/** The `patch_release_cadence` column decides the cadence; NULL (a project saved before it) leaves it absent, read as every merge. */
function decodeProjects(rows: ProjectRow[]): Project[] {
  return rows.map((row) => {
    const project = decode<Project>(row.data);
    const { patchReleaseCadence: _legacy, ...settings } = project.settings;
    const cadence = PATCH_RELEASE_CADENCES.find((candidate) => candidate === row.patch_release_cadence);
    return { ...project, settings: cadence ? { ...settings, patchReleaseCadence: cadence } : settings };
  });
}

/** The project's document without what is stored in its own column. */
function encodeProject(project: Project): string {
  const { patchReleaseCadence: _column, ...settings } = project.settings;
  return encode({ ...project, settings });
}

function encode(value: unknown): string {
  return JSON.stringify(value);
}

function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "23505" || /duplicate key|unique constraint/i.test(errorMessage(error));
}

export interface PostgresControlStoreOptions {
  client: SqlClient;
  /** Create the tables on first use. Defaults to true. */
  autoMigrate?: boolean;
  /** The one-time data migrations to run with the schema. Defaults to `CONTROL_DATA_MIGRATIONS`. */
  migrations?: readonly DataMigration[];
}

/** Every table with an `owner_id`, but the projects, whose own rows go with them, the invitations and the erasures. A test compares this list with the schema. */
export const OWNER_TABLES: readonly string[] = [
  "kairen_idea_sessions",
  "kairen_account_ai_connections",
  "kairen_github_identities",
  "kairen_app_connections",
  "kairen_plan_tasks",
  "kairen_friction_reviews",
  "kairen_owner_teams",
  "kairen_project_visits",
  "kairen_owners",
  "kairen_notifications",
  "kairen_push_subscriptions",
  "kairen_channel_numbers",
  "kairen_usage_events",
  "kairen_model_calls",
  "kairen_mockup_versions",
  "kairen_mockup_screens",
];

interface MemberRow extends Record<string, unknown> {
  owner_id: string;
  login: string;
  invited_at: string | Date;
  joined_at: string | Date | null;
  leaving_at: string | Date | null;
}

const memberOf = (row: MemberRow): Member => ({
  ownerId: row.owner_id,
  login: row.login,
  invitedAt: new Date(row.invited_at).toISOString(),
  ...(row.joined_at ? { joinedAt: new Date(row.joined_at).toISOString() } : {}),
  ...(row.leaving_at ? { leavingAt: new Date(row.leaving_at).toISOString() } : {}),
});

export class PostgresControlStore implements ControlStore {
  private readonly client: SqlClient;
  private readonly autoMigrate: boolean;
  private readonly migrations: readonly DataMigration[];
  private schemaReady: Promise<void> | undefined;

  constructor(options: PostgresControlStoreOptions) {
    this.client = options.client;
    this.autoMigrate = options.autoMigrate ?? true;
    this.migrations = options.migrations ?? CONTROL_DATA_MIGRATIONS;
  }

  async ensureSchema(): Promise<void> {
    if (!this.schemaReady) {
      this.schemaReady = this.migrate().catch((error) => {
        this.schemaReady = undefined;
        throw error;
      });
    }
    await this.schemaReady;
  }

  private async migrate(): Promise<void> {
    await migrateSchema(this.client, "control", [...CONTROL_POSTGRES_SCHEMA_STATEMENTS, ...extensionSchema()], this.migrations);
  }

  private async sql(): Promise<SqlClient> {
    if (this.autoMigrate) await this.ensureSchema();
    return this.client;
  }

  // ----- owner teams -------------------------------------------------------

  async getOwnerTeam(ownerId: string): Promise<OwnerTeam | undefined> {
    const sql = await this.sql();
    const rows = await sql.query<DataRow>(`SELECT data FROM kairen_owner_teams WHERE owner_id = $1`, [ownerId]);
    if (rows.length) return decode<OwnerTeam>(rows[0].data);
    const projects = await sql.query<{ team: unknown; updated_at: string }>(
      `SELECT data->'team' AS team, data->>'updatedAt' AS updated_at FROM kairen_projects WHERE owner_id = $1`,
      [ownerId],
    );
    const team = inferOwnerTeam(projects.map((row) => ({ team: decode<OwnerTeam["team"]>(row.team) ?? [], updatedAt: row.updated_at })));
    if (team.length === 0) return undefined;
    const updatedAt = projects.map((row) => row.updated_at).reduce((a, b) => (a > b ? a : b));
    try {
      return await this.saveOwnerTeam({ ownerId, team, updatedAt, revision: 0 });
    } catch (error) {
      // Another read built it first: theirs is the same, read it back.
      if (!(error instanceof RevisionConflictError)) throw error;
      const saved = await sql.query<DataRow>(`SELECT data FROM kairen_owner_teams WHERE owner_id = $1`, [ownerId]);
      return saved.length ? decode<OwnerTeam>(saved[0].data) : undefined;
    }
  }

  async saveOwnerTeam(team: OwnerTeam): Promise<OwnerTeam> {
    const next: OwnerTeam = { ...team, revision: team.revision + 1 };
    const sql = await this.sql();
    const rows =
      team.revision === 0
        ? await sql.query(
            `INSERT INTO kairen_owner_teams (owner_id, revision, updated_at, data) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (owner_id) DO NOTHING RETURNING owner_id`,
            [team.ownerId, next.revision, next.updatedAt, encode(next)],
          )
        : await sql.query(
            `UPDATE kairen_owner_teams SET revision = $2, updated_at = $3, data = $4::jsonb WHERE owner_id = $1 AND revision = $5 RETURNING owner_id`,
            [team.ownerId, next.revision, next.updatedAt, encode(next), team.revision],
          );
    if (rows.length === 0) throw new RevisionConflictError("team", team.ownerId);
    return next;
  }

  // ----- agency profiles ---------------------------------------------------

  async getAgencyProfile(workspaceId: string): Promise<AgencyProfile | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_agency_profiles WHERE workspace_id = $1`, [workspaceId]);
    return rows.length ? decode<AgencyProfile>(rows[0].data) : undefined;
  }

  async saveAgencyProfile(profile: AgencyProfile): Promise<AgencyProfile> {
    const next: AgencyProfile = { ...profile, revision: profile.revision + 1 };
    const sql = await this.sql();
    const rows =
      profile.revision === 0
        ? await sql.query(
            `INSERT INTO kairen_agency_profiles (workspace_id, revision, updated_at, data) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (workspace_id) DO NOTHING RETURNING workspace_id`,
            [profile.workspaceId, next.revision, next.updatedAt, encode(next)],
          )
        : await sql.query(
            `UPDATE kairen_agency_profiles SET revision = $2, updated_at = $3, data = $4::jsonb WHERE workspace_id = $1 AND revision = $5 RETURNING workspace_id`,
            [profile.workspaceId, next.revision, next.updatedAt, encode(next), profile.revision],
          );
    if (rows.length === 0) throw new RevisionConflictError("agency", profile.workspaceId);
    return next;
  }

  async getProjectVisit(ownerId: string, projectId: string): Promise<ProjectVisit | undefined> {
    const rows = await (await this.sql()).query<{ last_viewed_at: string | Date }>(
      `SELECT last_viewed_at FROM kairen_project_visits WHERE owner_id = $1 AND project_id = $2`,
      [ownerId, projectId],
    );
    if (rows.length === 0) return undefined;
    const raw = rows[0].last_viewed_at;
    return { ownerId, projectId, lastViewedAt: raw instanceof Date ? raw.toISOString() : new Date(raw).toISOString() };
  }

  async saveProjectVisit(visit: ProjectVisit): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_project_visits (owner_id, project_id, last_viewed_at) VALUES ($1, $2, $3) ON CONFLICT (owner_id, project_id) DO UPDATE SET last_viewed_at = EXCLUDED.last_viewed_at`,
      [visit.ownerId, visit.projectId, visit.lastViewedAt],
    );
  }

  async getOwnerSettings(ownerId: string): Promise<OwnerSettings | undefined> {
    const rows = await (await this.sql()).query<{ theme_id: string | null; theme_mode: string | null; light_theme_id: string | null; dark_theme_id: string | null; updated_at: string | Date }>(
      `SELECT theme_id, theme_mode, light_theme_id, dark_theme_id, updated_at FROM kairen_owners WHERE owner_id = $1`,
      [ownerId],
    );
    if (rows.length === 0 || rows[0].theme_id === null) return undefined;
    const row = rows[0];
    const raw = row.updated_at;
    return {
      ownerId,
      themeId: row.theme_id!,
      // A row saved before modes existed has no mode: readers derive it from theme_id.
      ...(row.theme_mode === null ? {} : { themeMode: row.theme_mode, lightThemeId: row.light_theme_id ?? undefined, darkThemeId: row.dark_theme_id ?? undefined }),
      updatedAt: raw instanceof Date ? raw.toISOString() : new Date(raw).toISOString(),
    };
  }

  async saveOwnerSettings(settings: OwnerSettings): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_owners (owner_id, theme_id, theme_mode, light_theme_id, dark_theme_id, updated_at) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (owner_id) DO UPDATE SET theme_id = EXCLUDED.theme_id, theme_mode = EXCLUDED.theme_mode, light_theme_id = EXCLUDED.light_theme_id, dark_theme_id = EXCLUDED.dark_theme_id, updated_at = EXCLUDED.updated_at`,
      [settings.ownerId, settings.themeId, settings.themeMode ?? null, settings.lightThemeId ?? null, settings.darkThemeId ?? null, settings.updatedAt],
    );
  }

  async getExpandedProjectId(ownerId: string): Promise<string | undefined> {
    const rows = await (await this.sql()).query<{ expanded_project_id: string | null }>(`SELECT expanded_project_id FROM kairen_owners WHERE owner_id = $1`, [ownerId]);
    return rows[0]?.expanded_project_id ?? undefined;
  }

  async saveExpandedProjectId(ownerId: string, projectId: string | null, updatedAt: ISODateTime): Promise<void> {
    // Only this column: the theme columns of the same row stay as they are (a row without a theme reads as no settings).
    await (await this.sql()).query(
      `INSERT INTO kairen_owners (owner_id, expanded_project_id, updated_at) VALUES ($1, $2, $3)
       ON CONFLICT (owner_id) DO UPDATE SET expanded_project_id = EXCLUDED.expanded_project_id, updated_at = EXCLUDED.updated_at`,
      [ownerId, projectId, updatedAt],
    );
  }

  async getOwnerLastActiveAt(ownerId: string): Promise<ISODateTime | undefined> {
    const rows = await (await this.sql()).query<{ last_active_at: string | Date | null }>(`SELECT last_active_at FROM kairen_owners WHERE owner_id = $1`, [ownerId]);
    const raw = rows[0]?.last_active_at;
    if (raw === null || raw === undefined) return undefined;
    return raw instanceof Date ? raw.toISOString() : new Date(raw).toISOString();
  }

  async saveOwnerLastActiveAt(ownerId: string, at: ISODateTime): Promise<void> {
    // Only this column: `updated_at` is the theme's, and the other columns stay as they are.
    await (await this.sql()).query(
      `INSERT INTO kairen_owners (owner_id, last_active_at, updated_at) VALUES ($1, $2, $2)
       ON CONFLICT (owner_id) DO UPDATE SET last_active_at = EXCLUDED.last_active_at`,
      [ownerId, at],
    );
  }

  /** The projects as read: with their owner's team. */
  private async hydrate(projects: Project[]): Promise<Project[]> {
    const teams = new Map<string, OwnerTeam["team"]>();
    for (const ownerId of new Set(projects.map((project) => project.ownerId))) teams.set(ownerId, teamWithLibrary(await this.getOwnerTeam(ownerId)));
    return projects.map((project) => ({ ...project, team: teams.get(project.ownerId)! }));
  }

  // ----- projects ----------------------------------------------------------

  async createProject(project: Project): Promise<void> {
    const sql = await this.sql();
    try {
      await sql.query(
        `INSERT INTO kairen_projects (id, owner_id, slug, revision, data, patch_release_cadence) VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
        [project.id, project.ownerId, project.slug, project.revision, encodeProject(project), project.settings.patchReleaseCadence ?? null],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await sql.query(`SELECT 1 FROM kairen_projects WHERE owner_id = $1 AND slug = $2`, [project.ownerId, project.slug]);
        if (existing.length > 0) throw new DuplicateSlugError(project.slug);
      }
      throw error;
    }
  }

  async getProject(id: string): Promise<Project | undefined> {
    const rows = await (await this.sql()).query<ProjectRow>(`SELECT ${PROJECT_COLUMNS} FROM kairen_projects WHERE id = $1`, [id]);
    return (await this.hydrate(decodeProjects(rows)))[0];
  }

  async getProjectBySlug(ownerId: string, slug: string): Promise<Project | undefined> {
    const rows = await (await this.sql()).query<ProjectRow>(`SELECT ${PROJECT_COLUMNS} FROM kairen_projects WHERE owner_id = $1 AND slug = $2`, [ownerId, slug]);
    return (await this.hydrate(decodeProjects(rows)))[0];
  }

  async listProjects(ownerId: string): Promise<Project[]> {
    const rows = await (await this.sql()).query<ProjectRow>(`SELECT ${PROJECT_COLUMNS} FROM kairen_projects WHERE owner_id = $1 ORDER BY data->>'name'`, [ownerId]);
    return (await this.hydrate(decodeProjects(rows))).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The team kept in the row stays what it was: the owner's team is saved on its own. */
  async updateProject(project: Project): Promise<Project> {
    const next: Project = { ...project, revision: project.revision + 1 };
    const sql = await this.sql();
    let rows: Record<string, unknown>[];
    try {
      rows = await sql.query(
        `UPDATE kairen_projects SET slug = $2, revision = $3, data = jsonb_set($4::jsonb, '{team}', COALESCE(data->'team', '[]'::jsonb)), patch_release_cadence = $6 WHERE id = $1 AND revision = $5 RETURNING id`,
        [project.id, project.slug, next.revision, encodeProject(next), project.revision, project.settings.patchReleaseCadence ?? null],
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateSlugError(project.slug);
      throw error;
    }
    if (rows.length === 0) throw new RevisionConflictError("project", project.id);
    return next;
  }

  /** One statement: the steps given are merged into the document's `provisioning`, so a concurrent update of another step is kept. */
  async updateProjectProvisioning(projectId: string, update: ProjectProvisioningUpdate, at: ISODateTime): Promise<Project> {
    const fields: Partial<Project> = { updatedAt: at };
    if (update.previewUrl !== undefined) fields.previewUrl = update.previewUrl;
    if (update.productionUrl !== undefined) fields.productionUrl = update.productionUrl;
    const rows = await (await this.sql()).query<ProjectRow>(
      `UPDATE kairen_projects SET revision = revision + 1,
         data = jsonb_set(data || $2::jsonb, '{provisioning}', COALESCE(data->'provisioning', '{}'::jsonb) || $3::jsonb) || jsonb_build_object('revision', revision + 1)
       WHERE id = $1 RETURNING ${PROJECT_COLUMNS}`,
      [projectId, encode(fields), encode(update.steps ?? {})],
    );
    if (rows.length === 0) throw new Error(`Project '${projectId}' does not exist`);
    return (await this.hydrate(decodeProjects(rows)))[0];
  }

  /** `ON DELETE CASCADE` on every dependent table removes missions, runs, activity, decisions, releases, explorations (and their analyses' progress), ideas and runner progress with it. */
  async deleteProject(id: string): Promise<void> {
    await (await this.sql()).query(`DELETE FROM kairen_projects WHERE id = $1`, [id]);
  }

  async allocateMissionNumber(projectId: string): Promise<number> {
    const rows = await (await this.sql()).query<{ mission_seq: number }>(
      `UPDATE kairen_projects SET mission_seq = mission_seq + 1 WHERE id = $1 RETURNING mission_seq`,
      [projectId],
    );
    if (rows.length === 0) throw new Error(`Project '${projectId}' does not exist`);
    return Number(rows[0].mission_seq);
  }

  // ----- missions ----------------------------------------------------------

  /** The unique indexes on the idea and the recommendation refuse a second mission for either, whichever launch inserts it. */
  async createMission(mission: Mission): Promise<void> {
    const sql = await this.sql();
    try {
      await sql.query(
        `INSERT INTO kairen_missions (id, project_id, number, status, revision, data) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [mission.id, mission.projectId, mission.number, mission.status, mission.revision, encode(mission)],
      );
    } catch (error) {
      if (mission.idea && isUniqueViolation(error)) {
        const existing = await sql.query(`SELECT id FROM kairen_missions WHERE data->'idea'->>'id' = $1`, [mission.idea.id]);
        if (existing.length > 0) throw new DuplicateIdeaMissionError(mission.idea.id);
      }
      if (mission.recommendation && isUniqueViolation(error)) {
        const existing = await sql.query(`SELECT id FROM kairen_missions WHERE data->'recommendation'->>'id' = $1`, [mission.recommendation.id]);
        if (existing.length > 0) throw new DuplicateRecommendationMissionError(mission.recommendation.id);
      }
      if (isOpenDesignSystemMission(mission) && isUniqueViolation(error)) {
        const existing = await sql.query(`SELECT id FROM kairen_missions WHERE project_id = $1 AND id <> $2 AND data->>'title' = $3 AND status NOT IN ('released', 'cancelled')`, [mission.projectId, mission.id, CREATE_DESIGN_SYSTEM_TITLE]);
        if (existing.length > 0) throw new DuplicateDesignSystemMissionError(mission.projectId);
      }
      throw error;
    }
  }

  async getMission(id: string): Promise<Mission | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_missions WHERE id = $1`, [id]);
    return rows.length ? decode<Mission>(rows[0].data) : undefined;
  }

  /** The guards and the deletes are one statement; `ON DELETE CASCADE` takes the runner progress with it. */
  async deleteMission(id: string): Promise<boolean> {
    const rows = await (await this.sql()).query(
      `WITH gone AS (
         DELETE FROM kairen_missions m
         WHERE m.id = $1 AND m.status NOT IN ('merged', 'ready_for_release', 'released')
           AND COALESCE(m.data->'pullRequest'->>'state', '') <> 'merged'
           AND COALESCE(m.data->>'releaseId', '') = ''
           AND NOT EXISTS (SELECT 1 FROM kairen_releases r WHERE r.project_id = m.project_id AND r.data->'missionIds' ? m.id)
         RETURNING m.id
       ),
       decisions AS (DELETE FROM kairen_decisions d WHERE d.mission_id IN (SELECT id FROM gone)),
       activities AS (DELETE FROM kairen_activities a WHERE a.mission_id IN (SELECT id FROM gone)),
       jobs AS (DELETE FROM kairen_recommendation_jobs j WHERE j.mission_id IN (SELECT id FROM gone))
       SELECT id FROM gone`,
      [id],
    );
    return rows.length > 0;
  }

  async getMissionByNumber(projectId: string, number: number): Promise<Mission | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_missions WHERE project_id = $1 AND number = $2`, [projectId, number]);
    return rows.length ? decode<Mission>(rows[0].data) : undefined;
  }

  async listMissions(projectId: string): Promise<Mission[]> {
    return decodeAll<Mission>(await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_missions WHERE project_id = $1 ORDER BY number`, [projectId]));
  }

  async listMissionsInStatuses(projectId: string, statuses: readonly MissionStatus[]): Promise<Mission[]> {
    if (statuses.length === 0) return [];
    return decodeAll<Mission>(
      await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_missions WHERE project_id = $1 AND status = ANY($2::text[]) ORDER BY number`, [projectId, [...statuses]]),
    );
  }

  async listMissionsFromRecommendations(recommendationIds: readonly string[]): Promise<Mission[]> {
    if (recommendationIds.length === 0) return [];
    // `data ? 'recommendation'` lets the planner use the partial unique index on the recommendation id.
    const rows = await (await this.sql()).query<DataRow>(
      `SELECT data FROM kairen_missions WHERE data ? 'recommendation' AND data->'recommendation'->>'id' = ANY($1::text[])`,
      [[...recommendationIds]],
    );
    return decodeAll<Mission>(rows);
  }

  async countMissionsByStatus(projectIds: readonly string[]): Promise<MissionStatusCount[]> {
    if (projectIds.length === 0) return [];
    const rows = await (await this.sql()).query<{ project_id: string; status: MissionStatus; count: number | string }>(
      `SELECT project_id, status, COUNT(*) AS count FROM kairen_missions WHERE project_id = ANY($1::text[]) GROUP BY project_id, status`,
      [[...projectIds]],
    );
    return rows.map((row) => ({ projectId: row.project_id, status: row.status, count: Number(row.count) }));
  }

  async listActiveProjectIdsWithMissionsIn(statuses: readonly MissionStatus[]): Promise<string[]> {
    if (statuses.length === 0) return [];
    const rows = await (await this.sql()).query<{ project_id: string }>(
      `SELECT DISTINCT m.project_id FROM kairen_missions m JOIN kairen_projects p ON p.id = m.project_id WHERE m.status = ANY($1::text[]) AND p.data->>'status' = 'active'`,
      [[...statuses]],
    );
    return rows.map((row) => row.project_id);
  }

  async listWatchedProjectIdsWithMissionsIn(statuses: readonly MissionStatus[]): Promise<string[]> {
    if (statuses.length === 0) return [];
    const rows = await (await this.sql()).query<{ id: string }>(
      `SELECT p.id FROM kairen_projects p
        WHERE p.data->>'status' = 'active'
          AND p.data->'autopilot'->'watch' IS NOT NULL AND jsonb_typeof(p.data->'autopilot'->'watch') = 'object'
          AND (p.data->'autopilot'->'suspended' IS NULL OR jsonb_typeof(p.data->'autopilot'->'suspended') = 'null')
          AND EXISTS (SELECT 1 FROM kairen_missions m WHERE m.project_id = p.id AND m.status = ANY($1::text[]))`,
      [[...statuses]],
    );
    return rows.map((row) => row.id);
  }

  async updateMission(mission: Mission): Promise<Mission> {
    const next: Mission = { ...mission, revision: mission.revision + 1 };
    const rows = await (await this.sql()).query(
      `UPDATE kairen_missions SET status = $2, revision = $3, data = $4::jsonb WHERE id = $1 AND revision = $5 RETURNING id`,
      [mission.id, mission.status, next.revision, encode(next), mission.revision],
    );
    if (rows.length === 0) throw new RevisionConflictError("mission", mission.id);
    return next;
  }

  // ----- explorations ------------------------------------------------------

  async allocateExplorationNumber(projectId: string): Promise<number> {
    const rows = await (await this.sql()).query<{ exploration_seq: number }>(
      `UPDATE kairen_projects SET exploration_seq = exploration_seq + 1 WHERE id = $1 RETURNING exploration_seq`,
      [projectId],
    );
    if (rows.length === 0) throw new Error(`Project '${projectId}' does not exist`);
    return Number(rows[0].exploration_seq);
  }

  async createExploration(exploration: Exploration): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_explorations (id, project_id, number, status, revision, data) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [exploration.id, exploration.projectId, exploration.number, exploration.status, exploration.revision, encode(exploration)],
    );
  }

  async getExploration(id: string): Promise<Exploration | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_explorations WHERE id = $1`, [id]);
    return rows.length ? decode<Exploration>(rows[0].data) : undefined;
  }

  async getExplorationByNumber(projectId: string, number: number): Promise<Exploration | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_explorations WHERE project_id = $1 AND number = $2`, [projectId, number]);
    return rows.length ? decode<Exploration>(rows[0].data) : undefined;
  }

  async listExplorations(projectId: string): Promise<Exploration[]> {
    return decodeAll<Exploration>(await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_explorations WHERE project_id = $1 ORDER BY number DESC`, [projectId]));
  }

  async listOpenExplorations(projectId: string): Promise<ExplorationListing[]> {
    return this.queryExplorationListings(`project_id = $1 AND status = 'open' ORDER BY number DESC`, projectId);
  }

  async countOpenExplorations(projectIds: readonly string[]): Promise<ProjectCount[]> {
    if (projectIds.length === 0) return [];
    const rows = await (await this.sql()).query<{ project_id: string; count: number | string }>(
      `SELECT project_id, COUNT(*) AS count FROM kairen_explorations WHERE project_id = ANY($1::text[]) AND status = 'open' AND COALESCE(jsonb_typeof(data->'mission'), 'null') = 'null' GROUP BY project_id`,
      [[...projectIds]],
    );
    return rows.map((row) => ({ projectId: row.project_id, count: Number(row.count) }));
  }

  async listExplorationListings(projectIds: readonly string[]): Promise<ExplorationListing[]> {
    if (projectIds.length === 0) return [];
    return this.queryExplorationListings(`project_id = ANY($1::text[]) ORDER BY data->>'updatedAt' DESC, number DESC`, [...projectIds]);
  }

  private async queryExplorationListings(where: string, param: string | string[]): Promise<ExplorationListing[]> {
    // Read on every project screen: only what a list shows, never the answers' files, images or mockups.
    return decodeAll<ExplorationListing>(
      await (await this.sql()).query<DataRow>(
        `SELECT jsonb_strip_nulls(jsonb_build_object(
           'id', data->'id', 'projectId', data->'projectId', 'number', data->'number', 'title', data->'title', 'status', data->'status', 'mission', data->'mission', 'updatedAt', data->'updatedAt',
           'pending', data->'pending', 'failure', data->'failure',
           'hasDraft', CASE WHEN jsonb_typeof(data->'draft') = 'object' THEN to_jsonb(true) END,
           'keptAsIdea', CASE WHEN EXISTS (SELECT 1 FROM kairen_ideas WHERE project_id = kairen_explorations.project_id AND data->'exploration'->>'id' = kairen_explorations.id) THEN to_jsonb(true) END,
           'analysis', CASE WHEN jsonb_typeof(data->'analysis') = 'object' THEN jsonb_build_object('status', data->'analysis'->'status', 'startedAt', data->'analysis'->'startedAt') END,
           'messages', COALESCE((SELECT jsonb_agg(jsonb_build_object('author', message->'author', 'content', to_jsonb(COALESCE(left(message->>'content', 200), '')),
                                                                                         'proposal', CASE WHEN jsonb_typeof(message->'proposal') = 'object' THEN jsonb_build_object('outcome', message->'proposal'->'outcome') END) ORDER BY position)
                                 FROM jsonb_array_elements(data->'messages') WITH ORDINALITY AS entry(message, position)), '[]'::jsonb)
         )) AS data
         FROM kairen_explorations WHERE ${where}`,
        [param],
      ),
    );
  }

  async updateExploration(exploration: Exploration): Promise<Exploration> {
    const next: Exploration = { ...exploration, revision: exploration.revision + 1 };
    const rows = await (await this.sql()).query(
      `UPDATE kairen_explorations SET status = $2, revision = $3, data = $4::jsonb WHERE id = $1 AND revision = $5 RETURNING id`,
      [exploration.id, exploration.status, next.revision, encode(next), exploration.revision],
    );
    if (rows.length === 0) throw new RevisionConflictError("exploration", exploration.id);
    return next;
  }

  /** The guards and the delete are one statement; `ON DELETE CASCADE` takes the analysis's progress with it. */
  async deleteExploration(id: string): Promise<boolean> {
    const rows = await (await this.sql()).query(
      `DELETE FROM kairen_explorations e
       WHERE e.id = $1 AND e.status <> 'converted' AND COALESCE(jsonb_typeof(e.data->'mission'), 'null') = 'null'
         AND NOT EXISTS (SELECT 1 FROM kairen_missions m WHERE m.project_id = e.project_id AND m.data->'exploration'->>'id' = e.id)
         AND NOT EXISTS (SELECT 1 FROM kairen_ideas i WHERE i.project_id = e.project_id AND i.data->'exploration'->>'id' = e.id)
       RETURNING e.id`,
      [id],
    );
    return rows.length > 0;
  }

  // ----- ideas -------------------------------------------------------------

  async createIdea(idea: Idea): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_ideas (id, project_id, created_at, data) VALUES ($1, $2, $3, $4::jsonb)`,
      [idea.id, idea.projectId, idea.createdAt, encode(idea)],
    );
  }

  async listIdeas(projectIds: readonly string[]): Promise<Idea[]> {
    if (projectIds.length === 0) return [];
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_ideas WHERE project_id = ANY($1::text[]) ORDER BY created_at DESC, seq DESC`, [[...projectIds]]);
    return decodeAll<Idea>(rows);
  }

  async getIdea(id: string): Promise<Idea | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_ideas WHERE id = $1`, [id]);
    return decodeAll<Idea>(rows)[0];
  }

  /** The status (and claim) check and the write are one statement, so two launches of the same idea cannot both win. */
  async updateIdea(idea: Idea, expected: IdeaStatus, launch?: string): Promise<boolean> {
    const rows = await (await this.sql()).query(
      `UPDATE kairen_ideas SET data = $2::jsonb WHERE id = $1 AND data->>'status' = $3 AND ($4::text IS NULL OR data->'launch'->>'id' = $4) RETURNING id`,
      [idea.id, encode(idea), expected, launch ?? null],
    );
    return rows.length > 0;
  }

  /** One conditional statement: of two instances claiming at once, only one row update succeeds. */
  async claimIdeaMission(id: string, claim: { id: string; at: string }, staleBefore: string): Promise<boolean> {
    const rows = await (await this.sql()).query(
      `UPDATE kairen_ideas SET data = jsonb_set(data, '{missionClaim}', $2::jsonb)
       WHERE id = $1 AND data->>'missionNumber' IS NULL AND (data->'missionClaim' IS NULL OR data->'missionClaim'->>'at' < $3) RETURNING id`,
      [id, encode(claim), staleBefore],
    );
    return rows.length > 0;
  }

  async linkIdeaMission(id: string, claimId: string, missionNumber: number, at: string): Promise<boolean> {
    const rows = await (await this.sql()).query(
      `UPDATE kairen_ideas SET data = (data - 'missionClaim') || jsonb_build_object('missionNumber', $3::int, 'updatedAt', $4::text)
       WHERE id = $1 AND data->'missionClaim'->>'id' = $2 RETURNING id`,
      [id, claimId, missionNumber, at],
    );
    return rows.length > 0;
  }

  async releaseIdeaMission(id: string, claimId: string): Promise<void> {
    await (await this.sql()).query(`UPDATE kairen_ideas SET data = data - 'missionClaim' WHERE id = $1 AND data->'missionClaim'->>'id' = $2`, [id, claimId]);
  }

  async deleteIdea(id: string): Promise<boolean> {
    const rows = await (await this.sql()).query(`DELETE FROM kairen_ideas WHERE id = $1 RETURNING id`, [id]);
    return rows.length > 0;
  }

  // ----- idea sessions -----------------------------------------------------

  async createIdeaSession(session: IdeaSession): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_idea_sessions (id, owner_id, created_at, updated_at, data) VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [session.id, session.ownerId, session.createdAt, session.updatedAt, encode(session)],
    );
  }

  async getIdeaSession(ownerId: string, id: string): Promise<IdeaSession | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_idea_sessions WHERE id = $1 AND owner_id = $2`, [id, ownerId]);
    return decodeAll<IdeaSession>(rows)[0];
  }

  async listIdeaSessions(ownerId: string): Promise<IdeaSession[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_idea_sessions WHERE owner_id = $1 ORDER BY updated_at DESC, seq DESC`, [ownerId]);
    return decodeAll<IdeaSession>(rows);
  }

  /** One statement: two messages appended at once both land, in the order they were written. */
  async appendIdeaSessionMessage(ownerId: string, id: string, message: IdeaSessionMessage): Promise<boolean> {
    const rows = await (await this.sql()).query(
      `UPDATE kairen_idea_sessions
       SET data = jsonb_set(data, '{messages}', COALESCE(data->'messages', '[]'::jsonb) || jsonb_build_array($3::jsonb)) || jsonb_build_object('updatedAt', $4::text),
           updated_at = $4::timestamptz
       WHERE id = $1 AND owner_id = $2 RETURNING id`,
      [id, ownerId, encode(message), message.createdAt],
    );
    return rows.length > 0;
  }

  async updateIdeaSession(ownerId: string, id: string, changes: { title?: string; status?: IdeaSessionStatus }, at: string): Promise<boolean> {
    const rows = await (await this.sql()).query(
      `UPDATE kairen_idea_sessions
       SET data = data || jsonb_build_object('title', COALESCE($3::text, data->>'title'), 'status', COALESCE($4::text, data->>'status'), 'updatedAt', $5::text),
           updated_at = $5::timestamptz
       WHERE id = $1 AND owner_id = $2 RETURNING id`,
      [id, ownerId, changes.title ?? null, changes.status ?? null, at],
    );
    return rows.length > 0;
  }

  async saveIdeaSessionBrief(ownerId: string, id: string, brief: ProjectBrief, at: string): Promise<boolean> {
    const rows = await (await this.sql()).query(
      `UPDATE kairen_idea_sessions
       SET data = data || jsonb_build_object('brief', $3::jsonb, 'updatedAt', $4::text),
           updated_at = $4::timestamptz
       WHERE id = $1 AND owner_id = $2 RETURNING id`,
      [id, ownerId, encode(brief), at],
    );
    return rows.length > 0;
  }

  async saveIdeaSessionLaunch(ownerId: string, id: string, launch: IdeaSessionLaunch, at: string): Promise<boolean> {
    const rows = await (await this.sql()).query(
      `UPDATE kairen_idea_sessions
       SET data = data || jsonb_build_object('launch', $3::jsonb, 'updatedAt', $4::text),
           updated_at = $4::timestamptz
       WHERE id = $1 AND owner_id = $2 RETURNING id`,
      [id, ownerId, encode(launch), at],
    );
    return rows.length > 0;
  }

  async deleteIdeaSession(ownerId: string, id: string): Promise<boolean> {
    const rows = await (await this.sql()).query(`DELETE FROM kairen_idea_sessions WHERE id = $1 AND owner_id = $2 RETURNING id`, [id, ownerId]);
    return rows.length > 0;
  }

  // ----- mockup versions ---------------------------------------------------

  /** One statement numbers the version from the screen's latest; two saves at once collide on the number index, and the later one numbers again. */
  async saveMockupVersion(draft: MockupVersionDraft): Promise<MockupVersion> {
    const screenKey = mockupScreenKey(draft.screen);
    const sql = await this.sql();
    for (let attempt = 1; ; attempt += 1) {
      try {
        const rows = await sql.query<DataRow>(
          `WITH latest AS (
             SELECT id, version FROM kairen_mockup_versions WHERE owner_id = $2 AND conversation_id = $3 AND screen_key = $4 ORDER BY version DESC LIMIT 1
           )
           INSERT INTO kairen_mockup_versions (id, owner_id, conversation_id, screen_key, version, project_id, created_at, data)
           SELECT $1, $2, $3, $4, COALESCE(latest.version, 0) + 1, $5, $6,
                  $7::jsonb || jsonb_build_object('version', COALESCE(latest.version, 0) + 1)
                    || CASE WHEN latest.id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('parentVersionId', latest.id) END
           FROM (SELECT 1) AS one LEFT JOIN latest ON true
           RETURNING data`,
          [draft.id, draft.ownerId, draft.conversationId, screenKey, draft.projectId ?? null, draft.createdAt, encode({ ...draft, screenKey })],
        );
        return { ...decode<Omit<MockupVersion, "retained">>(rows[0].data), retained: false };
      } catch (error) {
        if (!isUniqueViolation(error) || attempt >= 3) throw error;
      }
    }
  }

  async getMockupVersion(ownerId: string, id: string): Promise<MockupVersion | undefined> {
    const rows = await (await this.sql()).query<DataRow>(
      `SELECT v.data || jsonb_build_object('retained', COALESCE(s.retained_version_id = v.id, false)) AS data
       FROM kairen_mockup_versions v
       LEFT JOIN kairen_mockup_screens s ON s.owner_id = v.owner_id AND s.conversation_id = v.conversation_id AND s.screen_key = v.screen_key
       WHERE v.id = $1 AND v.owner_id = $2`,
      [id, ownerId],
    );
    return decodeAll<MockupVersion>(rows)[0];
  }

  async listMockupScreens(ownerId: string, conversationId: string): Promise<MockupScreen[]> {
    const sql = await this.sql();
    const versions = await sql.query<DataRow>(`SELECT data FROM kairen_mockup_versions WHERE owner_id = $1 AND conversation_id = $2`, [ownerId, conversationId]);
    const states = await sql.query<{ screen_key: string; revision: number; retained_version_id: string | null }>(
      `SELECT screen_key, revision, retained_version_id FROM kairen_mockup_screens WHERE owner_id = $1 AND conversation_id = $2`,
      [ownerId, conversationId],
    );
    return groupMockupScreens(
      decodeAll<MockupVersion>(versions),
      states.map((row) => ({ screenKey: row.screen_key, revision: Number(row.revision), ...(row.retained_version_id ? { retainedVersionId: row.retained_version_id } : {}) })),
    );
  }

  /** One statement per case, its revision check re-read under the row lock: two retains at once, one wins and the other conflicts. */
  async setMockupRetained(ownerId: string, versionId: string, retained: boolean, expectedRevision: number): Promise<MockupScreen | undefined> {
    const sql = await this.sql();
    const rows =
      expectedRevision === 0
        ? await sql.query<{ conversation_id: string; screen_key: string }>(
            `INSERT INTO kairen_mockup_screens (owner_id, conversation_id, screen_key, revision, retained_version_id)
             SELECT owner_id, conversation_id, screen_key, 1, CASE WHEN $3::boolean THEN id END FROM kairen_mockup_versions WHERE id = $1 AND owner_id = $2
             ON CONFLICT (owner_id, conversation_id, screen_key) DO NOTHING
             RETURNING conversation_id, screen_key`,
            [versionId, ownerId, retained],
          )
        : await sql.query<{ conversation_id: string; screen_key: string }>(
            `UPDATE kairen_mockup_screens s
             SET revision = s.revision + 1,
                 retained_version_id = CASE WHEN $3::boolean THEN v.id WHEN s.retained_version_id = v.id THEN NULL ELSE s.retained_version_id END
             FROM kairen_mockup_versions v
             WHERE v.id = $1 AND v.owner_id = $2 AND s.owner_id = v.owner_id AND s.conversation_id = v.conversation_id AND s.screen_key = v.screen_key AND s.revision = $4
             RETURNING s.conversation_id, s.screen_key`,
            [versionId, ownerId, retained, expectedRevision],
          );
    if (rows.length === 0) {
      const version = await this.getMockupVersion(ownerId, versionId);
      if (!version) return undefined;
      throw new RevisionConflictError("screen", version.screenKey);
    }
    const [{ conversation_id: conversationId, screen_key: screenKey }] = rows;
    return (await this.listMockupScreens(ownerId, conversationId)).find((screen) => screen.screenKey === screenKey);
  }

  // ----- runs, activity, decisions -------------------------------------------

  async saveRun(run: AgentRun): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_agent_runs (id, project_id, mission_id, started_at, data) VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
      [run.id, run.projectId, run.missionId ?? null, run.startedAt, encode(run)],
    );
  }

  async listRuns(projectId: string, options: ListOptions = {}): Promise<AgentRun[]> {
    const params: unknown[] = [projectId];
    let where = `project_id = $1`;
    if (options.missionId) {
      params.push(options.missionId);
      where += ` AND mission_id = $${params.length}`;
    }
    params.push(options.limit ?? 500);
    const rows = await (await this.sql()).query<DataRow>(
      `SELECT data FROM kairen_agent_runs WHERE ${where} ORDER BY started_at DESC, seq DESC LIMIT $${params.length}`,
      params,
    );
    return decodeAll<AgentRun>(rows);
  }

  async listRunUsage(projectId: string): Promise<RunUsage[]> {
    const rows = await (await this.sql()).query<{
      mission_id: string | null;
      role: string;
      agent_id: string;
      model: string | null;
      started_at: string;
      finished_at: string | null;
      status: string | null;
      usage: unknown;
    }>(
      `SELECT mission_id, data->>'role' AS role, data->>'agentId' AS agent_id, data->>'model' AS model, data->>'startedAt' AS started_at,
              data->>'finishedAt' AS finished_at, data->>'status' AS status, data->'usage' AS usage
       FROM kairen_agent_runs WHERE project_id = $1 AND data->'usage' IS NOT NULL`,
      [projectId],
    );
    return rows.map((row) => ({
      missionId: row.mission_id ?? undefined,
      role: row.role as RunUsage["role"],
      agentId: row.agent_id,
      model: row.model ?? undefined,
      startedAt: row.started_at,
      finishedAt: row.finished_at ?? undefined,
      status: runOutcome(row.status),
      usage: decode<RunUsage["usage"]>(row.usage),
    }));
  }

  async listArticleRuns(projectIds: readonly string[], role: AgentRole): Promise<ArticleRun[]> {
    if (projectIds.length === 0) return [];
    const rows = await (await this.sql()).query<{ mission_id: string; started_at: string; articles: unknown }>(
      `SELECT mission_id, data->>'startedAt' AS started_at, data->'articles' AS articles
       FROM kairen_agent_runs WHERE project_id = ANY($1::text[]) AND mission_id IS NOT NULL AND data->>'role' = $2
       ORDER BY data->>'startedAt'`,
      [[...projectIds], role],
    );
    return rows.map((row) => ({ missionId: row.mission_id, startedAt: row.started_at, articles: row.articles ? decode<ArticleRun["articles"]>(row.articles) : [] }));
  }

  async appendActivity(activity: Activity): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_activities (id, project_id, mission_id, data) VALUES ($1, $2, $3, $4::jsonb)`,
      [activity.id, activity.projectId, activity.missionId ?? null, encode(activity)],
    );
  }

  async listActivity(projectIds: readonly string[], options: ListOptions = {}): Promise<Activity[]> {
    if (projectIds.length === 0) return [];
    const params: unknown[] = [[...projectIds]];
    let where = `project_id = ANY($1::text[])`;
    if (options.missionId) {
      params.push(options.missionId);
      where += ` AND mission_id = $${params.length}`;
    }
    params.push(options.limit ?? 500);
    const rows = await (await this.sql()).query<DataRow>(
      `SELECT data FROM kairen_activities WHERE ${where} ORDER BY seq DESC LIMIT $${params.length}`,
      params,
    );
    return decodeAll<Activity>(rows);
  }

  async saveDecision(decision: Decision): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_decisions (id, project_id, mission_id, status, created_at, data) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, data = EXCLUDED.data`,
      [decision.id, decision.projectId, decision.missionId ?? null, decision.status, decision.createdAt, encode(decision)],
    );
  }

  async getDecision(id: string): Promise<Decision | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_decisions WHERE id = $1`, [id]);
    return rows.length ? decode<Decision>(rows[0].data) : undefined;
  }

  async listDecisions(projectIds: readonly string[], options: { status?: Decision["status"]; missionId?: string } = {}): Promise<Decision[]> {
    if (projectIds.length === 0) return [];
    const params: unknown[] = [[...projectIds]];
    let where = `project_id = ANY($1::text[])`;
    if (options.status) {
      params.push(options.status);
      where += ` AND status = $${params.length}`;
    }
    if (options.missionId) {
      params.push(options.missionId);
      where += ` AND mission_id = $${params.length}`;
    }
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_decisions WHERE ${where} ORDER BY created_at DESC, id DESC`, params);
    return decodeAll<Decision>(rows);
  }

  // ----- releases ----------------------------------------------------------

  async createRelease(release: Release): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_releases (id, project_id, revision, created_at, data) VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [release.id, release.projectId, release.revision, release.createdAt, encode(release)],
    );
  }

  async getRelease(id: string): Promise<Release | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_releases WHERE id = $1`, [id]);
    return rows.length ? decode<Release>(rows[0].data) : undefined;
  }

  async listReleases(projectId: string): Promise<Release[]> {
    return decodeAll<Release>(
      await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_releases WHERE project_id = $1 ORDER BY created_at DESC, id DESC`, [projectId]),
    );
  }

  async updateRelease(release: Release): Promise<Release> {
    const next: Release = { ...release, revision: release.revision + 1 };
    const rows = await (await this.sql()).query(
      `UPDATE kairen_releases SET revision = $2, data = $3::jsonb WHERE id = $1 AND revision = $4 RETURNING id`,
      [release.id, next.revision, encode(next), release.revision],
    );
    if (rows.length === 0) throw new RevisionConflictError("release", release.id);
    return next;
  }

  async listDeliverables(projectId: string): Promise<Deliverable[]> {
    const rows = await (await this.sql()).query<DataRow & { release_flag: string | null }>(
      `SELECT data, release_flag FROM kairen_deliverables WHERE project_id = $1 ORDER BY (data->'missionNumbers'->>0)::int, id`,
      [projectId],
    );
    // The `release_flag` column decides the flag. A row saved before the column
    // existed keeps its flag in the JSON until `0001_move_deliverable_release_flag_to_column`
    // has run: read it from there meanwhile (saving moves it to the column).
    return rows.map((row) => {
      const { releaseFlag: legacy, ...rest } = decode<Deliverable>(row.data);
      const releaseFlag = row.release_flag ?? legacy;
      return releaseFlag ? { ...rest, releaseFlag } : rest;
    });
  }

  async replaceDeliverables(projectId: string, deliverables: readonly Deliverable[]): Promise<void> {
    const rows = deliverables.map((deliverable) => ({ ...deliverable, projectId }));
    // One statement: the project's other deliverables go, these are written.
    await (await this.sql()).query(
      `WITH incoming AS (
         SELECT (item->>'id') AS id, (item->>'releaseFlag') AS release_flag, item - 'releaseFlag' AS data FROM jsonb_array_elements($2::jsonb) AS item
       ), dropped AS (
         DELETE FROM kairen_deliverables WHERE project_id = $1 AND id NOT IN (SELECT id FROM incoming)
       )
       INSERT INTO kairen_deliverables (id, project_id, release_flag, data) SELECT id, $1, release_flag, data FROM incoming
       ON CONFLICT (id) DO UPDATE SET release_flag = EXCLUDED.release_flag, data = EXCLUDED.data`,
      [projectId, encode(rows)],
    );
  }

  // ----- runner progress ---------------------------------------------------

  async getRunnerProgress(missionId: string): Promise<RunnerProgress | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_runner_progress WHERE mission_id = $1`, [missionId]);
    return rows[0] ? decode<RunnerProgress>(rows[0].data) : undefined;
  }

  async getMissionWithRunnerProgress(missionId: string): Promise<{ mission?: Mission; progress?: RunnerProgress }> {
    const rows = await (await this.sql()).query<{ mission: unknown; progress: unknown }>(
      `SELECT m.data AS mission, p.data AS progress FROM kairen_missions m LEFT JOIN kairen_runner_progress p ON p.mission_id = m.id WHERE m.id = $1`,
      [missionId],
    );
    const row = rows[0];
    if (!row) return {};
    return { mission: decode<Mission>(row.mission), progress: row.progress == null ? undefined : decode<RunnerProgress>(row.progress) };
  }

  async saveRunnerProgress(progress: RunnerProgress): Promise<void> {
    if (!progress.missionId) throw new Error("A mission's runner progress names its mission");
    await (await this.sql()).query(
      `INSERT INTO kairen_runner_progress (mission_id, updated_at, data) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (mission_id) DO UPDATE SET updated_at = EXCLUDED.updated_at, data = EXCLUDED.data`,
      [progress.missionId, progress.updatedAt, encode(progress)],
    );
  }

  async getAnalysisProgress(explorationId: string): Promise<RunnerProgress | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_analysis_progress WHERE exploration_id = $1`, [explorationId]);
    return rows[0] ? decode<RunnerProgress>(rows[0].data) : undefined;
  }

  async getExplorationWithAnalysisProgress(explorationId: string): Promise<{ exploration?: Exploration; progress?: RunnerProgress }> {
    const rows = await (await this.sql()).query<{ exploration: unknown; progress: unknown }>(
      `SELECT e.data AS exploration, p.data AS progress FROM kairen_explorations e LEFT JOIN kairen_analysis_progress p ON p.exploration_id = e.id WHERE e.id = $1`,
      [explorationId],
    );
    const row = rows[0];
    if (!row) return {};
    return { exploration: decode<Exploration>(row.exploration), progress: row.progress == null ? undefined : decode<RunnerProgress>(row.progress) };
  }

  async saveAnalysisProgress(progress: RunnerProgress): Promise<void> {
    if (!progress.explorationId) throw new Error("An analysis's progress names its exploration");
    await (await this.sql()).query(
      `INSERT INTO kairen_analysis_progress (exploration_id, updated_at, data) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (exploration_id) DO UPDATE SET updated_at = EXCLUDED.updated_at, data = EXCLUDED.data`,
      [progress.explorationId, progress.updatedAt, encode(progress)],
    );
  }

  // ----- recommendations ---------------------------------------------------

  async saveRecommendations(missionId: string, recommendations: readonly Recommendation[]): Promise<void> {
    const sql = await this.sql();
    const rows = recommendations.map((recommendation) => ({ ...recommendation, missionId }));
    // One statement: the mission's other recommendations go, these are written, whoever else analyzes it at the same time.
    await sql.query(
      `WITH incoming AS (
         SELECT (item->>'id') AS id, (item->>'projectId') AS project_id, (item->>'createdAt')::timestamptz AS created_at, item AS data
         FROM jsonb_array_elements($2::jsonb) AS item
       ), dropped AS (
         DELETE FROM kairen_recommendations WHERE mission_id = $1 AND id NOT IN (SELECT id FROM incoming)
       )
       INSERT INTO kairen_recommendations (id, project_id, mission_id, created_at, data)
       SELECT id, project_id, $1, created_at, data FROM incoming
       ON CONFLICT (id) DO UPDATE SET created_at = EXCLUDED.created_at, data = EXCLUDED.data`,
      [missionId, encode(rows)],
    );
  }

  async listRecommendations(projectIds: readonly string[], options: { missionId?: string } = {}): Promise<Recommendation[]> {
    if (projectIds.length === 0) return [];
    const params: unknown[] = [[...projectIds]];
    let where = `project_id = ANY($1::text[])`;
    if (options.missionId) {
      params.push(options.missionId);
      where += ` AND mission_id = $${params.length}`;
    }
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_recommendations WHERE ${where} ORDER BY created_at DESC, id`, params);
    return decodeAll<Recommendation>(rows);
  }

  async getRecommendationJob(missionId: string): Promise<RecommendationJob | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_recommendation_jobs WHERE mission_id = $1`, [missionId]);
    return rows[0] ? decode<RecommendationJob>(rows[0].data) : undefined;
  }

  async saveRecommendationJob(job: RecommendationJob): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_recommendation_jobs (mission_id, project_id, updated_at, data) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (mission_id) DO UPDATE SET updated_at = EXCLUDED.updated_at, data = EXCLUDED.data`,
      [job.missionId, job.projectId, job.updatedAt, encode(job)],
    );
  }

  async listRecommendationJobs(projectId: string): Promise<RecommendationJob[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_recommendation_jobs WHERE project_id = $1 ORDER BY mission_id`, [projectId]);
    return decodeAll<RecommendationJob>(rows);
  }

  async listDueRecommendationJobs(now: string, limit: number): Promise<RecommendationJob[]> {
    const rows = await (await this.sql()).query<DataRow>(
      `SELECT data FROM kairen_recommendation_jobs
       WHERE data->>'status' = 'pending' AND (data->>'dueAt')::timestamptz <= $1::timestamptz
       ORDER BY (data->>'dueAt')::timestamptz, mission_id LIMIT $2`,
      [now, limit],
    );
    return decodeAll<RecommendationJob>(rows);
  }

  // ----- documentation jobs --------------------------------------------------

  async getDocumentationJob(releaseId: string): Promise<DocumentationJob | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_documentation_jobs WHERE release_id = $1`, [releaseId]);
    return rows[0] ? decode<DocumentationJob>(rows[0].data) : undefined;
  }

  async saveDocumentationJob(job: DocumentationJob): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_documentation_jobs (release_id, project_id, updated_at, data) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (release_id) DO UPDATE SET updated_at = EXCLUDED.updated_at, data = EXCLUDED.data`,
      [job.releaseId, job.projectId, job.updatedAt, encode(job)],
    );
  }

  async listDocumentationJobs(projectId: string): Promise<DocumentationJob[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_documentation_jobs WHERE project_id = $1 ORDER BY release_id`, [projectId]);
    return decodeAll<DocumentationJob>(rows);
  }

  async listDueDocumentationJobs(now: string, limit: number): Promise<DocumentationJob[]> {
    const rows = await (await this.sql()).query<DataRow>(
      `SELECT data FROM kairen_documentation_jobs
       WHERE data->>'status' = 'pending' AND (data->>'dueAt')::timestamptz <= $1::timestamptz
       ORDER BY (data->>'dueAt')::timestamptz, release_id LIMIT $2`,
      [now, limit],
    );
    return decodeAll<DocumentationJob>(rows);
  }

  // ----- backlog ----------------------------------------------------------------

  async saveBacklogItem(item: BacklogItem): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_backlog_items (id, project_id, data) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
      [item.id, item.projectId, encode(item)],
    );
  }

  async getBacklogItem(id: string): Promise<BacklogItem | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_backlog_items WHERE id = $1`, [id]);
    return rows[0] ? decode<BacklogItem>(rows[0].data) : undefined;
  }

  async applyBacklogReconciliation(projectId: string, expected: ReadonlyArray<{ id: string; updatedAt: string }>, items: readonly BacklogItem[]): Promise<boolean> {
    if (items.length === 0) return true;
    // One statement, so it is all-or-nothing. It first takes a row lock (FOR UPDATE) on every
    // expected row that still matches (active, same updatedAt): PostgreSQL re-checks a row that a
    // concurrent writer changed while we waited and drops it from the locked set, so the guard
    // (every expected row locked) fails and neither the updates nor the inserts run. Locked rows
    // cannot change under the updates. The partial unique index on active titles aborts the whole
    // statement on a duplicate that slips past the guard.
    try {
      const rows = await (await this.sql()).query<{ ok: boolean; written: number | string }>(
        `WITH exp AS (
           SELECT e->>'id' AS id, e->>'updatedAt' AS updated_at FROM jsonb_array_elements($3::jsonb) e
         ), inp AS (
           SELECT i AS data FROM jsonb_array_elements($2::jsonb) i
         ), locked AS (
           SELECT b.id FROM kairen_backlog_items b JOIN exp ON b.id = exp.id AND b.project_id = $1
             AND b.data->>'status' = 'active' AND b.data->>'updatedAt' = exp.updated_at
           ORDER BY b.id FOR UPDATE OF b
         ), guard AS (
           SELECT (
             (SELECT count(*) FROM locked) = (SELECT count(*) FROM exp)
             AND NOT EXISTS (
               SELECT 1 FROM inp JOIN kairen_backlog_items b ON b.project_id = $1 AND b.data->>'status' = 'active'
                 AND NOT EXISTS (SELECT 1 FROM exp WHERE exp.id = b.id)
                 AND ${TITLE_KEY("b.data->>'title'")} = ${TITLE_KEY("inp.data->>'title'")}
               WHERE inp.data->>'status' = 'active'
             )
             AND NOT EXISTS (
               SELECT 1 FROM inp JOIN kairen_backlog_items b ON b.id = inp.data->>'id' WHERE NOT EXISTS (SELECT 1 FROM exp WHERE exp.id = b.id)
             )
           ) AS ok
         ), upd AS (
           UPDATE kairen_backlog_items b SET data = inp.data
           FROM inp, locked, guard
           WHERE guard.ok AND b.id = inp.data->>'id' AND locked.id = b.id
           RETURNING b.id
         ), ins AS (
           INSERT INTO kairen_backlog_items (id, project_id, data)
           SELECT inp.data->>'id', $1, inp.data FROM inp, guard
           WHERE guard.ok AND NOT EXISTS (SELECT 1 FROM exp WHERE exp.id = inp.data->>'id')
           RETURNING id
         )
         SELECT (SELECT ok FROM guard) AS ok, (SELECT count(*) FROM upd) + (SELECT count(*) FROM ins) AS written`,
        [projectId, encode(items), encode(expected)],
      );
      return rows[0]?.ok === true && Number(rows[0].written) === items.length;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async listBacklogItems(projectId: string): Promise<BacklogItem[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_backlog_items WHERE project_id = $1 ORDER BY id`, [projectId]);
    return decodeAll<BacklogItem>(rows);
  }

  async saveBacklogJob(job: BacklogJob): Promise<void> {
    // The partial unique index on pending jobs refuses a second pending one for the project.
    await (await this.sql()).query(
      `INSERT INTO kairen_backlog_jobs (id, project_id, data) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
      [job.id, job.projectId, encode(job)],
    );
  }

  async getBacklogJob(id: string): Promise<BacklogJob | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_backlog_jobs WHERE id = $1`, [id]);
    return rows[0] ? decode<BacklogJob>(rows[0].data) : undefined;
  }

  async listBacklogJobs(projectId: string): Promise<BacklogJob[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_backlog_jobs WHERE project_id = $1 ORDER BY data->>'createdAt', id`, [projectId]);
    return decodeAll<BacklogJob>(rows);
  }

  async listDueBacklogJobs(now: string, limit: number): Promise<BacklogJob[]> {
    const rows = await (await this.sql()).query<DataRow>(
      `SELECT data FROM kairen_backlog_jobs
       WHERE data->>'status' = 'pending' AND (data->>'dueAt')::timestamptz <= $1::timestamptz
       ORDER BY (data->>'dueAt')::timestamptz, id LIMIT $2`,
      [now, limit],
    );
    return decodeAll<BacklogJob>(rows);
  }

  async startBacklogJob(job: BacklogJob): Promise<{ job: BacklogJob; created: boolean }> {
    const pending: BacklogJob = { ...job, status: "pending" };
    const client = await this.sql();
    // The partial unique index makes the insert atomic: a pending job of the project turns it into a no-op.
    const inserted = await client.query<DataRow>(
      `INSERT INTO kairen_backlog_jobs (id, project_id, data) VALUES ($1, $2, $3::jsonb) ON CONFLICT DO NOTHING RETURNING data`,
      [pending.id, pending.projectId, encode(pending)],
    );
    if (inserted[0]) return { job: decode<BacklogJob>(inserted[0].data), created: true };
    const existing = await client.query<DataRow>(`SELECT data FROM kairen_backlog_jobs WHERE project_id = $1 AND data->>'status' = 'pending'`, [pending.projectId]);
    if (!existing[0]) throw new Error(`Backlog job ${pending.id} could not be started`);
    return { job: decode<BacklogJob>(existing[0].data), created: false };
  }

  // ----- AI connection and plan tasks ----------------------------------------

  async createAppConnection(connection: AppConnection): Promise<boolean> {
    const rows = await (await this.sql()).query(`INSERT INTO kairen_app_connections (id, owner_id, data) VALUES ($1, $2, $3::jsonb) ON CONFLICT (id) DO NOTHING RETURNING id`, [connection.id, connection.ownerId, encode(connection)]);
    return rows.length > 0;
  }

  async getAppConnection(id: string): Promise<AppConnection | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_app_connections WHERE id = $1`, [id]);
    return rows[0] && decode<AppConnection>(rows[0].data);
  }

  async listAppConnections(ownerId: string): Promise<AppConnection[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_app_connections WHERE owner_id = $1 ORDER BY data->>'createdAt' DESC, id`, [ownerId]);
    return rows.map((row) => decode<AppConnection>(row.data));
  }

  async updateAppConnection(connection: AppConnection, refreshHash: string): Promise<boolean> {
    const rows = await (await this.sql()).query(`UPDATE kairen_app_connections SET data = $2::jsonb WHERE id = $1 AND data->>'refreshHash' = $3 RETURNING id`, [connection.id, encode(connection), refreshHash]);
    return rows.length > 0;
  }

  async deleteAppConnection(ownerId: string, id: string): Promise<boolean> {
    const rows = await (await this.sql()).query(`DELETE FROM kairen_app_connections WHERE id = $1 AND owner_id = $2 RETURNING id`, [id, ownerId]);
    return rows.length > 0;
  }

  async getGitHubIdentity(ownerId: string): Promise<GitHubIdentity | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_github_identities WHERE owner_id = $1`, [ownerId]);
    return rows[0] ? decode<GitHubIdentity>(rows[0].data) : undefined;
  }

  async saveGitHubIdentity(ownerId: string, identity: GitHubIdentity): Promise<void> {
    await (await this.sql()).query(`INSERT INTO kairen_github_identities (owner_id, data) VALUES ($1, $2::jsonb) ON CONFLICT (owner_id) DO UPDATE SET data = EXCLUDED.data`, [ownerId, encode(identity)]);
  }

  async deleteOwner(ownerId: string): Promise<void> {
    const sql = await this.sql();
    // One statement each, any of them right to run again: a deletion cut off is started over.
    await sql.query(`DELETE FROM kairen_projects WHERE owner_id = $1`, [ownerId]);
    for (const table of OWNER_TABLES) await sql.query(`DELETE FROM ${table} WHERE owner_id = $1`, [ownerId]);
    await sql.query(`DELETE FROM kairen_agency_profiles WHERE workspace_id = $1`, [workspaceIdOf(ownerId)]);
  }

  async saveErasure({ ownerId, at, host, veqiAccountId }: Erasure): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_erasures (owner_id, erased_at, host, veqi_account_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (owner_id) DO UPDATE SET erased_at = EXCLUDED.erased_at, host = EXCLUDED.host, veqi_account_id = COALESCE(EXCLUDED.veqi_account_id, kairen_erasures.veqi_account_id)`,
      [ownerId, at, host, veqiAccountId ?? null],
    );
  }

  async listErasures(): Promise<Erasure[]> {
    const rows = await (await this.sql()).query<{ owner_id: string; erased_at: string | Date; host: boolean; veqi_account_id: string | null }>(`SELECT * FROM kairen_erasures ORDER BY erased_at`);
    return rows.map((row) => ({ ownerId: row.owner_id, at: new Date(row.erased_at).toISOString(), host: row.host, ...(row.veqi_account_id ? { veqiAccountId: row.veqi_account_id } : {}) }));
  }

  async deleteErasure(ownerId: string): Promise<void> {
    await (await this.sql()).query(`DELETE FROM kairen_erasures WHERE owner_id = $1`, [ownerId]);
  }

  async listMembers(): Promise<Member[]> {
    const rows = await (await this.sql()).query<MemberRow>(`SELECT * FROM kairen_invitations ORDER BY invited_at DESC, login`);
    return rows.map(memberOf);
  }

  async getMember(ownerId: string): Promise<Member | undefined> {
    const rows = await (await this.sql()).query<MemberRow>(`SELECT * FROM kairen_invitations WHERE owner_id = $1`, [ownerId]);
    return rows[0] && memberOf(rows[0]);
  }

  async inviteMember({ ownerId, login, invitedAt }: Member): Promise<boolean> {
    const rows = await (await this.sql()).query(`INSERT INTO kairen_invitations (owner_id, login, invited_at) VALUES ($1, $2, $3) ON CONFLICT (owner_id) DO NOTHING RETURNING owner_id`, [ownerId, login, invitedAt]);
    return rows.length > 0;
  }

  async joinMember(ownerId: string, login: string, at: string): Promise<Member | undefined> {
    await (await this.sql()).query(`UPDATE kairen_invitations SET login = $2, joined_at = COALESCE(joined_at, $3) WHERE owner_id = $1 AND leaving_at IS NULL`, [ownerId, login, at]);
    return this.getMember(ownerId);
  }

  async setMemberLeaving(ownerId: string, at: string): Promise<void> {
    await (await this.sql()).query(`UPDATE kairen_invitations SET leaving_at = $2 WHERE owner_id = $1`, [ownerId, at]);
  }

  async removeMember(ownerId: string): Promise<void> {
    await (await this.sql()).query(`DELETE FROM kairen_invitations WHERE owner_id = $1`, [ownerId]);
  }

  async listAccountAiConnections(): Promise<{ ownerId: string; record: AiConnectionRecord }[]> {
    const rows = await (await this.sql()).query<DataRow & { owner_id: string }>(`SELECT owner_id, data FROM kairen_account_ai_connections`);
    return rows.map((row) => ({ ownerId: row.owner_id, record: decode<AiConnectionRecord>(row.data) }));
  }

  async getAccountAiConnection(ownerId: string): Promise<AiConnectionRecord | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_account_ai_connections WHERE owner_id = $1`, [ownerId]);
    return rows[0] ? decode<AiConnectionRecord>(rows[0].data) : undefined;
  }

  async saveAccountAiConnection(ownerId: string, record: AiConnectionRecord): Promise<void> {
    await (await this.sql()).query(`INSERT INTO kairen_account_ai_connections (owner_id, data) VALUES ($1, $2::jsonb) ON CONFLICT (owner_id) DO UPDATE SET data = EXCLUDED.data`, [ownerId, encode(record)]);
  }

  async getAiConnection(): Promise<AiConnectionRecord | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_ai_connection WHERE id = 'default'`);
    return rows[0] ? decode<AiConnectionRecord>(rows[0].data) : undefined;
  }

  async saveAiConnection(record: AiConnectionRecord): Promise<void> {
    await (await this.sql()).query(`INSERT INTO kairen_ai_connection (id, data) VALUES ('default', $1::jsonb) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`, [encode(record)]);
  }

  async openPlanTask(task: PlanTask): Promise<{ task: PlanTask; created: boolean }> {
    const client = await this.sql();
    // The open task may close between the refused insert and the read: then the insert goes through the next time.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const inserted = await client.query<DataRow>(
        `INSERT INTO kairen_plan_tasks (id, scope, owner_id, project_id, revision, data) VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT (scope) DO NOTHING RETURNING data`,
        [task.id, task.scope, task.ownerId, task.projectId, task.revision, encode(task)],
      );
      if (inserted[0]) return { task: decode<PlanTask>(inserted[0].data), created: true };
      const open = await this.getPlanTaskByScope(task.scope);
      if (open) return { task: open, created: false };
    }
    throw new RevisionConflictError("plan task", task.scope);
  }

  async getPlanTask(id: string): Promise<PlanTask | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_plan_tasks WHERE id = $1`, [id]);
    return rows[0] ? decode<PlanTask>(rows[0].data) : undefined;
  }

  async getPlanTaskByScope(scope: string): Promise<PlanTask | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_plan_tasks WHERE scope = $1`, [scope]);
    return rows[0] ? decode<PlanTask>(rows[0].data) : undefined;
  }

  async updatePlanTask(task: PlanTask): Promise<PlanTask> {
    const next = { ...task, revision: task.revision + 1 };
    const rows = await (await this.sql()).query(`UPDATE kairen_plan_tasks SET revision = $3, data = $4::jsonb WHERE id = $1 AND revision = $2 RETURNING id`, [task.id, task.revision, next.revision, encode(next)]);
    if (rows.length === 0) throw new RevisionConflictError("plan task", task.id);
    return next;
  }

  async deletePlanTask(id: string): Promise<boolean> {
    return (await (await this.sql()).query(`DELETE FROM kairen_plan_tasks WHERE id = $1 RETURNING id`, [id])).length > 0;
  }

  async listPlanTasks(ownerId?: string): Promise<PlanTask[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_plan_tasks WHERE $1::text IS NULL OR owner_id = $1 ORDER BY data->>'createdAt', id`, [ownerId ?? null]);
    return decodeAll<PlanTask>(rows);
  }

  // ----- business coach -------------------------------------------------------

  async saveCoachRun(run: CoachRun): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_coach_runs (id, project_id, created_at, data) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
      [run.id, run.projectId, run.createdAt, encode(run)],
    );
  }

  async listCoachRuns(projectId: string, options: { limit?: number } = {}): Promise<CoachRun[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_coach_runs WHERE project_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`, [
      projectId,
      options.limit ?? 50,
    ]);
    return decodeAll<CoachRun>(rows);
  }

  // ----- audits -----------------------------------------------------------------

  async saveAuditRun(run: AuditRun): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_audit_runs (id, project_id, role, created_at, data) VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
      [run.id, run.projectId, run.role, run.createdAt, encode(run)],
    );
  }

  async listAuditRuns(projectId: string, options: { role?: AuditRole; limit?: number } = {}): Promise<AuditRun[]> {
    const rows = await (await this.sql()).query<DataRow>(
      `SELECT data FROM kairen_audit_runs WHERE project_id = $1 AND ($2::text IS NULL OR role = $2) ORDER BY created_at DESC, id DESC LIMIT $3`,
      [projectId, options.role ?? null, options.limit ?? 50],
    );
    return decodeAll<AuditRun>(rows);
  }

  // ----- friction reviews -----------------------------------------------------

  async startFrictionReview(review: FrictionReview, now: string): Promise<boolean> {
    const client = await this.sql();
    // An abandoned marker (its lease expired) no longer blocks; the partial unique index then makes the insert atomic.
    await client.query(`DELETE FROM kairen_friction_reviews WHERE owner_id = $1 AND status = 'running' AND lease_expires_at <= $2`, [review.ownerId, now]);
    const inserted = await client.query(
      `INSERT INTO kairen_friction_reviews (id, owner_id, status, lease_expires_at, created_at, data) VALUES ($1, $2, 'running', $3, $4, $5::jsonb) ON CONFLICT DO NOTHING RETURNING id`,
      [review.id, review.ownerId, review.leaseExpiresAt ?? null, review.createdAt, encode({ ...review, status: "running" })],
    );
    return inserted.length > 0;
  }

  async hasRunningFrictionReview(ownerId: string, now: string): Promise<boolean> {
    const rows = await (await this.sql()).query(`SELECT 1 FROM kairen_friction_reviews WHERE owner_id = $1 AND status = 'running' AND lease_expires_at > $2`, [ownerId, now]);
    return rows.length > 0;
  }

  async saveFrictionReview(review: FrictionReview): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_friction_reviews (id, owner_id, status, lease_expires_at, created_at, data) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, lease_expires_at = EXCLUDED.lease_expires_at, data = EXCLUDED.data`,
      [review.id, review.ownerId, review.status, review.leaseExpiresAt ?? null, review.createdAt, encode(review)],
    );
  }

  async deleteFrictionReview(ownerId: string, id: string): Promise<void> {
    await (await this.sql()).query(`DELETE FROM kairen_friction_reviews WHERE owner_id = $1 AND id = $2`, [ownerId, id]);
  }

  async listFrictionReviews(ownerId: string, options: { limit?: number } = {}): Promise<FrictionReview[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_friction_reviews WHERE owner_id = $1 AND status = 'done' ORDER BY created_at DESC, id DESC LIMIT $2`, [
      ownerId,
      options.limit ?? 50,
    ]);
    return decodeAll<FrictionReview>(rows);
  }

  // ----- notifications --------------------------------------------------------

  async addNotifications(notifications: readonly Notification[]): Promise<Notification[]> {
    const sql = await this.sql();
    const added: Notification[] = [];
    for (const notification of notifications) {
      const rows = await sql.query(
        `INSERT INTO kairen_notifications (id, owner_id, item_key, created_at, read_at, data) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT DO NOTHING RETURNING id`,
        [notification.id, notification.ownerId, notification.itemKey, notification.createdAt, notification.readAt ?? null, encode(notification)],
      );
      if (rows.length > 0) added.push(notification);
    }
    return added;
  }

  async listNotifications(ownerId: string, options: { limit?: number } = {}): Promise<Notification[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_notifications WHERE owner_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`, [
      ownerId,
      options.limit ?? 1000,
    ]);
    return decodeAll<Notification>(rows);
  }

  async listUnreadNotifications(ownerId: string): Promise<Notification[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_notifications WHERE owner_id = $1 AND read_at IS NULL ORDER BY created_at DESC, id DESC`, [ownerId]);
    return decodeAll<Notification>(rows);
  }

  async countUnreadNotifications(ownerId: string): Promise<number> {
    const rows = await (await this.sql()).query<{ unread: number | string }>(`SELECT count(*) AS unread FROM kairen_notifications WHERE owner_id = $1 AND read_at IS NULL`, [ownerId]);
    return Number(rows[0]?.unread ?? 0);
  }

  async markNotificationRead(ownerId: string, id: string, readAt: string): Promise<boolean> {
    const rows = await (await this.sql()).query(
      `UPDATE kairen_notifications SET read_at = $3::timestamptz, data = jsonb_set(data, '{readAt}', to_jsonb($4::text))
       WHERE owner_id = $1 AND id = $2 AND read_at IS NULL RETURNING id`,
      [ownerId, id, readAt, readAt],
    );
    return rows.length > 0;
  }

  async appendUsageEvent(event: UsageEvent): Promise<void> {
    await (await this.sql()).query(`INSERT INTO kairen_usage_events (id, owner_id, project_id, created_at, data) VALUES ($1, $2, $3, $4, $5::jsonb)`, [
      event.id,
      event.ownerId,
      event.projectId ?? null,
      event.createdAt,
      encode(event),
    ]);
  }

  async listUsageEvents(ownerId: string, options: { since?: string } = {}): Promise<UsageEvent[]> {
    const rows = await (await this.sql()).query<DataRow>(
      `SELECT data FROM kairen_usage_events WHERE owner_id = $1 AND ($2::timestamptz IS NULL OR created_at >= $2::timestamptz) ORDER BY created_at, id`,
      [ownerId, options.since ?? null],
    );
    return decodeAll<UsageEvent>(rows);
  }

  async appendModelCall(call: ModelCall): Promise<void> {
    await (await this.sql()).query(`INSERT INTO kairen_model_calls (id, owner_id, project_id, created_at, data) VALUES ($1, $2, $3, $4, $5::jsonb)`, [
      call.id,
      call.ownerId ?? null,
      call.projectId ?? null,
      call.createdAt,
      encode(call),
    ]);
  }

  async modelSpendSince(since: string, projectId?: string): Promise<number> {
    const rows = await (await this.sql()).query<{ usd: string | number | null }>(
      `SELECT COALESCE(SUM((data->'usage'->>'costUsd')::numeric), 0) AS usd FROM kairen_model_calls WHERE created_at >= $1::timestamptz AND ($2::text IS NULL OR project_id = $2)`,
      [since, projectId ?? null],
    );
    return Number(rows[0]?.usd ?? 0);
  }

  async listModelCalls(options: { ownerId?: string; since?: string } = {}): Promise<ModelCall[]> {
    const rows = await (await this.sql()).query<DataRow>(
      `SELECT data FROM kairen_model_calls WHERE ($1::text IS NULL OR owner_id = $1) AND ($2::timestamptz IS NULL OR created_at >= $2::timestamptz) ORDER BY created_at, id`,
      [options.ownerId ?? null, options.since ?? null],
    );
    return decodeAll<ModelCall>(rows);
  }

  async appendBranchEvents(events: BranchEvent[]): Promise<void> {
    if (events.length === 0) return;
    // Only events of a project that still exists: the foreign key would refuse the whole batch otherwise.
    await (await this.sql()).query(
      `INSERT INTO kairen_branch_events (id, project_id, at, data)
       SELECT e.id, e.project_id, e.at, e.data FROM jsonb_to_recordset($1::jsonb) AS e(id TEXT, project_id TEXT, at TIMESTAMPTZ, data JSONB)
       WHERE EXISTS (SELECT 1 FROM kairen_projects p WHERE p.id = e.project_id)
       ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(events.map((event) => ({ id: event.id, project_id: event.projectId, at: event.at, data: event })))],
    );
  }

  async listBranchEvents(projectIds: string[], options: { since?: string; limit?: number } = {}): Promise<BranchEvent[]> {
    if (projectIds.length === 0) return [];
    const rows = await (await this.sql()).query<DataRow>(
      `SELECT data FROM (
         SELECT data, at, id FROM kairen_branch_events
         WHERE project_id = ANY($1::text[]) AND ($2::timestamptz IS NULL OR at >= $2::timestamptz)
         ORDER BY at DESC, id DESC LIMIT $3
       ) latest ORDER BY at, id`,
      [projectIds, options.since ?? null, options.limit ?? null],
    );
    return decodeAll<BranchEvent>(rows);
  }

  async findProjectsByRepository(owner: string, name: string): Promise<Project[]> {
    const rows = await (await this.sql()).query<ProjectRow>(
      `SELECT ${PROJECT_COLUMNS} FROM kairen_projects WHERE lower(data->'repository'->>'owner') = lower($1) AND lower(data->'repository'->>'name') = lower($2)`,
      [owner, name],
    );
    return this.hydrate(decodeProjects(rows));
  }

  async markAllNotificationsRead(ownerId: string, readAt: string): Promise<number> {
    const rows = await (await this.sql()).query(
      `UPDATE kairen_notifications SET read_at = $2::timestamptz, data = jsonb_set(data, '{readAt}', to_jsonb($3::text))
       WHERE owner_id = $1 AND read_at IS NULL RETURNING id`,
      [ownerId, readAt, readAt],
    );
    return rows.length;
  }

  // ----- push subscriptions ---------------------------------------------------

  async savePushSubscription(subscription: PushSubscriptionRecord): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_push_subscriptions (endpoint, owner_id, created_at, data) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (endpoint) DO UPDATE SET owner_id = EXCLUDED.owner_id, created_at = EXCLUDED.created_at, data = EXCLUDED.data`,
      [subscription.endpoint, subscription.ownerId, subscription.createdAt, encode(subscription)],
    );
  }

  async deletePushSubscription(ownerId: string, endpoint: string): Promise<boolean> {
    const rows = await (await this.sql()).query(`DELETE FROM kairen_push_subscriptions WHERE owner_id = $1 AND endpoint = $2 RETURNING endpoint`, [ownerId, endpoint]);
    return rows.length > 0;
  }

  async listPushSubscriptions(ownerId: string): Promise<PushSubscriptionRecord[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_push_subscriptions WHERE owner_id = $1 ORDER BY created_at, endpoint`, [ownerId]);
    return decodeAll<PushSubscriptionRecord>(rows);
  }

  // ----- messaging channels ---------------------------------------------------

  async saveChannelNumber(number: ChannelNumber): Promise<void> {
    await (await this.sql()).query(
      `INSERT INTO kairen_channel_numbers (channel, address, owner_id, data) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (channel, address) DO UPDATE SET owner_id = EXCLUDED.owner_id, data = EXCLUDED.data`,
      [number.channel, number.address, number.ownerId, encode(number)],
    );
  }

  async getChannelNumber(channel: MessagingChannel, address: string): Promise<ChannelNumber | undefined> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_channel_numbers WHERE channel = $1 AND address = $2`, [channel, address]);
    return rows.length ? decode<ChannelNumber>(rows[0].data) : undefined;
  }

  async listChannelNumbers(ownerId: string, channel: MessagingChannel): Promise<ChannelNumber[]> {
    const rows = await (await this.sql()).query<DataRow>(`SELECT data FROM kairen_channel_numbers WHERE owner_id = $1 AND channel = $2 ORDER BY data->>'verifiedAt', address`, [ownerId, channel]);
    return rows.map((row) => decode<ChannelNumber>(row.data));
  }

  async listOwnersWithCommunicationNumber(address: string): Promise<string[]> {
    const rows = await (await this.sql()).query<{ owner_id: string }>(
      `SELECT owner_id FROM kairen_owner_teams
       WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(data->'team') AS seat WHERE seat->>'role' = 'assistant' AND seat->'communication'->>'number' = $1)`,
      [address],
    );
    return rows.map((row) => row.owner_id);
  }

  async claimChannelDelivery(channel: MessagingChannel, deliveryId: string, at: ISODateTime): Promise<boolean> {
    const rows = await (await this.sql()).query(
      `INSERT INTO kairen_channel_deliveries (channel, delivery_id, received_at) VALUES ($1, $2, $3) ON CONFLICT (channel, delivery_id) DO NOTHING RETURNING delivery_id`,
      [channel, deliveryId, at],
    );
    return rows.length > 0;
  }

  extensionStorage(): ExtensionStorage {
    return { kind: "sql", sql: () => this.sql() };
  }
}
