import Link from "next/link";
import type { ReactNode } from "react";
import type { ActionState } from "./action-state";
import { ActionButton } from "./forms";
import { ReleaseActionsMenu } from "./release-actions-menu";
import { Card, CardHeader, cx, EmptyState, ExternalLink, NotesText, StatusBadge } from "./ui";
import type { MissionStatus, ReleaseStatus } from "@/lib/control-plane/domain/types";

/**
 * The Releases page's Next Release panel (Mission #280): version, status,
 * summary, the Prepare → Generate Notes → Review → Publish tracker, what is
 * included, the target date, one primary action for the step the release is
 * at, and the other actions in a ⋯ menu.
 */

export type ReleaseStep = "prepare" | "notes" | "review" | "publish";

export const RELEASE_STEPS: ReadonlyArray<{ key: ReleaseStep; label: string }> = [
  { key: "prepare", label: "Prepare" },
  { key: "notes", label: "Generate Notes" },
  { key: "review", label: "Review" },
  { key: "publish", label: "Publish" },
];

/**
 * The step a release is at, from what the backend already records: Prepare
 * until there is something to ship and everything included is merged; Generate
 * Notes while included missions have no notes; Review while the release is
 * still "planned"; Publish once Kairen marked it "ready". A patch of commits
 * alone has no missions to write notes from: it skips that step.
 */
export function releaseStep({ status, canPublish, notesNeeded, hasNotes }: { status: ReleaseStatus; canPublish: boolean; notesNeeded: boolean; hasNotes: boolean }): ReleaseStep {
  if (!canPublish) return "prepare";
  if (notesNeeded && !hasNotes) return "notes";
  return status === "ready" ? "publish" : "review";
}

type StepState = "done" | "current" | "upcoming";

const STEP_STYLE: Record<StepState, string> = {
  done: "bg-success-soft text-success-strong",
  current: "bg-accent-soft text-accent-strong",
  upcoming: "bg-surface-alt text-muted-foreground",
};

const STEP_STATE_LABEL: Record<StepState, string> = { done: "done", current: "current step", upcoming: "upcoming" };

export function ReleaseProgress({ step }: { step: ReleaseStep }) {
  const at = RELEASE_STEPS.findIndex((item) => item.key === step);
  return (
    <ol aria-label="Release progress" className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-0">
      {RELEASE_STEPS.map((item, index) => {
        const state: StepState = index < at ? "done" : index === at ? "current" : "upcoming";
        return (
          <li key={item.key} data-step={item.key} data-state={state} aria-current={state === "current" ? "step" : undefined} className={cx("flex min-w-0 items-center gap-2", index < RELEASE_STEPS.length - 1 && "sm:flex-1")}>
            <span className={cx("inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums", STEP_STYLE[state])} aria-hidden="true">
              {state === "done" ? "✓" : index + 1}
            </span>
            <span className={cx("whitespace-nowrap text-xs", state === "current" ? "font-semibold text-foreground" : "font-medium text-muted-foreground")}>
              {item.label}
              <span className="sr-only"> ({STEP_STATE_LABEL[state]})</span>
            </span>
            {index < RELEASE_STEPS.length - 1 ? <span aria-hidden="true" className="mx-3 hidden min-w-4 flex-1 border-t border-surface-border sm:block" /> : null}
          </li>
        );
      })}
    </ol>
  );
}

type Tone = "accent" | "success" | "warning" | "danger";

const TONE_STYLE: Record<Tone, string> = {
  accent: "bg-accent-soft text-accent-strong",
  success: "bg-success-soft text-success-strong",
  warning: "bg-warning-soft text-warning-strong",
  danger: "bg-danger-soft text-danger-strong",
};

function ReleaseStatusPill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={cx("inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", TONE_STYLE[tone])}>{children}</span>;
}

type Action = () => Promise<ActionState | void>;

interface ReleaseAction {
  action: Action;
  label: string;
  pendingLabel: string;
  disabled?: boolean;
  confirm?: string;
}

export interface NextReleasePanelProps {
  slug: string;
  version: string;
  status: ReleaseStatus;
  /** The Coordinator's plan summary, when there is one. */
  summary?: string;
  /** A line on how this project publishes (the automatic policy), under the tracker. */
  policyNote?: string;
  /** When the next patch goes out (the patch cadence), already formatted. */
  targetDate?: string;
  missions: ReadonlyArray<{ id: string; number: number; title: string; status: MissionStatus; integrated: boolean }>;
  /** Commits on the default branch production lacks: a patch ships them. */
  commits: ReadonlyArray<{ sha: string; message: string; url: string }>;
  branches?: { defaultBranch: string; productionBranch: string };
  /** Why the release cannot be published yet, one line per included mission still in flight. */
  blockers: readonly string[];
  readiness?: { ready: number; total: number };
  notes?: string;
  /** Something to ship and nothing in flight: Publish is allowed. */
  canPublish: boolean;
  publishVersion: string;
  publishConfirm: string;
  majorVersion: string;
  majorConfirm: string;
  majorDisabled: boolean;
  actions: { prepare: Action; generateNotes: Action; publish: Action; publishMajor: Action };
  /** Rendered at the bottom of the panel: missions merged behind a flag, the release plan's details, planning more missions in. */
  children?: ReactNode;
}

