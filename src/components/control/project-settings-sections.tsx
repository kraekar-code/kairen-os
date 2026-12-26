import type { ReactNode } from "react";
import { patchReleaseCadenceOf, PROVISIONING_STEPS, type PatchReleaseCadence, type Project } from "@/lib/control-plane/domain/types";
import type { ProvisioningStatusView } from "@/lib/control-plane/service";
import type { ActionState } from "./action-state";
import { ArchiveProjectDialog } from "./ArchiveProjectDialog";
import { ActionButton } from "./forms";
import { ButtonLink, Card, CardHeader, StatusToneBadge, type StatusTone } from "./ui";

type ProjectAction = () => Promise<ActionState | void>;

/** What a connection's status pill says, and in which tone. */
export interface IntegrationStatus {
  label: string;
  tone: StatusTone;
}

export function githubIntegrationStatus({ connected, hasRepository }: { connected: boolean; hasRepository: boolean }): IntegrationStatus {
  if (connected) return { label: "Connected", tone: "success" };
  return hasRepository ? { label: "Not connected", tone: "failed" } : { label: "No repository", tone: "pending" };
}

/** Vercel/Neon provisioning at a glance: a failed step wins, then done, started or not started. */
export function vercelIntegrationStatus(status: ProvisioningStatusView, hasRepository: boolean): IntegrationStatus {
  if (!status.configured) return { label: "Not configured", tone: "pending" };
  const steps = PROVISIONING_STEPS.map((step) => status.steps[step].status);
  if (steps.includes("failed")) return { label: "Provisioning failed", tone: "failed" };
  if (steps.every((step) => step === "done")) return { label: "Configured", tone: "success" };
  if (!hasRepository) return { label: "Needs a repository", tone: "pending" };
  return steps.includes("done") ? { label: "Partly provisioned", tone: "warning" } : { label: "Not provisioned", tone: "warning" };
}

/** A connected-or-not service (Customers, an extension's). */
export function connectionStatus(connected: boolean): IntegrationStatus {
  return connected ? { label: "Connected", tone: "success" } : { label: "Not configured", tone: "warning" };
}

/**
 * The Integrations category's overview: one row per service with its status,
 * linking to the card below that holds its settings and actions.
 */
export function IntegrationsOverview({ items }: { items: readonly { id: string; name: string; hint: string; status: IntegrationStatus }[] }) {
  return (
    <Card>
      <CardHeader title="Active connections" description="Each connection has its own settings and actions below." />
      <ul data-integrations-overview="" className="divide-y divide-surface-border border-t border-surface-border">
        {items.map((item) => (
          <li key={item.id} data-integration={item.id}>
            <a
              href={`#${item.id}`}
              className="flex items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-surface-alt focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent pointer-coarse:min-h-11"
            >
              <span className="min-w-0">
                <span className="block text-sm font-medium text-foreground">{item.name}</span>
                <span className="block text-xs text-muted-foreground">{item.hint}</span>
              </span>
              <StatusToneBadge tone={item.status.tone}>{item.status.label}</StatusToneBadge>
            </a>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The repository the project works on, with the buttons to test the connection and to sync with GitHub. */
export function GitHubConnectionCard({
  description,
  hasRepository,
  connected,
  setupHref,
  testAction,
  syncAction,
}: {
  description: string | undefined;
  hasRepository: boolean;
  connected: boolean;
  /** The Developer's guided setup, when it works in the repository itself. */
  setupHref?: string;
  testAction: ProjectAction;
  syncAction: ProjectAction;
}) {
  const status = githubIntegrationStatus({ connected, hasRepository });
  return (
    <Card>
      <CardHeader
        title="GitHub connection"
        description={description}
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <StatusToneBadge tone={status.tone}>{status.label}</StatusToneBadge>
            {setupHref ? (
              <ButtonLink href={setupHref} size="sm">
                Set up the Developer
              </ButtonLink>
            ) : null}
            {connected ? <ActionButton action={syncAction} label="Sync with GitHub" pendingLabel="Syncing…" size="sm" /> : null}
            {hasRepository ? <ActionButton action={testAction} label="Test connection" pendingLabel="Testing…" size="sm" /> : null}
          </div>
        }
      />
    </Card>
  );
}

const PATCH_RELEASE_OPTIONS: readonly { value: PatchReleaseCadence; label: string }[] = [
  { value: "every-merge", label: "Every merge" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
];

/** How often patch releases go out; a project saved without a cadence shows "Every merge". */
export function PatchReleasesField({ project, selectClassName }: { project: Pick<Project, "settings">; selectClassName: string }) {
  return (
    <div>
      <label htmlFor="patchReleaseCadence" className="block text-sm font-medium text-foreground">
        Patch releases
      </label>
      <p className="mt-0.5 text-xs text-muted-foreground">How often fixes ship as a patch release.</p>
      <div className="mt-1.5">
        <select id="patchReleaseCadence" name="patchReleaseCadence" defaultValue={patchReleaseCadenceOf(project)} className={selectClassName}>
          {PATCH_RELEASE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** An archived project offers Unarchive here, plainly: it restores, so it takes no danger styling and no confirmation. */
export function ArchivedProjectCard({ unarchiveAction }: { unarchiveAction: ProjectAction }) {
  return (
    <Card>
      <CardHeader
        title="Archived project"
        description="Mission scheduling and agent activity are paused until you unarchive this project."
        action={<ActionButton action={unarchiveAction} label="Unarchive" pendingLabel="Unarchiving…" size="sm" />}
      />
    </Card>
  );
}

/** Archiving (reversible, confirmed) next to permanent deletion (passed in as `deleteControl`). */
export function DangerZone({
  projectName,
  archived,
  archiveAction,
  deleteControl,
}: {
  projectName: string;
  archived: boolean;
  archiveAction: ProjectAction;
  deleteControl: ReactNode;
}) {
  return (
    <Card id="danger-zone" className="border-danger-border">
      <CardHeader title="Danger zone" />
      <div className="divide-y divide-danger-border">
        {archived ? null : (
          <div className="flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-start sm:justify-between">
            <p className="min-w-0 text-xs text-muted-foreground">Pauses mission scheduling and agent activity. Reversible: unarchive the project whenever you want.</p>
            <div className="shrink-0">
              <ArchiveProjectDialog action={archiveAction} projectName={projectName} />
            </div>
          </div>
        )}
        <div className="flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-start sm:justify-between">
          <p className="min-w-0 text-xs text-muted-foreground">
            Permanently deletes this project — its missions, agent activity, pull request and branch links, history, logs, images and attachments. There is no undo.
          </p>
          <div className="shrink-0">{deleteControl}</div>
        </div>
      </div>
    </Card>
  );
}
