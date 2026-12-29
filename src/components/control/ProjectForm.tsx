"use client";

import { uploadAttachment } from "@/lib/attachments/upload";
import { startTransition, useState, type ReactNode } from "react";
import type { ActionState } from "@/app/(app)/actions";
import { VoiceTextarea } from "@/components/speech/VoiceTextarea";
import { attachmentProblem, formatBytes, PROJECT_IMAGE_LIMITS } from "@/lib/control-plane/domain/attachments";
import { repairsBaseAutomatically, REVERT_DELAY_MINUTES_DEFAULT } from "@/lib/control-plane/autopilot";
import { BUSINESS_CONTEXT_FIELD_MAX_CHARS, DEFAULT_DESIGN_SYSTEM_PATH, PROJECT_IMAGE_FIELD, PROVISIONING_STEPS, type Project, type ProjectImageKind, type ProvisioningStep, type ProvisioningStepStatus } from "@/lib/control-plane/domain/types";
import type { ProvisioningStatusView } from "@/lib/control-plane/service";
import { FilledImage } from "./filled-image";
import { ActionButton, ActionResult, useFormActionState } from "./forms";
import { githubIntegrationStatus, PatchReleasesField, vercelIntegrationStatus } from "./project-settings-sections";
import { type SettingsCategory, useSettingsCategory } from "./settings-sidebar";
import { buttonClass, Card, CardHeader, cx, StatusToneBadge } from "./ui";

/**
 * Create a project, or edit its knowledge and settings. One page, a few
 * sections — deliberately not an enterprise configuration system.
 */

const INPUT = "w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field field";

