/** The schema, replayed whole every time a statement changes (AGENTS.md, "Database schema changes"). */

export const CONTROL_POSTGRES_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS kairen_projects (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    revision INTEGER NOT NULL,
    mission_seq INTEGER NOT NULL DEFAULT 0,
    data JSONB NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kairen_projects_owner_slug_idx ON kairen_projects (owner_id, slug)`,
  `CREATE TABLE IF NOT EXISTS kairen_missions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kairen_missions_number_idx ON kairen_missions (project_id, number)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kairen_missions_idea_idx ON kairen_missions ((data->'idea'->>'id')) WHERE data ? 'idea'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kairen_missions_recommendation_idx ON kairen_missions ((data->'recommendation'->>'id')) WHERE data ? 'recommendation'`,
  // One open "Create the design system" mission per project (CREATE_DESIGN_SYSTEM_TITLE; terminal statuses: released, cancelled).
  `CREATE UNIQUE INDEX IF NOT EXISTS kairen_missions_design_system_idx ON kairen_missions (project_id) WHERE data->>'title' = 'Create the design system' AND status NOT IN ('released', 'cancelled')`,
  `CREATE TABLE IF NOT EXISTS kairen_agent_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    mission_id TEXT,
    started_at TIMESTAMPTZ NOT NULL,
    seq BIGSERIAL NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_agent_runs_project_idx ON kairen_agent_runs (project_id, started_at DESC)`,
  `CREATE TABLE IF NOT EXISTS kairen_activities (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    mission_id TEXT,
    seq BIGSERIAL NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_activities_project_idx ON kairen_activities (project_id, seq DESC)`,
  `CREATE TABLE IF NOT EXISTS kairen_decisions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    mission_id TEXT,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_decisions_project_idx ON kairen_decisions (project_id, status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS kairen_releases (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_releases_project_idx ON kairen_releases (project_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS kairen_deliverables (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_deliverables_project_idx ON kairen_deliverables (project_id)`,
  `ALTER TABLE kairen_deliverables ADD COLUMN IF NOT EXISTS release_flag TEXT`,
  `ALTER TABLE kairen_projects ADD COLUMN IF NOT EXISTS exploration_seq INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE kairen_projects ADD COLUMN IF NOT EXISTS patch_release_cadence TEXT`,
  `CREATE TABLE IF NOT EXISTS kairen_explorations (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kairen_explorations_number_idx ON kairen_explorations (project_id, number)`,
  `CREATE TABLE IF NOT EXISTS kairen_runner_progress (
    mission_id TEXT PRIMARY KEY REFERENCES kairen_missions (id) ON DELETE CASCADE,
    updated_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS kairen_ideas (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL,
    seq BIGSERIAL NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_ideas_project_idx ON kairen_ideas (project_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS kairen_idea_sessions (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    seq BIGSERIAL NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_idea_sessions_owner_idx ON kairen_idea_sessions (owner_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS kairen_recommendations (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    mission_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_recommendations_project_idx ON kairen_recommendations (project_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS kairen_recommendations_mission_idx ON kairen_recommendations (mission_id)`,
  `CREATE TABLE IF NOT EXISTS kairen_recommendation_jobs (
    mission_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    updated_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_recommendation_jobs_project_idx ON kairen_recommendation_jobs (project_id)`,
  `CREATE TABLE IF NOT EXISTS kairen_analysis_progress (
    exploration_id TEXT PRIMARY KEY REFERENCES kairen_explorations (id) ON DELETE CASCADE,
    updated_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS kairen_documentation_jobs (
    release_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    updated_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_documentation_jobs_project_idx ON kairen_documentation_jobs (project_id)`,
  `CREATE TABLE IF NOT EXISTS kairen_backlog_items (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_backlog_items_project_idx ON kairen_backlog_items (project_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kairen_backlog_items_active_title_idx ON kairen_backlog_items (project_id, (${TITLE_KEY("data->>'title'")})) WHERE data->>'status' = 'active'`,
  `CREATE TABLE IF NOT EXISTS kairen_backlog_jobs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_backlog_jobs_project_idx ON kairen_backlog_jobs (project_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kairen_backlog_jobs_pending_idx ON kairen_backlog_jobs (project_id) WHERE data->>'status' = 'pending'`,
  // One row, id 'default': the deployment's own record, no owner's.
  `CREATE TABLE IF NOT EXISTS kairen_ai_connection (
    id TEXT PRIMARY KEY,
    data JSONB NOT NULL
  )`,
  // One row per account, on a deployment whose accounts are separate (accounts.ts).
  `CREATE TABLE IF NOT EXISTS kairen_account_ai_connections (
    owner_id TEXT PRIMARY KEY,
    data JSONB NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS kairen_github_identities (
    owner_id TEXT PRIMARY KEY,
    data JSONB NOT NULL
  )`,
  // The apps people connected to their account, such as Claude (lib/connector/connections.ts).
  `CREATE TABLE IF NOT EXISTS kairen_app_connections (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_app_connections_owner_idx ON kairen_app_connections (owner_id)`,
  // Who is invited, on a deployment whose accounts are separate (lib/auth/membership.ts).
  `CREATE TABLE IF NOT EXISTS kairen_invitations (
    owner_id TEXT PRIMARY KEY,
    login TEXT NOT NULL,
    invited_at TIMESTAMPTZ NOT NULL,
    joined_at TIMESTAMPTZ,
    leaving_at TIMESTAMPTZ
  )`,
  // Accounts erased a moment ago, until the sweep (account-deletion.ts).
  `CREATE TABLE IF NOT EXISTS kairen_erasures (
    owner_id TEXT PRIMARY KEY,
    erased_at TIMESTAMPTZ NOT NULL,
    host BOOLEAN NOT NULL,
    veqi_account_id TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS kairen_plan_tasks (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_plan_tasks_project_idx ON kairen_plan_tasks (project_id)`,
  `CREATE TABLE IF NOT EXISTS kairen_coach_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_coach_runs_project_idx ON kairen_coach_runs (project_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS kairen_audit_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_audit_runs_project_idx ON kairen_audit_runs (project_id, role, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS kairen_friction_reviews (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    status TEXT NOT NULL,
    lease_expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_friction_reviews_owner_idx ON kairen_friction_reviews (owner_id, created_at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kairen_friction_reviews_running_idx ON kairen_friction_reviews (owner_id) WHERE status = 'running'`,
  `CREATE TABLE IF NOT EXISTS kairen_owner_teams (
    owner_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS kairen_agency_profiles (
    workspace_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS kairen_project_visits (
    owner_id TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    last_viewed_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (owner_id, project_id)
  )`,
  `CREATE TABLE IF NOT EXISTS kairen_owners (
    owner_id TEXT PRIMARY KEY,
    updated_at TIMESTAMPTZ NOT NULL
  )`,
  `ALTER TABLE kairen_owners ADD COLUMN IF NOT EXISTS theme_id TEXT`,
  `ALTER TABLE kairen_owners ADD COLUMN IF NOT EXISTS theme_mode TEXT`,
  `ALTER TABLE kairen_owners ADD COLUMN IF NOT EXISTS light_theme_id TEXT`,
  `ALTER TABLE kairen_owners ADD COLUMN IF NOT EXISTS dark_theme_id TEXT`,
  `ALTER TABLE kairen_owners ADD COLUMN IF NOT EXISTS expanded_project_id TEXT`,
  `ALTER TABLE kairen_owners ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ`,
  `CREATE TABLE IF NOT EXISTS kairen_notifications (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    item_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    read_at TIMESTAMPTZ,
    data JSONB NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kairen_notifications_item_idx ON kairen_notifications (owner_id, item_key)`,
  `CREATE INDEX IF NOT EXISTS kairen_notifications_owner_idx ON kairen_notifications (owner_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS kairen_push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_push_subscriptions_owner_idx ON kairen_push_subscriptions (owner_id)`,
  `CREATE TABLE IF NOT EXISTS kairen_channel_numbers (
    channel TEXT NOT NULL,
    address TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    data JSONB NOT NULL,
    PRIMARY KEY (channel, address)
  )`,
  `CREATE TABLE IF NOT EXISTS kairen_channel_deliveries (
    channel TEXT NOT NULL,
    delivery_id TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (channel, delivery_id)
  )`,
  `CREATE TABLE IF NOT EXISTS kairen_usage_events (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    project_id TEXT REFERENCES kairen_projects (id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_usage_events_owner_idx ON kairen_usage_events (owner_id, created_at)`,
  // No foreign key: a model call is what it cost, and outlives its project.
  `CREATE TABLE IF NOT EXISTS kairen_model_calls (
    id TEXT PRIMARY KEY,
    owner_id TEXT,
    project_id TEXT,
    created_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_model_calls_created_idx ON kairen_model_calls (created_at)`,
  `CREATE INDEX IF NOT EXISTS kairen_model_calls_owner_idx ON kairen_model_calls (owner_id, created_at)`,
  // The branch map: what GitHub's webhook reported about each branch of a project's repository.
  `CREATE TABLE IF NOT EXISTS kairen_branch_events (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES kairen_projects (id) ON DELETE CASCADE,
    at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS kairen_branch_events_project_idx ON kairen_branch_events (project_id, at)`,
  // Mockups drawn in a conversation with Veqi: one row per version; `data` holds no `retained`, the screen's row says which version is.
  `CREATE TABLE IF NOT EXISTS kairen_mockup_versions (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    screen_key TEXT NOT NULL,
    version INTEGER NOT NULL,
    project_id TEXT REFERENCES kairen_projects (id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL,
    data JSONB NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS kairen_mockup_versions_number_idx ON kairen_mockup_versions (owner_id, conversation_id, screen_key, version)`,
  `CREATE TABLE IF NOT EXISTS kairen_mockup_screens (
    owner_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    screen_key TEXT NOT NULL,
    revision INTEGER NOT NULL,
    retained_version_id TEXT,
    PRIMARY KEY (owner_id, conversation_id, screen_key)
  )`,
  // Idea Lab (src/lib/idea-lab): read and written by that module only.
  `CREATE TABLE IF NOT EXISTS idea_lab_inspirations (
    id TEXT PRIMARY KEY,
    source_url TEXT NOT NULL,
    platform TEXT NOT NULL,
    user_note TEXT,
    caption TEXT,
    author TEXT,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    received_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idea_lab_inspirations_source_url_idx ON idea_lab_inspirations (source_url)`,
  `CREATE INDEX IF NOT EXISTS idea_lab_inspirations_status_idx ON idea_lab_inspirations (status, received_at)`,
  `CREATE TABLE IF NOT EXISTS idea_lab_analyses (
    inspiration_id TEXT PRIMARY KEY REFERENCES idea_lab_inspirations (id) ON DELETE CASCADE,
    transcript TEXT NOT NULL,
    summary TEXT NOT NULL,
    core_idea TEXT NOT NULL,
    ai_tech JSONB NOT NULL,
    themes JSONB NOT NULL,
    hook_reason TEXT NOT NULL,
    uncertain BOOLEAN NOT NULL,
    model TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idea_lab_analyses_themes_idx ON idea_lab_analyses USING GIN (themes)`,
  // The text a multimodal model read on the video's key frames (Mission #255); empty when none was read.
  `ALTER TABLE idea_lab_analyses ADD COLUMN IF NOT EXISTS on_screen_text TEXT NOT NULL DEFAULT ''`,
  // The analysis's meaning as a JSON vector, for the library's semantic search (Mission #257); null until embedded.
  `ALTER TABLE idea_lab_analyses ADD COLUMN IF NOT EXISTS embedding JSONB`,
  `CREATE TABLE IF NOT EXISTS idea_lab_syntheses (
    id TEXT PRIMARY KEY,
    period_start TIMESTAMPTZ NOT NULL,
    period_end TIMESTAMPTZ NOT NULL,
    trends JSONB NOT NULL,
    inspiration_ids TEXT[] NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idea_lab_syntheses_period_idx ON idea_lab_syntheses (period_start)`,
  // When the Monday digest went out on Telegram: set once, so a synthesis is never announced twice.
  `ALTER TABLE idea_lab_syntheses ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ`,
  `CREATE TABLE IF NOT EXISTS idea_lab_concepts (
    id TEXT PRIMARY KEY,
    synthesis_id TEXT NOT NULL REFERENCES idea_lab_syntheses (id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    one_liner TEXT NOT NULL,
    problem TEXT NOT NULL,
    target TEXT NOT NULL,
    value_prop TEXT NOT NULL,
    type TEXT NOT NULL,
    mvp_scope TEXT NOT NULL,
    monetization TEXT NOT NULL,
    competitors JSONB NOT NULL,
    scores JSONB NOT NULL,
    source_inspiration_ids TEXT[] NOT NULL,
    status TEXT NOT NULL,
    decision_reason TEXT,
    decided_at TIMESTAMPTZ,
    project_id TEXT,
    created_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idea_lab_concepts_synthesis_idx ON idea_lab_concepts (synthesis_id)`,
  `CREATE INDEX IF NOT EXISTS idea_lab_concepts_decided_idx ON idea_lab_concepts (decided_at)`,
  `CREATE TABLE IF NOT EXISTS idea_lab_preferences (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    statement TEXT NOT NULL,
    derived_from_concept_id TEXT REFERENCES idea_lab_concepts (id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS idea_lab_settings (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
  )`,
];

export const CONTROL_POSTGRES_SCHEMA_SQL = CONTROL_POSTGRES_SCHEMA_STATEMENTS.map((statement) => `${statement};`).join("\n\n");

/** SQL for a backlog title's comparison key: trimmed, whitespace collapsed, lower case (as in `backlog.ts`). */
export function TITLE_KEY(expression: string): string {
  return `btrim(regexp_replace(lower(${expression}), '\\s+', ' ', 'g'))`;
}