export function NextReleasePanel(props: NextReleasePanelProps) {
  const { slug, version, status, summary, policyNote, targetDate, missions, commits, branches, blockers, readiness, notes, canPublish, actions } = props;
  const notesNeeded = missions.length > 0;
  const step = releaseStep({ status, canPublish, notesNeeded, hasNotes: Boolean(notes) });
  const tone: Tone = status === "ready" ? "success" : blockers.length > 0 ? "warning" : "accent";
  const statusLabel = status === "ready" ? "Ready to publish" : blockers.length > 0 ? "Waiting on missions" : "Planned";
  const publishLabel = commits.length > 0 && missions.length === 0 ? `Publish patch v${props.publishVersion}` : "Publish the release";

  const prepare: ReleaseAction = { action: actions.prepare, label: "Prepare release", pendingLabel: "Preparing…" };
  const generate: ReleaseAction = { action: actions.generateNotes, label: notes ? "Regenerate release notes" : "Generate release notes", pendingLabel: "Writing…", disabled: !notesNeeded };
  const publish: ReleaseAction = { action: actions.publish, label: publishLabel, pendingLabel: "Releasing…", disabled: !canPublish, confirm: props.publishConfirm };
  // The step decides the one primary action; it is only shown once the step allows it, so it is never disabled.
  const primary: ReleaseAction =
    step === "prepare" ? prepare : step === "notes" ? { ...generate, label: "Generate Notes", disabled: false } : { ...publish, label: "Publish", disabled: false };
  const secondary = [step === "prepare" ? undefined : prepare, step === "notes" ? undefined : generate, step === "review" || step === "publish" ? undefined : publish].filter((item) => item !== undefined);

  return (
    <Card id="next-release" className="min-w-0">
      <CardHeader title="Next release" action={<ReleaseStatusPill tone={tone}>{statusLabel}</ReleaseStatusPill>} />
      <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="font-mono text-2xl font-semibold tabular-nums text-foreground">v{version}</p>
          {summary ? <p className="mt-1 text-sm text-foreground">{summary}</p> : null}
        </div>
        <div className="flex w-full items-start gap-2 sm:w-auto sm:shrink-0">
          <ActionButton
            action={primary.action}
            label={primary.label}
            pendingLabel={primary.pendingLabel}
            variant="primary"
            confirm={primary.confirm}
            disabled={primary.disabled}
            className="min-w-0 flex-1 sm:flex-none"
            buttonClassName="w-full max-sm:min-h-11 max-sm:py-3 max-sm:text-base sm:w-auto"
          />
          <ReleaseActionsMenu>
            {secondary.map((item) => (
              <ActionButton key={item.label} {...item} variant="ghost" size="sm" role="menuitem" className="w-full" buttonClassName="w-full justify-start text-left pointer-coarse:min-h-11" />
            ))}
            <div role="separator" className="my-1 border-t border-surface-border" />
            <ActionButton
              action={actions.publishMajor}
              label={`Publish major version v${props.majorVersion}`}
              pendingLabel="Releasing…"
              variant="ghost"
              size="sm"
              role="menuitem"
              disabled={props.majorDisabled}
              confirm={props.majorConfirm}
              className="w-full"
              buttonClassName="w-full justify-start text-left pointer-coarse:min-h-11"
            />
          </ReleaseActionsMenu>
        </div>
      </div>

      <div className="border-t border-surface-border px-5 py-3">
        <ReleaseProgress step={step} />
        {policyNote ? <p className="mt-2 text-xs text-muted-foreground">{policyNote}</p> : null}
      </div>

      {targetDate || missions.length > 0 || commits.length > 0 || readiness ? (
        <div className="flex flex-col gap-1 border-t border-surface-border px-5 py-3 text-xs text-muted-foreground sm:flex-row sm:flex-wrap sm:gap-x-6">
          {targetDate ? (
            <p className="flex items-center gap-1.5">
              <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5">
                <rect x="2" y="3" width="12" height="11" rx="2" />
                <path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" />
              </svg>
              Target date <span className="tabular-nums text-foreground">{targetDate}</span>
            </p>
          ) : null}
          {missions.length > 0 || commits.length > 0 ? (
            <p className="tabular-nums">
              Included{" "}
              <span className="text-foreground">
                {[missions.length > 0 ? `${missions.length} mission${missions.length === 1 ? "" : "s"}` : "", commits.length > 0 ? `${commits.length} commit${commits.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")}
              </span>
            </p>
          ) : null}
          {readiness && readiness.total > 0 ? (
            <p className="tabular-nums">
              Readiness{" "}
              <span className="text-foreground">
                {readiness.ready}/{readiness.total} missions ready
              </span>
            </p>
          ) : null}
        </div>
      ) : null}

      {missions.length > 0 ? (
        <ul aria-label="Included missions" className="divide-y divide-surface-border border-t border-surface-border">
          {missions.map((mission) => (
            <li key={mission.id} className="flex min-w-0 items-center gap-2 px-5 py-2 text-sm">
              <span className={cx("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums", mission.integrated ? "bg-success-soft text-success-strong" : "bg-surface-alt text-muted-foreground")}>#{mission.number}</span>
              <Link href={`/projects/${slug}/missions/${mission.number}`} className="min-w-0 flex-1 truncate hover:underline">
                {mission.title}
              </Link>
              <StatusBadge status={mission.status} />
            </li>
          ))}
        </ul>
      ) : null}

      {commits.length > 0 ? (
        <div className="border-t border-surface-border px-5 py-3 text-sm">
          {branches ? (
            <p className="text-xs text-muted-foreground">
              On {branches.defaultBranch}, not yet in production ({branches.productionBranch}):
            </p>
          ) : null}
          <ul aria-label="Included commits" className="mt-1.5 space-y-1">
            {commits.map((commit) => (
              <li key={commit.sha} className="flex min-w-0 items-center gap-2">
                <code className="shrink-0 font-mono text-xs text-muted-foreground">{commit.sha.slice(0, 7)}</code>
                <ExternalLink href={commit.url} className="min-w-0 flex-1 truncate">
                  {commit.message}
                </ExternalLink>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {blockers.length > 0 ? (
        <ul aria-label="What the release waits for" className="space-y-0.5 border-t border-surface-border px-5 py-3 text-xs text-warning-strong">
          {blockers.map((blocker) => (
            <li key={blocker}>{blocker}</li>
          ))}
        </ul>
      ) : null}

      {notes ? (
        <details className="border-t border-surface-border px-5 py-3" open={step === "review" || step === "publish"}>
          <summary className="cursor-pointer text-xs font-medium text-accent-strong">Release notes</summary>
          <div className="mt-2 max-h-80 overflow-auto rounded-lg bg-surface-alt/70 p-3">
            <NotesText text={notes} />
          </div>
        </details>
      ) : null}

      {props.children}
    </Card>
  );
}

/** The panel while the release data loads: the version line, the tracker and the action, shaped like the final ones. */
export function NextReleaseSkeleton() {
  return (
    <Card className="min-w-0">
      <CardHeader title="Next release" />
      <div role="status" aria-busy="true" aria-label="Loading the next release" className="motion-safe:animate-pulse">
        <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-2">
            <div className="h-7 w-28 rounded bg-surface-alt" />
            <div className="h-4 w-64 max-w-full rounded bg-surface-alt" />
          </div>
          <div className="h-11 w-full rounded-lg bg-surface-alt sm:h-9 sm:w-36" />
        </div>
        <div className="flex flex-col gap-2 border-t border-surface-border px-5 py-3 sm:flex-row sm:gap-6">
          {RELEASE_STEPS.map((item) => (
            <div key={item.key} className="flex items-center gap-2 sm:flex-1">
              <div className="h-6 w-6 shrink-0 rounded-full bg-surface-alt" />
              <div className="h-3 w-20 rounded bg-surface-alt" />
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

/** No release in preparation: no tracker and no actions but the one that starts it. */
export function NextReleaseEmpty({ prepare }: { prepare?: Action }) {
  return (
    <Card className="min-w-0">
      <CardHeader title="Next release" />
      <EmptyState title="No upcoming release yet">
        <p>A release opens when a mission merges; you can also prepare one now.</p>
        {prepare ? <ActionButton action={prepare} label="Prepare the next release" pendingLabel="Preparing…" className="mt-2" /> : null}
      </EmptyState>
    </Card>
  );
}

/** The release data did not load: what failed, and nothing else. */
export function NextReleaseError({ message }: { message: string }) {
  return (
    <Card className="min-w-0">
      <CardHeader title="Next release" />
      <div className="px-5 py-4">
        <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-strong">
          Couldn&apos;t load the next release: {message}
        </p>
      </div>
    </Card>
  );
}