function Field({ label, name, hint, error, children }: { label: string; name: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={name} className="block text-sm font-medium text-foreground">
        {label}
      </label>
      {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
      <div className="mt-1.5">{children}</div>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-danger-strong">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * One block of settings. Inside the settings shell it is a card of its
 * `category`, hidden (fields still in the form, still saved) while another
 * category is selected; elsewhere (the new-project form) a divided row.
 */
function Section({
  title,
  description,
  category,
  action,
  footer,
  children,
}: {
  title: string;
  description?: string;
  category?: SettingsCategory;
  action?: ReactNode;
  /** The Save of the category, inside the card of the fields it saves. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const selected = useSettingsCategory();
  const inShell = selected !== null;
  return (
    <section
      hidden={inShell && category !== undefined && category !== selected}
      data-settings-section={category}
      className={cx(
        "grid gap-5 lg:grid-cols-[16rem_minmax(0,1fr)]",
        inShell ? "card-premium rounded-2xl border border-surface-border bg-surface px-5 py-6 shadow-card sm:px-7" : "border-b border-surface-border py-7 last:border-b-0",
      )}
    >
      <div>
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {description ? <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p> : null}
        {action ? <div className="mt-3">{action}</div> : null}
      </div>
      <div className="min-w-0 space-y-4">{children}</div>
      {footer ? (
        <div data-settings-save="" className="flex flex-wrap items-center justify-end gap-3 border-t border-surface-border pt-4 lg:col-span-2">
          {footer}
        </div>
      ) : null}
    </section>
  );
}

/** The knowledge fields: an error on one of them opens the editor so it can be seen. */
const KNOWLEDGE_FIELDS = ["brief", "knowledge", "techStack", "designSystemPath"];

/** The repository fields, likewise for the GitHub editor. */
const REPOSITORY_FIELDS = ["repository", "defaultBranch", "productionBranch"];

/**
 * A summary with an editor behind an Edit button. Cancel closes it and
 * remounts its fields (`draft`) with the saved values; a refusal on one of
 * `fields` opens it, until Cancel puts that refusal aside.
 */
function useSummaryEditor(fields: readonly string[], initialOpen: boolean) {
  const [editing, setEditing] = useState(initialOpen);
  const [draft, setDraft] = useState(0);
  const [setAside, setSetAside] = useState<ActionState>();
  return {
    draft,
    isOpen: (state: ActionState) => editing || (fields.includes(state.field ?? "") && state !== setAside),
    edit: () => setEditing(true),
    close: () => setEditing(false),
    cancel: (state: ActionState) => {
      setEditing(false);
      setDraft((value) => value + 1);
      setSetAside(state);
    },
  };
}

/** An open editor's Cancel and Save: the same form and save as the bar at the bottom, at the loaded revision. */
function EditorActions({ state, pending, submitLabel, onCancel }: { state: ActionState; pending: boolean; submitLabel: string; onCancel: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-3 border-t border-surface-border pt-4">
      <ActionResult state={state} />
      <button type="button" disabled={pending} onClick={onCancel} className={cx(buttonClass("secondary"), "pointer-coarse:min-h-11")}>
        Cancel
      </button>
      <button type="submit" disabled={pending} className={cx(buttonClass("primary"), "pointer-coarse:min-h-11")}>
        {pending ? "Saving…" : submitLabel}
      </button>
    </div>
  );
}

/** The repository's read-only summary in the settings shell: its status, the repository and both branches. */
function RepositorySummary({ project, githubConnected }: { project: Project; githubConnected?: boolean }) {
  const repository = project.repository;
  const productionBranch = project.settings.productionBranch;
  const status = githubConnected === undefined ? undefined : githubIntegrationStatus({ connected: githubConnected, hasRepository: Boolean(repository) });
  return (
    <div data-repository-summary="" className="space-y-3">
      {status ? <StatusToneBadge tone={status.tone}>{status.label}</StatusToneBadge> : null}
      <dl className="grid gap-3 sm:grid-cols-3">
        <SummaryChip label="Repository" value={repository ? <span className="font-mono text-[13px]">{`${repository.owner}/${repository.name}`}</span> : "Not set"} muted={!repository} />
        <SummaryChip label="Main branch" value={repository?.defaultBranch ? <span className="font-mono text-[13px]">{repository.defaultBranch}</span> : "Read from GitHub"} muted={!repository?.defaultBranch} />
        <SummaryChip
          label="Production branch"
          value={productionBranch ? <span className="font-mono text-[13px]">{productionBranch}</span> : "None: production on every merge"}
          muted={!productionBranch}
        />
      </dl>
    </div>
  );
}

/** One read-only fact of the knowledge summary. */
function SummaryChip({ label, value, muted }: { label: string; value: ReactNode; muted?: boolean }) {
  return (
    <div className="min-w-0 rounded-xl border border-surface-border bg-surface-alt/60 px-3.5 py-3">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className={cx("mt-0.5 break-words text-sm font-normal", muted ? "text-muted-foreground" : "text-foreground")}>{value}</dd>
    </div>
  );
}

/**
 * The knowledge's read-only summary in the settings shell: the brief, the
 * persistent context, the technology and the design system's path and
 * status. "Edit knowledge" opens the fields below it.
 */
function KnowledgeSummary({ project, designSystemStatus }: { project: Project; designSystemStatus?: string }) {
  const brief = project.brief.trim();
  const knowledge = project.knowledge.trim();
  return (
    <div data-knowledge-summary="" className="space-y-4">
      <div>
        <p className="text-xs font-medium text-muted-foreground">Product brief</p>
        <p className={cx("mt-1.5 line-clamp-6 whitespace-pre-line rounded-xl border border-surface-border bg-surface-alt/60 p-4 text-sm leading-6", brief ? "text-foreground" : "text-muted-foreground")}>
          {brief || "No brief yet."}
        </p>
      </div>
      <dl className="grid gap-3 sm:grid-cols-2">
        <SummaryChip label="Persistent context" value={knowledge ? <span className="line-clamp-4 whitespace-pre-line">{knowledge}</span> : "Empty"} muted={!knowledge} />
        <SummaryChip label="Technology" value={project.techStack.length ? project.techStack.join(", ") : "Not set"} muted={!project.techStack.length} />
        <SummaryChip label="Design system path" value={<span className="font-mono text-[13px]">{project.settings.designSystemPath ?? DEFAULT_DESIGN_SYSTEM_PATH}</span>} />
        {designSystemStatus ? <SummaryChip label="Design system status" value={designSystemStatus} /> : null}
      </dl>
    </div>
  );
}

function LongText({ name, label, hint, initial, rows, error }: { name: string; label: string; hint?: string; initial: string; rows: number; error?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <Field label={label} name={name} hint={hint} error={error}>
      <VoiceTextarea id={name} name={name} value={value} onValueChange={setValue} rows={rows} dictationLabel={`Dictate the ${label.toLowerCase()}`} className={`${INPUT} pr-11 leading-6`} />
    </Field>
  );
}

/** A file picked for a project image: uploading straight to Vercel Blob, uploaded, or refused. */
interface DraftImage {
  name: string;
  progress: number;
  url?: string;
  error?: string;
}

/**
 * One project image (logo or favicon) with its own form and save: the picked
 * file uploads to Vercel Blob first, then Save stores its URL at the revision
 * the page was loaded at. Remove goes back to the default mark.
 */
function ProjectImageField({
  kind,
  label,
  hint,
  project,
  action,
  uploadsEnabled,
}: {
  kind: ProjectImageKind;
  label: string;
  hint: string;
  project: Project;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  uploadsEnabled: boolean;
}) {
  const [draft, setDraft] = useState<DraftImage | null>(null);
  const { state, formAction, pending } = useFormActionState(async (previous: ActionState, form: FormData) => {
    const result = await action(previous, form);
    if (result.ok) setDraft(null);
    return result;
  });
  const current = project[PROJECT_IMAGE_FIELD[kind]];
  const shown = draft?.url ?? current;
  const inputId = `project-${kind}`;

  const pick = (file: File | undefined) => {
    if (!file) return;
    const problem = attachmentProblem(file, PROJECT_IMAGE_LIMITS);
    if (problem) {
      setDraft({ name: file.name, progress: 0, error: problem });
      return;
    }
    setDraft({ name: file.name, progress: 0 });
    uploadAttachment(file, {
      contentType: file.type,
      onUploadProgress: ({ percentage }) => setDraft((latest) => (latest?.name === file.name ? { ...latest, progress: percentage } : latest)),
    }).then(
      (blob) => setDraft((latest) => (latest?.name === file.name ? { ...latest, url: blob.url, progress: 100 } : latest)),
      (error: unknown) => setDraft((latest) => (latest?.name === file.name ? { ...latest, error: error instanceof Error ? error.message : "Upload failed" } : latest)),
    );
  };

  return (
    <form
      action={formAction}
      onSubmit={(event) => {
        event.preventDefault();
        // The submitter says which button: Save or Remove.
        const form = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
        startTransition(() => formAction(form));
      }}
      className="flex flex-col gap-3 sm:flex-row sm:items-start"
    >
      <input type="hidden" name="revision" value={project.revision} />
      <input type="hidden" name="current" value={current ?? ""} />
      <input type="hidden" name="image" value={draft?.url ? JSON.stringify([{ url: draft.url, name: draft.name }]) : ""} />
      {shown ? (
        <FilledImage src={shown} alt={`${label} of ${project.name}`} className={kind === "logo" ? "h-14 w-14 rounded-2xl border border-surface-border" : "h-8 w-8 rounded-lg border border-surface-border"} />
      ) : kind === "logo" ? (
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-accent to-accent-emphasis text-2xl font-bold text-white" aria-hidden="true">
          {project.name.trim().charAt(0).toUpperCase() || "?"}
        </span>
      ) : (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-dashed border-surface-border-strong text-xs font-bold text-muted-foreground" aria-hidden="true">
          {project.name.trim().charAt(0).toUpperCase() || "?"}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <Field label={label} name={inputId} hint={hint} error={draft?.error ?? (state.field === kind ? state.error : undefined)}>
          <input
            id={inputId}
            type="file"
            accept={PROJECT_IMAGE_LIMITS.accept}
            disabled={!uploadsEnabled || pending}
            onChange={(event) => pick(event.currentTarget.files?.[0])}
            className="block w-full text-sm text-muted-foreground file:mr-3 file:rounded-lg file:border file:border-surface-border-strong file:bg-surface file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-foreground hover:file:bg-surface-alt"
          />
        </Field>
        {draft && !draft.url && !draft.error ? <p className="mt-1 text-xs text-muted-foreground">Uploading… {Math.round(draft.progress)}%</p> : null}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="submit" disabled={pending || !draft?.url} className={buttonClass("primary", "sm")}>
            {pending ? "Saving…" : `Save ${label.toLowerCase()}`}
          </button>
          {current ? (
            <button type="submit" name="remove" value="1" disabled={pending} className={buttonClass("secondary", "sm")}>
              Remove
            </button>
          ) : null}
          <ActionResult state={state.field === kind ? { ...state, error: undefined } : state} />
        </div>
      </div>
    </form>
  );
}

/**
 * The project's logo (the project header) and favicon (the sidebar and the
 * project cards), each saved on its own; without one, the default mark.
 */
export function ProjectImagesSettings({
  project,
  logoAction,
  faviconAction,
  uploadsEnabled,
}: {
  project: Project;
  logoAction: (state: ActionState, form: FormData) => Promise<ActionState>;
  faviconAction: (state: ActionState, form: FormData) => Promise<ActionState>;
  /** A Vercel Blob store is connected (`BLOB_READ_WRITE_TOKEN`); without it nothing can be uploaded. */
  uploadsEnabled: boolean;
}) {
  const limits = `${PROJECT_IMAGE_LIMITS.kinds}, up to ${formatBytes(PROJECT_IMAGE_LIMITS.maxBytes)}.`;
  return (
    <Section title="Logo & favicon" description="Shown for this project in Kairen. Without one, the project keeps its default mark.">
      {uploadsEnabled ? null : <p className="text-xs text-muted-foreground">Uploading needs a Vercel Blob store connected to this deployment (BLOB_READ_WRITE_TOKEN).</p>}
      <ProjectImageField kind="logo" label="Logo" hint={`Replaces the mark in the project header. ${limits}`} project={project} action={logoAction} uploadsEnabled={uploadsEnabled} />
      <ProjectImageField kind="favicon" label="Favicon" hint={`A small square icon beside the project's name in the sidebar. ${limits}`} project={project} action={faviconAction} uploadsEnabled={uploadsEnabled} />
    </Section>
  );
}

export const PROVISIONING_STEP_LABEL: Record<ProvisioningStep, string> = {
  vercel_project: "Vercel project",
  database: "Database",
  env_vars: "Environment variables",
  urls: "Preview and production URLs",
};

const PROVISIONING_STATUS_BADGE: Record<ProvisioningStepStatus, { label: string; className: string }> = {
  todo: { label: "To do", className: "bg-surface-alt text-muted-foreground" },
  done: { label: "Done", className: "bg-success-soft text-success-strong" },
  failed: { label: "Failed", className: "bg-danger-soft text-danger-strong" },
};

export const VERCEL_NOT_CONFIGURED_LABEL = "Vercel is not configured";

/**
 * Provisioning the project's hosting (Vercel, its database, DATABASE_URL, the
 * URLs): each step's status with the reason it failed, and a button that runs
 * again only the steps not done. Without KAIREN_VERCEL_TOKEN it only says so:
 * no button, so nothing can reach Vercel.
 */
export function ProvisioningSettings({ status, hasRepository, provisionAction }: { status: ProvisioningStatusView; hasRepository: boolean; provisionAction: () => Promise<ActionState> }) {
  const started = PROVISIONING_STEPS.some((step) => status.steps[step].status !== "todo");
  const finished = PROVISIONING_STEPS.every((step) => status.steps[step].status === "done");
  const summary = vercelIntegrationStatus(status, hasRepository);
  return (
    <Card id="provisioning">
      <CardHeader
        title="Vercel and database"
        description={
          status.configured
            ? hasRepository
              ? "The Vercel project linked to the repository, its Postgres database if the stack has one, DATABASE_URL in production and preview, then the URLs."
              : "Connect a GitHub repository to the project to provision it on Vercel."
            : undefined
        }
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <StatusToneBadge tone={summary.tone}>{summary.label}</StatusToneBadge>
            {status.configured && hasRepository && !finished ? (
              <ActionButton action={provisionAction} label={started ? "Retry" : "Provision"} pendingLabel="Provisioning…" size="sm" />
            ) : null}
          </div>
        }
      />
      {status.configured ? (
        <ul className="divide-y divide-surface-border">
          {PROVISIONING_STEPS.map((step) => {
            const state = status.steps[step];
            const badge = PROVISIONING_STATUS_BADGE[state.status];
            return (
              <li key={step} className="flex items-start justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{PROVISIONING_STEP_LABEL[step]}</p>
                  {state.status === "failed" && state.message ? <p className="mt-0.5 break-words text-xs text-danger-strong">{state.message}</p> : null}
                </div>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${badge.className}`}>{badge.label}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p role="status" className="px-5 pb-4 text-sm text-muted-foreground">
          {VERCEL_NOT_CONFIGURED_LABEL}: add KAIREN_VERCEL_TOKEN to this deployment&apos;s environment variables.
        </p>
      )}
      {status.configured && (status.previewUrl || status.productionUrl) ? (
        <dl className="grid gap-1 border-t border-surface-border px-5 py-3.5 text-xs text-muted-foreground sm:grid-cols-2">
          {status.productionUrl ? (
            <div className="min-w-0">
              <dt>Production</dt>
              <dd className="truncate text-foreground">{status.productionUrl}</dd>
            </div>
          ) : null}
          {status.previewUrl ? (
            <div className="min-w-0">
              <dt>Preview</dt>
              <dd className="truncate text-foreground">{status.previewUrl}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </Card>
  );
}

export function ProjectForm({
  action,
  project,
  settingsFingerprint,
  submitLabel,
  designSystemStatus,
  initialKnowledgeEditing = false,
  githubConnected,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  project?: Project;
  /** `projectSettingsFingerprint` of `project`, read on the server: lets a save through when only Kairen's bookkeeping changed since. */
  settingsFingerprint?: string;
  submitLabel: string;
  /** `designSystemStatusLine(project)`, for the knowledge summary. */
  designSystemStatus?: string;
  /** Start with the knowledge editor open (the settings shell starts on the summary). */
  initialKnowledgeEditing?: boolean;
  /** Whether GitHub answers for this project, for the repository summary's status. */
  githubConnected?: boolean;
}) {
  // In the settings shell the knowledge and the repository are summaries with an editor behind an Edit button.
  const knowledge = useSummaryEditor(KNOWLEDGE_FIELDS, initialKnowledgeEditing);
  const repository = useSummaryEditor(REPOSITORY_FIELDS, false);
  const { state, formAction, onSubmit, pending } = useFormActionState(async (previous: ActionState, form: FormData) => {
    const result = await action(previous, form);
    // Saved: back to the summaries. Refused (a field, a newer revision): the editors stay open with what was typed.
    if (result.ok) {
      knowledge.close();
      repository.close();
    }
    return result;
  });
  const error = (field: string) => (state.field === field ? state.error : undefined);
  const editing = Boolean(project);
  const inShell = useSettingsCategory() !== null;
  const summarized = inShell && editing;
  const editorOpen = !summarized || knowledge.isOpen(state);
  const repositoryEditorOpen = !summarized || repository.isOpen(state);
  const saveButton = (
    <>
      <ActionResult state={state} />
      <button type="submit" disabled={pending} className={cx(buttonClass("primary"), "pointer-coarse:min-h-11")}>
        {pending ? "Saving…" : submitLabel}
      </button>
    </>
  );
  // In the shell the Save sits in the last card of the selected category, with the fields it saves;
  // an open editor has its own Save, so its card does not repeat it.
  const footer = summarized ? saveButton : undefined;

  return (
    <form action={formAction} onSubmit={onSubmit} className={inShell ? "flex flex-col gap-6" : undefined}>
      {/* The revision this page was loaded at: a save after someone else's is refused instead of overwriting it. */}
      {editing ? <input type="hidden" name="revision" value={project!.revision} /> : null}
      {editing && settingsFingerprint ? <input type="hidden" name="settingsFingerprint" value={settingsFingerprint} /> : null}
      <Section title="Project" description="What it is, in a sentence, and where it lives in Kairen." category="general">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" name="name" error={error("name")}>
            <input id="name" name="name" required maxLength={80} defaultValue={project?.name} className={INPUT} />
          </Field>
          <Field label="Address" name="slug" hint={editing ? undefined : "Leave empty to derive it from the name"} error={error("slug")}>
            <div className="flex items-center rounded-lg border border-surface-border-strong bg-surface-alt/60 focus-within:border-accent">
              <span className="pl-3 text-sm text-muted-foreground">/projects/</span>
              <input id="slug" name="slug" maxLength={40} defaultValue={project?.slug} className="w-full rounded-r-lg bg-surface px-2 py-2 text-sm focus:outline-none" />
            </div>
          </Field>
        </div>
        <Field label="Short description" name="description" error={error("description")}>
          <input id="description" name="description" maxLength={280} defaultValue={project?.description} className={INPUT} />
        </Field>
        {editing && project!.status !== "archived" ? (
          <Field label="Status" name="status" hint="To archive this project, use Archive in the Danger zone, under Deployment.">
            <select id="status" name="status" defaultValue={project!.status} className={INPUT}>
              <option value="active">Active — agents work on it</option>
              <option value="paused">Paused — nothing advances</option>
            </select>
          </Field>
        ) : null}
      </Section>

      <Section
        title="Knowledge"
        description="Every agent reads this before working. The brief is the product; the knowledge is what must stay true (conventions, constraints, decisions)."
        category="general"
        footer={editorOpen ? undefined : footer}
        action={
          summarized && !editorOpen ? (
            <button type="button" onClick={knowledge.edit} className={cx(buttonClass("secondary", "sm"), "pointer-coarse:min-h-11")}>
              Edit knowledge
            </button>
          ) : null
        }
      >
        {summarized && !editorOpen ? <KnowledgeSummary project={project!} designSystemStatus={designSystemStatus} /> : null}
        {/* Always in the form, so every save sends the knowledge as it is; shown while editing. */}
        <div key={knowledge.draft} hidden={!editorOpen} data-knowledge-editor="" className="space-y-4">
          <LongText name="brief" label="Product brief" initial={project?.brief ?? ""} rows={editing ? 12 : 8} error={error("brief")} />
          {editing ? (
            <LongText
              name="knowledge"
              label="Persistent context"
              hint="Conventions, architecture notes, decisions. Durable engineering knowledge also belongs in the repository (docs, ADRs)."
              initial={project!.knowledge}
              rows={8}
              error={error("knowledge")}
            />
          ) : null}
          <Field label="Technology" name="techStack" hint="Comma-separated" error={error("techStack")}>
            <input id="techStack" name="techStack" defaultValue={project?.techStack.join(", ")} className={INPUT} />
          </Field>
          {editing ? (
            <Field
              label="Design system path"
              name="designSystemPath"
              hint="The repository directory whose README.md (and responsive.md, if present) describe the design system. Read on the main branch when you save."
              error={error("designSystemPath")}
            >
              <input id="designSystemPath" name="designSystemPath" defaultValue={project!.settings.designSystemPath ?? DEFAULT_DESIGN_SYSTEM_PATH} className={`${INPUT} max-w-md`} />
            </Field>
          ) : null}
          {summarized ? <EditorActions state={state} pending={pending} submitLabel={submitLabel} onCancel={() => knowledge.cancel(state)} /> : null}
        </div>
      </Section>

      <Section
        title="GitHub"
        description="The engineering source of truth. Kairen writes issues, dispatches coding agents, reads pull requests and CI, merges and tags releases here."
        category="integrations"
        footer={repositoryEditorOpen ? undefined : footer}
        action={
          summarized && !repositoryEditorOpen ? (
            <button type="button" onClick={repository.edit} className={cx(buttonClass("secondary", "sm"), "pointer-coarse:min-h-11")}>
              Edit repository
            </button>
          ) : null
        }
      >
        {summarized && !repositoryEditorOpen ? <RepositorySummary project={project!} githubConnected={githubConnected} /> : null}
        {/* Always in the form, so every save sends the repository as it is; shown while editing. */}
        <div key={repository.draft} hidden={!repositoryEditorOpen} data-repository-editor="" className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Field label="Repository" name="repository" hint="owner/name or a github.com URL — optional. An empty repository is fine: Kairen makes its first commit." error={error("repository")}>
              <input
                id="repository"
                name="repository"
                defaultValue={project?.repository ? `${project.repository.owner}/${project.repository.name}` : ""}
                className={INPUT}
              />
            </Field>
            <Field label="Main branch" name="defaultBranch" hint={editing ? undefined : "Read from GitHub when empty"} error={error("defaultBranch")}>
              <input id="defaultBranch" name="defaultBranch" defaultValue={project?.repository?.defaultBranch} className={INPUT} />
            </Field>
          </div>
          <label className="flex items-start gap-2 text-sm text-foreground pointer-coarse:min-h-11">
            <input type="checkbox" name="createRepository" className="mt-1 h-3.5 w-3.5" />
            <span>
              Create this repository on GitHub
              <span className="block text-xs text-muted-foreground">
                Private and empty; Kairen makes its first commit. Only a repository the project does not have yet is created, and one that already exists is used as it is. With the Kairen GitHub App, only in an organization it is installed on: GitHub does not let an app create a repository on a personal account.
              </span>
            </span>
          </label>
          {editing ? (
            <Field
              label="Production branch"
              name="productionBranch"
              hint="Optional, e.g. production: the branch your host deploys to production. Approving a release fast-forwards it to the release's tag, and every release waits for your approval. Leave empty for production on every merge."
              error={error("productionBranch")}
            >
              <input id="productionBranch" name="productionBranch" defaultValue={project!.settings.productionBranch ?? ""} className={`${INPUT} max-w-md`} />
            </Field>
          ) : null}
          {summarized ? <EditorActions state={state} pending={pending} submitLabel={submitLabel} onCancel={() => repository.cancel(state)} /> : null}
        </div>
      </Section>

      <Section
        title="Environments & version"
        description="Where the product runs. Without a production branch (set with the repository under Integrations), production deploys follow the main branch and Kairen records and tags each release. With one, the main branch deploys a QA environment and approving a release moves the production branch to it."
        category="deployment"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Preview / QA URL" name="previewUrl" error={error("previewUrl")}>
            <input id="previewUrl" name="previewUrl" defaultValue={project?.environments.preview} className={INPUT} />
          </Field>
          <Field label="Production URL" name="productionUrl" error={error("productionUrl")}>
            <input id="productionUrl" name="productionUrl" defaultValue={project?.environments.production} className={INPUT} />
          </Field>
        </div>
        <Field label="Current version" name="currentVersion" hint="The version in production today" error={error("currentVersion")}>
          <input id="currentVersion" name="currentVersion" defaultValue={project?.currentVersion ?? "0.1.0"} className={`${INPUT} max-w-40`} />
        </Field>
      </Section>

      {editing ? (
        <Section title="Business" description="Where the product stands as a business. Optional: leave any field empty." category="saas" footer={footer}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Stage" name="businessStage" error={error("businessStage")}>
              <select id="businessStage" name="businessStage" defaultValue={project!.businessContext?.stage ?? "none"} className={INPUT}>
                <option value="none">Not set</option>
                <option value="idea">Idea</option>
                <option value="pre_launch">Pre-launch</option>
                <option value="launched">Launched</option>
                <option value="growing">Growing</option>
              </select>
            </Field>
            <Field label="Target customer" name="businessTargetCustomer" error={error("businessTargetCustomer")}>
              <input id="businessTargetCustomer" name="businessTargetCustomer" maxLength={BUSINESS_CONTEXT_FIELD_MAX_CHARS} defaultValue={project!.businessContext?.targetCustomer} className={INPUT} />
            </Field>
            <Field label="Planned price" name="businessPlannedPrice" error={error("businessPlannedPrice")}>
              <input id="businessPlannedPrice" name="businessPlannedPrice" maxLength={BUSINESS_CONTEXT_FIELD_MAX_CHARS} defaultValue={project!.businessContext?.plannedPrice} className={INPUT} />
            </Field>
            <Field label="Current revenue" name="businessCurrentRevenue" hint="As you would state it; Kairen reads no payment data." error={error("businessCurrentRevenue")}>
              <input id="businessCurrentRevenue" name="businessCurrentRevenue" maxLength={BUSINESS_CONTEXT_FIELD_MAX_CHARS} defaultValue={project!.businessContext?.currentRevenue} className={INPUT} />
            </Field>
          </div>
        </Section>
      ) : null}

      {editing ? (
        <Section title="Rules" description="How much Kairen does on its own." category="agents" footer={footer}>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Merging" name="mergePolicy">
              <select id="mergePolicy" name="mergePolicy" defaultValue={project!.settings.mergePolicy} className={INPUT}>
                <option value="manual">Merge on my click</option>
                <option value="auto">Merge automatically when safe</option>
              </select>
            </Field>
            <Field label="Parallel development" name="maxParallelDevelopment">
              <input id="maxParallelDevelopment" name="maxParallelDevelopment" type="number" min={1} max={10} defaultValue={project!.settings.maxParallelDevelopment} className={INPUT} />
            </Field>
            <Field label="Correction rounds before asking" name="maxCorrectionRounds">
              <input id="maxCorrectionRounds" name="maxCorrectionRounds" type="number" min={0} max={10} defaultValue={project!.settings.maxCorrectionRounds} className={INPUT} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="New requests start on" name="defaultTrack" hint="Autopilot: the agents take the mission all the way — Kairen answers their questions, merges and releases it. Pair: you build it in your own Claude Code session from its GitHub issue.">
              <select id="defaultTrack" name="defaultTrack" defaultValue={project!.settings.defaultTrack ?? "none"} className={INPUT}>
                <option value="none">The rules above (Kairen asks)</option>
                <option value="autopilot">Autopilot</option>
                <option value="pair">Pair (I build it in Claude Code)</option>
              </select>
            </Field>
            <Field label="Releases" name="releasePolicy" hint="Autopilot missions are always released automatically.">
              <select id="releasePolicy" name="releasePolicy" defaultValue={project!.settings.releasePolicy ?? "manual"} className={INPUT}>
                <option value="manual">Publish on my approval</option>
                <option value="auto">Publish automatically (patch, minor for a feature)</option>
              </select>
            </Field>
            <Field label="Cost ceiling per mission ($)" name="missionCostLimitUsd" hint="Estimated from list prices. Past it, the mission waits for you. Empty: no ceiling.">
              <input id="missionCostLimitUsd" name="missionCostLimitUsd" type="number" min={1} max={10000} step="0.01" defaultValue={project!.settings.missionCostLimitUsd ?? ""} className={INPUT} />
            </Field>
          </div>
          <Field label="Repair the base branch automatically" name="repairBaseAutomatically" hint="On an Autopilot project, when the base branch goes red, open the repair mission by itself instead of proposing it: at most one per incident, never past the cost ceiling. Default: On.">

            <select id="repairBaseAutomatically" name="repairBaseAutomatically" defaultValue={repairsBaseAutomatically(project!) ? "on" : "off"} className={`${INPUT} max-w-md`}>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </Field>
          <Field label="Revert a breaking merge after (minutes)" name="revertDelayMinutes" hint="When an automatic merge turned the base branch red and it is still red this long after merges paused, Kairen opens a pull request reverting that merge. It also reverts as soon as the repair mission ends without merging. At most one revert per incident, only for a merge Kairen made, never past the cost ceiling. Default: 120 minutes.">

            <input id="revertDelayMinutes" name="revertDelayMinutes" type="number" min={0} max={10080} step={1} defaultValue={project!.settings.revertDelayMinutes ?? REVERT_DELAY_MINUTES_DEFAULT} className={`${INPUT} max-w-md`} />
          </Field>
          <Field label="QA opens the application" name="qaOpensApp" hint="QA installs the pull request, starts the application and uses it in a browser, and its screenshots appear with its verdict. Only when QA runs on Claude Code. Each check takes longer and costs more, up to $12 instead of $5 at list prices. An application that needs a database or a secret to start may not open there: QA then reads the code and says so. Default: Off.">
            <select id="qaOpensApp" name="qaOpensApp" defaultValue={project!.settings.qaOpensApp ? "on" : "off"} className={`${INPUT} max-w-md`}>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </Field>
          <Field
            label="Claude Code billing"
            name="developerBilling"
            hint="Which credential of Kairen's runner pays for the Developer's runs. Automatic uses your Claude plan and goes on with the API key when the plan's usage limit is reached. When your missions run on your Claude plan (Settings, AI connection), every run uses the plan, whatever is chosen here."
          >
            <select id="developerBilling" name="developerBilling" defaultValue={project!.settings.developerBilling ?? "auto"} className={`${INPUT} max-w-md`}>
              <option value="auto">Automatic — Claude plan, then the API key at its limit</option>
              <option value="plan">Claude plan only</option>
              <option value="api">API key only</option>
            </select>
          </Field>
        </Section>
      ) : null}

      {editing ? (
        <Section title="Patch releases" description="When fixes reach production, and how releases are cut." category="deployment" footer={footer}>
          <PatchReleasesField project={project!} selectClassName={`${INPUT} max-w-md`} />
          <p className="text-xs text-muted-foreground">
            {project!.settings.productionBranch
              ? `Merges deploy the QA environment; approving a release moves ${project!.settings.productionBranch} to it, which deploys production. Releases always wait for your approval.`
              : "Production deploys when a mission merges; releases tag and record what shipped."}
          </p>
        </Section>
      ) : null}

      {summarized ? null : (
        <div className="sticky bottom-0 flex items-center justify-end gap-3 border-t border-surface-border bg-surface/95 py-4 backdrop-blur">
          <ActionResult state={state} />
          <button type="submit" disabled={pending} className={buttonClass("primary")}>
            {pending ? "Saving…" : submitLabel}
          </button>
        </div>
      )}
    </form>
  );
}
