import Link from "next/link";
import type { ReactNode } from "react";
import { ATTENTION_LABEL, type AttentionItem } from "@/lib/control-plane/attention";
import { SELF_HEALING_CAP, type SelfHealingState } from "@/lib/control-plane/autopilot";
import type { Project, TokenUsage } from "@/lib/control-plane/domain/types";
import { type DesignSystemNotice as DesignSystemNoticeModel, type PendingFlagRow, type ProjectChange, type ProjectChangeKind } from "@/lib/control-plane/overview";
import { DESIGN_SYSTEM_CATEGORY, designSystemExplanation, RECOMMENDATION_CATEGORY, recommendationHref, uncoveredRecommendations, type CommandRecommendation, type NextOutcome as NextOutcomeModel, type StatusSegment } from "@/lib/control-plane/command-center";
import type { ProjectHealth } from "@/lib/control-plane/views";
import { DocumentationUpdateDiff } from "./control-center";
import { FilledImage } from "./filled-image";
import { ActionButton } from "./forms";
import type { ActionState } from "./action-state";
import { NeedsYouPill, ProjectTabs } from "./navigation";
import { formatCost } from "./usage";
import { ArchivedBadge, buttonClass, Card, CardHeader, cx, ExternalLink, relativeTime, Stat, StatusToneBadge, WorkingDot, type StatusTone } from "./ui";

/**
 * The top of every project screen (Mission #15): the project's identity, its
 * repository and spend, and the project navigation attached beneath it, all
 * in one card. The Overview below it (Mission #207) is one column: the status
 * line, Needs your attention (only with items), Next outcome, In motion
 * (`in-motion.tsx`, Mission #208), and Since your
 * last visit.
 */

function Icon({ children, className = "h-3.5 w-3.5" }: { children: ReactNode; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={cx("shrink-0", className)} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

const META_ICONS = {
  repo: <path d="M3 13.5V3a1 1 0 0 1 1-1h8.5v9H4a1 1 0 0 0-1 1v.5a1 1 0 0 0 1 1h8.5M6 11v3.5l1-.75 1 .75V11" />,
  branch: (
    <>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="5" r="1.5" />
      <path d="M4.5 5v6M11.5 6.5c0 3-7 2-7 4.5" />
    </>
  ),
  version: (
    <>
      <path d="M2 2.5h5.5l6.5 6.5-5 5-6.5-6.5z" />
      <circle cx="5" cy="5.5" r="1" />
    </>
  ),
  spend: (
    <>
      <ellipse cx="8" cy="4" rx="5" ry="2" />
      <path d="M3 4v4c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8v4c0 1.1 2.2 2 5 2s5-.9 5-2V8" />
    </>
  ),
};

function MetaItem({ icon, children }: { icon: keyof typeof META_ICONS; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <Icon>{META_ICONS[icon]}</Icon>
      {children}
    </span>
  );
}

export interface ProjectHeaderProps {
  project: Project;
  health: ProjectHealth;
  /** What the project spent since it began. */
  usage: TokenUsage;
  github: { connected: boolean; reason?: string };
  /** Counts shown beside the navigation's tabs, by segment. */
  tabCounts: Partial<Record<string, number>>;
}

/** The project's identity and state, with its navigation attached beneath it. */
export function ProjectHeader({ project, health, usage, github, tabCounts }: ProjectHeaderProps) {
  const repository = project.repository;
  return (
    <header className="overflow-hidden rounded-2xl border border-surface-border bg-surface p-5 pb-0 shadow-card">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        {project.logoUrl ? (
          <FilledImage src={project.logoUrl} alt="" className="h-14 w-14 rounded-2xl border border-surface-border shadow-sm" />
        ) : (
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-accent to-accent-emphasis text-2xl font-bold text-white shadow-sm" aria-hidden="true">
            {project.name.trim().charAt(0).toUpperCase() || "?"}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="truncate text-2xl font-bold tracking-tight text-foreground">{project.name}</h1>
            {health === "attention" ? <NeedsYouPill /> : null}
            {project.status === "archived" ? (
              <ArchivedBadge />
            ) : project.status !== "active" ? (
              <span className="rounded-md bg-warning-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase text-warning-strong">{project.status}</span>
            ) : null}
          </div>
          {project.description ? <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{project.description}</p> : null}
          <p className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
            <MetaItem icon="repo">
              {repository ? (
                <ExternalLink href={`https://github.com/${repository.owner}/${repository.name}`}>
                  {repository.owner}/{repository.name}
                </ExternalLink>
              ) : (
                "No repository"
              )}
            </MetaItem>
            {repository ? <MetaItem icon="branch">{repository.defaultBranch}</MetaItem> : null}
            <MetaItem icon="version">v{project.currentVersion}</MetaItem>
            <MetaItem icon="spend">
              <span className="tabular-nums" title={`${usage.calls} model call${usage.calls === 1 ? "" : "s"}, estimated from list prices`}>
                Spent <span className="font-semibold text-foreground">{usage.calls === 0 ? "$0" : formatCost(usage)}</span>
              </span>
            </MetaItem>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span className={cx("h-2 w-2 rounded-full", project.environments.production ? "bg-success" : "bg-muted/60")} aria-hidden="true" />
              {project.environments.production ? <ExternalLink href={project.environments.production}>Production</ExternalLink> : <span>No production URL</span>}
            </span>
            {project.settings.productionBranch ? (
              // Behind a production branch, QA is an environment of its own, shown like production.
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span className={cx("h-2 w-2 rounded-full", project.environments.preview ? "bg-accent" : "bg-muted/60")} aria-hidden="true" />
                {project.environments.preview ? <ExternalLink href={project.environments.preview}>QA</ExternalLink> : <span>No QA URL</span>}
              </span>
            ) : project.environments.preview ? (
              <ExternalLink href={project.environments.preview}>Preview</ExternalLink>
            ) : null}
            {!github.connected ? <span className="text-warning-strong">{github.reason}</span> : null}
          </p>
        </div>
        <div className="flex shrink-0 gap-2 sm:ml-auto">
          <Link href={`/projects/${project.slug}/missions#new-mission`} className={buttonClass("primary", "sm")}>
            + New mission
          </Link>
          <Link href={`/projects/${project.slug}/explore`} className={buttonClass("secondary", "sm")}>
            Exploration
          </Link>
        </div>
      </div>
      <div className="mt-4">
        <ProjectTabs slug={project.slug} counts={tabCounts} />
      </div>
    </header>
  );
}

// ----- Status line, Needs your attention, Next outcome (Mission #207) ------------------------------

const SECTION_ICONS = {
  visit: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.5V8l2.25 1.5" />
    </>
  ),
  outcome: <path d="M3.5 14V2.5M3.5 3h8l-1.75 2.75L11.5 8.5h-8" />,
};

const STATUS_TONE: Record<StatusSegment["tone"], string> = {
  warning: "font-semibold text-warning-strong",
  success: "font-semibold text-success-strong",
  working: "text-foreground",
  default: "text-foreground",
  muted: "text-muted-foreground",
};

/** The one line under the header: what needs you, the release's progress, the agents working and the week's spend. */
export function OverviewStatusLine({ segments }: { segments: StatusSegment[] }) {
  return (
    <p data-testid="overview-status-line" className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-1 text-sm">
      {segments.map((segment, index) => (
        <span key={segment.key} data-segment={segment.key} className="inline-flex items-center gap-2.5">
          {index > 0 ? (
            <span className="text-surface-border-strong" aria-hidden="true">
              ·
            </span>
          ) : null}
          <span className={cx("inline-flex items-center gap-2", STATUS_TONE[segment.tone])}>
            {segment.tone === "working" ? <WorkingDot /> : null}
            {segment.text}
          </span>
        </span>
      ))}
    </p>
  );
}

export interface AttentionStripProps {
  /** attentionItems()'s output, rendered one row per item in its order, unchanged. */
  items: AttentionItem[];
  /** The Product Owner recommendations, added under the items; those about a mission an item already covers are left out. */
  recommendations?: CommandRecommendation[];
  /** The stale design-system notice, when there is one. */
  designSystem?: DesignSystemNoticeModel;
  slug: string;
  now: number;
  /** The buttons that answer an attention item (server actions), passed in so this strip stays a plain render. */
  attentionActions?: (item: AttentionItem) => ReactNode;
  /** Creates the design-system update mission. */
  designSystemAction?: () => Promise<ActionState | void>;
}

function OpenLink({ href }: { href: string }) {
  return (
    <Link href={href} className={buttonClass("secondary", "sm")}>
      Open <span aria-hidden="true">›</span>
    </Link>
  );
}

function StripRow({ rowKey, source, category, meta, title, href, explanation, actions, children }: { rowKey: string; source: string; category: string; meta?: string; title: string; href: string; explanation: string; actions: ReactNode; children?: ReactNode }) {
  return (
    <li data-attention={rowKey} data-source={source} className="rounded-xl border border-surface-border bg-surface px-3.5 py-3">
      {/* The title column keeps 14rem: an `auto` actions column would otherwise grow to its buttons' full width and squeeze the title under them; the buttons wrap instead. */}
      <div className="grid grid-cols-1 items-center gap-x-4 gap-y-2 md:grid-cols-[9.5rem_minmax(14rem,1fr)_auto]">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-warning-strong">{category}</p>
          {meta ? <p className="mt-0.5 text-[11px] text-muted-foreground">{meta}</p> : null}
        </div>
        <div className="min-w-0">
          <Link href={href} className="block text-sm font-semibold text-foreground hover:underline">
            {title}
          </Link>
          <p className="mt-0.5 truncate text-[13px] text-muted-foreground" title={explanation}>
            {explanation}
          </p>
        </div>
        <div className="min-w-0 [&_form]:mt-0">{actions}</div>
      </div>
      {children}
    </li>
  );
}

/**
 * What self-healing does about a suspension of automatic merges: the repair
 * mission, the revert PR, or "Waiting for you", with the per-incident counts
 * and why Kairen holds back when it does (cost limit, a commit it did not merge).
 */
export function SelfHealingStatus({ state, slug }: { state: SelfHealingState; slug: string }) {
  return (
    <div data-testid="self-healing" data-state={state.state} className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-surface-border pt-2 text-[13px] text-muted-foreground">
      {state.state === "revert" ? (
        <StatusToneBadge tone="in_progress">
          Revert{" "}
          {state.revertUrl ? <ExternalLink href={state.revertUrl}>PR #{state.revertPrNumber}</ExternalLink> : <>PR #{state.revertPrNumber}</>}
        </StatusToneBadge>
      ) : state.state === "repair" ? (
        <StatusToneBadge tone="in_progress">
          Repair{" "}
          <Link href={`/projects/${slug}/missions/${state.repairMissionNumber}`} className="font-medium text-accent-strong hover:underline">
            Mission #{state.repairMissionNumber}
          </Link>
        </StatusToneBadge>
      ) : (
        <StatusToneBadge tone="warning">Waiting for you</StatusToneBadge>
      )}
      <span className="tabular-nums">
        Repair missions {state.repairMissionCount}/{SELF_HEALING_CAP} · Revert PRs {state.revertPrCount}/{SELF_HEALING_CAP}
      </span>
      {state.stopped ? <span>Self-healing holds back: {state.stopped}.</span> : null}
    </div>
  );
}

/**
 * The attention items, rendered only when attentionItems() returned some:
 * each one straight from it, in its order, with its AttentionActions, and the
 * count is theirs. The "Kairen recommends" rows no item already covers and the
 * design-system notice are added under them; they never hide, reorder or
 * replace an item, and they never make the strip appear on their own.
 */
export function AttentionStrip({ items, recommendations = [], designSystem, slug, now, attentionActions, designSystemAction }: AttentionStripProps) {
  if (items.length === 0) return null;
  const recommended = uncoveredRecommendations(items, recommendations);
  return (
    <section id="attention" aria-labelledby="attention-title" className="rounded-2xl border border-warning/40 bg-warning-soft px-5 py-4">
      <h2 id="attention-title" className="flex flex-wrap items-center gap-2.5 text-base font-semibold text-foreground">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning text-sm font-bold text-navy" aria-hidden="true">
          !
        </span>
        Needs your attention
        <span className="rounded-full bg-danger-soft px-2 py-px text-xs font-semibold tabular-nums text-danger-strong">{items.length}</span>
      </h2>
      <ul className="mt-3 space-y-2">
          {items.map((item) => (
            <StripRow
              key={item.key}
              rowKey={item.key}
              source="attention"
              category={ATTENTION_LABEL[item.category]}
              meta={[item.mission ? `Mission #${item.mission.number}` : undefined, relativeTime(item.at, now)].filter(Boolean).join(" · ")}
              title={item.title}
              href={item.href}
              explanation={item.explanation}
              actions={attentionActions ? attentionActions(item) : <OpenLink href={item.href} />}
            >
              {item.documentationUpdate ? <DocumentationUpdateDiff update={item.documentationUpdate} /> : null}
              {item.selfHealing ? <SelfHealingStatus state={item.selfHealing} slug={slug} /> : null}
            </StripRow>
          ))}
      </ul>
      {recommended.length ? (
        <div aria-labelledby="attention-recommends-title" role="group" className="mt-3">
          <h3 id="attention-recommends-title" className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {RECOMMENDATION_CATEGORY}
          </h3>
          <ul className="mt-2 space-y-2">
            {recommended.map((recommendation) => (
              <StripRow
                key={recommendation.key}
                rowKey={`recommendation:${recommendation.key}`}
                source="recommendation"
                category={RECOMMENDATION_CATEGORY}
                meta={recommendation.mission ? `Mission #${recommendation.mission.number}` : undefined}
                title={recommendation.title}
                href={recommendationHref(slug, recommendation)}
                explanation={recommendation.reason}
                actions={<OpenLink href={recommendationHref(slug, recommendation)} />}
              />
            ))}
          </ul>
        </div>
      ) : null}
      {designSystem ? (
        <ul className="mt-2 space-y-2">
          <StripRow
            rowKey="design-system"
            source="design_system"
            category={DESIGN_SYSTEM_CATEGORY}
            title={designSystem.title}
            href={`/projects/${slug}/releases`}
            explanation={designSystemExplanation(designSystem)}
            actions={designSystemAction ? <ActionButton action={designSystemAction} label="Create update mission" pendingLabel="Creating…" variant="primary" size="sm" /> : <OpenLink href={`/projects/${slug}/releases`} />}
          />
        </ul>
      ) : null}
    </section>
  );
}

const OUTCOME_TONE: Record<NextOutcomeModel["status"], StatusTone> = {
  on_track: "success",
  done: "success",
  needs_you: "warning",
  empty: "pending",
};

/** The status pill while `modern-light-tech` is off. */
const LEGACY_OUTCOME_PILL: Record<NextOutcomeModel["status"], string> = {
  on_track: "bg-success-soft text-success-strong",
  done: "bg-success-soft text-success-strong",
  needs_you: "bg-warning-soft text-warning-strong",
  empty: "bg-surface-alt text-muted-foreground",
};

const OUTCOME_MARKER: Record<NextOutcomeModel["steps"][number]["state"], string> = {
  active: "border-accent bg-accent-soft text-accent-strong",
  not_started: "border-surface-border-strong bg-surface text-muted-foreground",
  blocked: "border-danger bg-danger-soft text-danger-strong",
};

function MajorReleaseLines({ flags, version }: { flags: PendingFlagRow[]; version?: string }) {
  if (flags.length === 0) return null;
  return (
    <ul data-testid="major-release" className="mt-3 space-y-1.5">
      {flags.map((flag) => (
        <li key={flag.flagName} data-flag={flag.flagName} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-warning/40 bg-warning-soft px-3 py-2 text-xs text-foreground">
          <span className="font-semibold text-warning-strong">{version ? `${version} ships as a major release` : "The next release ships as a major version"}</span>
          <span>: it activates</span>
          <code className="rounded bg-surface-alt px-1.5 py-px font-mono font-semibold text-foreground">{flag.flagName}</code>
          <Link href={flag.href} className="font-medium text-accent-strong hover:underline">
            Mission #{flag.missionNumber}
          </Link>
          <span className="text-muted-foreground">
            Override: <code className="rounded bg-surface-alt px-1.5 py-px font-mono text-foreground">{flag.override}</code>
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The release being built: version, counts, a segmented bar, the status with
 * its reason, the breaking flags and what remains. `modern` (the
 * `modern-light-tech` flag) shows the KPI-card look; off, the look it replaced.
 */
export function NextOutcome({ outcome, flags = [], slug, modern = true }: { outcome?: NextOutcomeModel; flags?: PendingFlagRow[]; slug: string; modern?: boolean }) {
  const releases = `/projects/${slug}/releases`;
  if (!outcome) {
    return (
      <Frame modern={modern} labelledBy="outcome-title" className="px-5 py-4">
        <p id="outcome-title" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">Next outcome</span>
          <span aria-hidden="true">·</span>
          No release is being prepared.
          <Link href={releases} className="font-medium text-accent-strong hover:underline">
            Plan one <span aria-hidden="true">→</span>
          </Link>
        </p>
        <MajorReleaseLines flags={flags} />
      </Frame>
    );
  }
  const segments = [
    { key: "merged", count: outcome.merged, label: "merged", className: "bg-success" },
    { key: "active", count: outcome.active, label: "active", className: "bg-accent" },
    { key: "not-started", count: outcome.notStarted, label: "not started", className: "bg-accent/50" },
    { key: "blocked", count: outcome.blocked, label: "blocked", className: "bg-danger" },
  ].filter((segment) => segment.count > 0);
  const viewReleases = (
    <Link href={releases} className="whitespace-nowrap text-sm font-medium text-accent-strong hover:underline">
      View releases <span aria-hidden="true">→</span>
    </Link>
  );
  return (
    <Frame modern={modern} labelledBy="outcome-title">
      {modern ? <CardHeader id="outcome-title" icon={<Icon className="h-4.5 w-4.5">{SECTION_ICONS.outcome}</Icon>} title="Next outcome" action={viewReleases} /> : null}
      <div className="grid grid-cols-1 gap-6 p-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0">
          {modern ? (
            <div data-testid="outcome-kpis" className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <Stat label="Release" value={outcome.version} hint={`${outcome.done} of ${outcome.total} mission${outcome.total === 1 ? "" : "s"} done · ${outcome.remaining} remaining`} />
              <Stat label="Progress" value={`${outcome.percent}%`} tone="accent" hint={`${outcome.active} active · ${outcome.notStarted} not started`} />
              <Stat label="Blocked" value={outcome.blocked} tone={outcome.blocked > 0 ? "attention" : "default"} hint={outcome.blocked > 0 ? `mission${outcome.blocked === 1 ? "" : "s"} to unblock` : "Nothing blocked"} />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionTitle id="outcome-title" icon="outcome">
                  Next outcome
                </SectionTitle>
                {viewReleases}
              </div>
              <p className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-3xl font-semibold tracking-tight text-foreground">{outcome.version}</span>
                <span className="text-sm tabular-nums text-muted-foreground">
                  {outcome.done} of {outcome.total} mission{outcome.total === 1 ? "" : "s"} done · {outcome.remaining} remaining
                </span>
              </p>
            </>
          )}
          <div className={cx(modern ? "mt-4" : "mt-3", "flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-surface-alt")} role="img" aria-label={segments.length ? segments.map((segment) => `${segment.count} ${segment.label}`).join(", ") : "No mission planned"}>
            {segments.map((segment) => (
              <span key={segment.key} data-segment={segment.key} className={cx("block h-full", segment.className)} style={{ flexGrow: segment.count }} />
            ))}
          </div>
          <p className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
            {modern ? (
              <StatusToneBadge data-testid="outcome-status" tone={OUTCOME_TONE[outcome.status]}>
                {outcome.statusLabel}
              </StatusToneBadge>
            ) : (
              <span data-testid="outcome-status" className={cx("inline-flex shrink-0 items-center rounded-full px-2 py-px text-[11px] font-semibold", LEGACY_OUTCOME_PILL[outcome.status])}>
                {outcome.statusLabel}
              </span>
            )}
            <span>{outcome.reason}</span>
          </p>
          <MajorReleaseLines flags={flags} version={outcome.version} />
        </div>
        <div className="min-w-0 border-t border-surface-border pt-4 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Remaining</h3>
          {outcome.steps.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">Nothing remains.</p>
          ) : (
            <ol className="mt-3 space-y-3">
              {outcome.steps.map((step) => (
                <li key={step.mission.id} data-state={step.state} className="flex items-start gap-2.5">
                  <span className={cx("mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border-2 text-[8px]", OUTCOME_MARKER[step.state])} aria-hidden="true">
                    {step.state === "not_started" ? "" : "●"}
                  </span>
                  <div className="min-w-0">
                    <Link href={`/projects/${slug}/missions/${step.mission.number}`} className="block truncate text-sm font-medium text-foreground hover:underline">
                      #{step.mission.number} {step.mission.title}
                    </Link>
                    <p className="text-xs text-muted-foreground">
                      {step.stage} · {step.role}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </Frame>
  );
}

/**
 * An Overview section's frame: the shared Card while `modern-light-tech` is
 * on (Mission #354), else the flat bordered section it replaced.
 */
function Frame({ modern, labelledBy, className, children }: { modern: boolean; labelledBy: string; className?: string; children: ReactNode }) {
  if (modern) {
    return (
      <Card labelledBy={labelledBy} className={className}>
        {children}
      </Card>
    );
  }
  return (
    <section aria-labelledby={labelledBy} className={cx("rounded-2xl border border-surface-border bg-surface", className)}>
      {children}
    </section>
  );
}

function SectionTitle({ id, icon, tone = "bg-accent-soft text-accent-strong", children }: { id: string; icon: keyof typeof SECTION_ICONS; tone?: string; children: ReactNode }) {
  return (
    <h2 id={id} className="flex flex-wrap items-center gap-2.5 text-base font-semibold text-foreground">
      <span className={cx("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", tone)} aria-hidden="true">
        <Icon className="h-4.5 w-4.5">{SECTION_ICONS[icon]}</Icon>
      </span>
      {children}
    </h2>
  );
}

/** Since your last visit stays compact: the newest few changes, the rest in Activity. */
export const CHANGES_SHOWN = 5;

/** The tint of each kind of change's marker. */
const CHANGE_ICON: Record<ProjectChangeKind, string> = {
  mission_merged: "bg-success-soft text-success-strong",
  mission_released: "bg-success-soft text-success-strong",
  qa_passed: "bg-success-soft text-success-strong",
  qa_failed: "bg-danger-soft text-danger-strong",
  pr_ready: "bg-accent-soft text-accent-strong",
  exploration_drafted: "bg-info-soft text-info-strong",
  exploration_kept: "bg-info-soft text-info-strong",
  urgent_decision: "bg-warning-soft text-warning-strong",
  release_progress: "bg-accent-soft text-accent-strong",
  usage_change: "bg-surface-alt text-muted-foreground",
};

/** The marker glyph of each kind of change: a check, a cross, an arrow or a bang. */
const CHANGE_MARK: Record<ProjectChangeKind, string> = {
  mission_merged: "✓",
  mission_released: "↑",
  qa_passed: "✓",
  qa_failed: "×",
  pr_ready: "→",
  exploration_drafted: "◎",
  exploration_kept: "◎",
  urgent_decision: "!",
  release_progress: "→",
  usage_change: "~",
};

/** What changed since the owner's last visit, newest first and compact, with the way into the full Activity. */
export function SinceLastVisit({ changes, now, modern = true }: { changes: ProjectChange[]; now: number; modern?: boolean }) {
  return (
    <Frame modern={modern} labelledBy="since-visit-title" className="flex flex-col px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle id="since-visit-title" icon="visit" tone="bg-info-soft text-info-strong">
          Since your last visit
          {changes.length ? <span className="rounded-full bg-accent-soft px-2 py-px text-xs font-semibold tabular-nums text-accent-strong">{changes.length} change{changes.length === 1 ? "" : "s"}</span> : null}
        </SectionTitle>
        <Link href="/activity" className="whitespace-nowrap text-sm font-medium text-accent-strong hover:underline">
          View all activity <span aria-hidden="true">→</span>
        </Link>
      </div>
      {changes.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">Nothing has changed since your last visit.</p>
      ) : (
        <ul className="mt-3">
          {changes.slice(0, CHANGES_SHOWN).map((change, index) => (
            <li key={`${change.kind}-${change.at}-${index}`} data-kind={change.kind} className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-2.5 py-1.5">
              <span className={cx("flex h-5.5 w-5.5 items-center justify-center rounded-full text-[11px] font-bold", CHANGE_ICON[change.kind])} aria-hidden="true">
                {CHANGE_MARK[change.kind]}
              </span>
              <Link href={change.href} className="truncate text-[13px] font-medium text-foreground hover:underline">
                {change.label}
              </Link>
              <time dateTime={change.at} className="whitespace-nowrap text-xs text-muted-foreground">
                {relativeTime(change.at, now)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </Frame>
  );
}
