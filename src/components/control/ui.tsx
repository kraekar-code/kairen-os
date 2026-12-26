import Link from "next/link";
import { cx } from "@/lib/cx";
import type { HTMLAttributes, ReactNode } from "react";
import { STATUS_LABELS, type TimelineStepState } from "@/lib/control-plane/domain/mission-machine";
import { ROLE_INFO } from "@/lib/control-plane/agents/catalog";
import type { ActivityActor, AgentRole, ActivityTone, MissionPriority, MissionStatus, MissionType } from "@/lib/control-plane/domain/types";
import type { ProjectHealth } from "@/lib/control-plane/views";

/**
 * The control center's visual vocabulary: one status palette used on every
 * screen (STATUS_TONES below) and a handful of layout primitives.
 */

export { cx };

/** The seven semantic states every status on screen falls into. */
export type StatusTone = "in_progress" | "success" | "failed" | "warning" | "exploration" | "ready_to_merge" | "pending";

export interface StatusToneStyle {
  /** The default label of the bucket, for a badge that has no label of its own. */
  label: string;
  /** A tinted pill: border, -soft background and its contrasting -strong text. */
  badge: string;
  /** The solid indicator beside the label (a dot), never the only signal. */
  dot: string;
  /** A ProgressBar fill in the same hue. */
  fill: string;
}

/**
 * The one status-to-color mapping: theme tokens only, so every theme and the
 * ink regions repaint it. In progress is the blue accent, Exploration/Analysis
 * the violet info tint; Ready to merge reuses the success hue as an outline on
 * the plain surface, set apart from the filled Completed tint.
 */
export const STATUS_TONES: Record<StatusTone, StatusToneStyle> = {
  in_progress: { label: "In progress", badge: "border-accent-soft bg-accent-soft text-accent-strong", dot: "bg-accent", fill: "bg-accent" },
  success: { label: "Completed", badge: "border-success-soft bg-success-soft text-success-strong", dot: "bg-success", fill: "bg-success" },
  failed: { label: "Blocked", badge: "border-danger-border/50 bg-danger-soft text-danger-strong", dot: "bg-danger", fill: "bg-danger" },
  warning: { label: "Review", badge: "border-warning-soft bg-warning-soft text-warning-strong", dot: "bg-warning", fill: "bg-warning" },
  exploration: { label: "Exploration", badge: "border-info-soft bg-info-soft text-info-strong", dot: "bg-info", fill: "bg-info" },
  ready_to_merge: { label: "Ready to merge", badge: "border-success bg-surface text-success-strong", dot: "bg-success", fill: "bg-success-emphasis" },
  pending: { label: "Not started", badge: "border-surface-border bg-surface-alt text-muted-foreground", dot: "bg-muted", fill: "bg-muted" },
};

/** Each mission state's bucket: a rendering lookup only, the states themselves are unchanged. */
export const MISSION_STATUS_TONE: Record<MissionStatus, StatusTone> = {
  inbox: "pending",
  refining: "exploration",
  ready: "pending",
  in_progress: "in_progress",
  testing: "in_progress",
  review: "warning",
  ready_to_merge: "ready_to_merge",
  merged: "success",
  ready_for_release: "success",
  released: "success",
  blocked: "failed",
  cancelled: "pending",
};

const BADGE = "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-px text-[11px] font-semibold";

/** A status pill in one of the seven tones: the dot and tint, always with its text label. Other attributes (`data-testid`, `title`) go on the pill. */
export function StatusToneBadge({ tone, children, className, ...rest }: { tone: StatusTone; children?: ReactNode; className?: string } & Omit<HTMLAttributes<HTMLSpanElement>, "className" | "children">) {
  const style = STATUS_TONES[tone];
  return (
    <span {...rest} data-tone={tone} className={cx(BADGE, style.badge, className)}>
      <span className={cx("h-1.5 w-1.5 shrink-0 rounded-full", style.dot)} aria-hidden="true" />
      {children ?? style.label}
    </span>
  );
}

export function StatusBadge({ status, className }: { status: MissionStatus; className?: string }) {
  return (
    <StatusToneBadge tone={MISSION_STATUS_TONE[status]} className={className}>
      {STATUS_LABELS[status]}
    </StatusToneBadge>
  );
}

/** A timeline step's state, as the ring around its role's portrait: the status palette above, one color per state. */
export const STEP_RING: Record<TimelineStepState, string> = {
  done: "ring-success",
  current: "ring-accent",
  blocked: "ring-danger",
  pending: "ring-surface-border-strong",
  skipped: "ring-surface-border",
};

const TYPE_LABEL:Record<MissionType, string> = { feature: "Feature", bug: "Bug", improvement: "Improvement", design: "Design", chore: "Chore" };

export function TypeTag({ type }: { type: MissionType }) {
  return <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{TYPE_LABEL[type]}</span>;
}

const PRIORITY_STYLE: Record<MissionPriority, string> = {
  urgent: "bg-danger-soft text-danger-strong border-danger-border/50",
  high: "bg-warning-soft text-warning-strong border-warning/20",
  normal: "bg-surface-alt text-muted-foreground border-surface-border",
  low: "bg-surface-alt text-muted border-surface-border",
};

export function PriorityTag({ priority, hideNormal = true }: { priority: MissionPriority; hideNormal?: boolean }) {
  if (hideNormal && priority === "normal") return null;
  return <span className={cx("rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide", PRIORITY_STYLE[priority])}>{priority}</span>;
}

const HEALTH: Record<ProjectHealth, { dot: string; label: string }> = {
  attention: { dot: "bg-warning", label: "Needs you" },
  blocked: { dot: "bg-danger", label: "Blocked work" },
  working: { dot: "bg-accent", label: "In progress" },
  idle: { dot: "bg-muted/60", label: "Idle" },
};

export function HealthDot({ health, withLabel = false }: { health: ProjectHealth; withLabel?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cx("h-2 w-2 shrink-0 rounded-full", HEALTH[health].dot)} aria-hidden="true" />
      {withLabel ? <span className="whitespace-nowrap text-xs text-muted-foreground">{HEALTH[health].label}</span> : <span className="sr-only">{HEALTH[health].label}</span>}
    </span>
  );
}

/** The one animation in the product: an agent is working right now. */
export function WorkingDot({ className }: { className?: string }) {
  return (
    <span className={cx("relative inline-flex h-2 w-2 shrink-0", className)} aria-hidden="true">
      <span className="animate-pulse-dot absolute inline-flex h-full w-full rounded-full bg-accent/60" />
      <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
    </span>
  );
}

/**
 * An avatar with badges pinned to its corners: `status` at the bottom right
 * (a `WorkingDot`, say), `tag` at the top right (a short count or label).
 */
export function BadgedAvatar({ avatar, status, tag, className }: { avatar: ReactNode; status?: ReactNode; tag?: ReactNode; className?: string }) {
  return (
    <span className={cx("relative inline-flex shrink-0", className)}>
      {avatar}
      {status ? (
        <span data-badge="status" className="absolute -bottom-0.5 -right-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-surface ring-2 ring-surface">
          {status}
        </span>
      ) : null}
      {tag ? (
        <span data-badge="tag" className="absolute -right-2 -top-1.5 inline-flex items-center whitespace-nowrap rounded-full bg-warning-soft px-1.5 py-px text-[10px] font-semibold text-warning-strong ring-2 ring-surface">
          {tag}
        </span>
      ) : null}
    </span>
  );
}

/** Who an activity line is from: an agent by its first name ("Marcus"), else Kairen, you or GitHub. */
export const ACTOR_LABEL: Record<ActivityActor, string> = {
  ...(Object.fromEntries(Object.entries(ROLE_INFO).map(([role, info]) => [role, info.firstName])) as Record<AgentRole, string>),
  kairen: "Kairen",
  human: "You",
  github: "GitHub",
};

const TONE_DOT: Record<ActivityTone, string> = {
  info: "bg-muted/60",
  progress: "bg-accent",
  success: "bg-success",
  warning: "bg-warning",
  attention: "bg-danger",
};

export function ToneDot({ tone }: { tone: ActivityTone }) {
  return <span className={cx("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[tone])} aria-hidden="true" />;
}

/** Marks a feature in beta (`isFeatureBeta`), beside its name; nothing unless `show` is true. */
export function BetaBadge({ show, className }: { show: boolean | undefined; className?: string }) {
  if (!show) return null;
  return <span className={cx("inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-info-soft px-2 py-0.5 align-middle text-[10px] font-semibold uppercase tracking-wide text-info-strong", className)}>Beta</span>;
}

/** Marks an archived project everywhere it appears: text, not color alone, so it reads without relying on the muted styling around it. */
export function ArchivedBadge({ className }: { className?: string }) {
  return (
    <span className={cx("inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-surface-border bg-surface-alt px-2 py-0.5 text-[11px] font-semibold text-muted-foreground", className)}>
      Archived
    </span>
  );
}

/** `labelledBy` names the section by its CardHeader's `id`. */
export function Card({ children, className, id, labelledBy }: { children: ReactNode; className?: string; id?: string; labelledBy?: string }) {
  return (
    <section id={id} aria-labelledby={labelledBy} className={cx("card-premium rounded-2xl border border-surface-border bg-surface shadow-card", className)}>
      {children}
    </section>
  );
}

/**
 * A card's title row: `id` lets the Card name itself after it, `icon` adds a
 * tinted `h-8 w-8 rounded-lg` tile before the title (`iconTone`, accent by
 * default). The action wraps under the title when the row runs out of room.
 */
export function CardHeader({ title, description, action, count, beta = false, id, icon, iconTone = "bg-accent-soft text-accent-strong" }: { title: string; description?: ReactNode; action?: ReactNode; count?: number; beta?: boolean; id?: string; icon?: ReactNode; iconTone?: string }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-surface-border px-5 py-3.5">
      <div className="min-w-0">
        <h2 id={id} className={cx("flex items-center gap-2 font-semibold text-foreground", icon ? "text-base" : "text-sm")}>
          {icon ? (
            <span className={cx("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", iconTone)} aria-hidden="true">
              {icon}
            </span>
          ) : null}
          {title}
          {count !== undefined ? <span className="rounded-full bg-surface-alt px-1.5 py-px text-[11px] font-semibold text-muted-foreground">{count}</span> : null}
          <BetaBadge show={beta} />
        </h2>
        {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div className="max-w-full shrink-0">{action}</div> : null}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-5 py-8 text-center">
      <p className="text-sm font-medium text-foreground">{title}</p>
      {children ? <div className="mx-auto mt-1 max-w-md text-xs leading-5 text-muted-foreground">{children}</div> : null}
    </div>
  );
}

export function PageHeader({ eyebrow, title, beta = false, description, actions }: { eyebrow?: string; title: ReactNode; beta?: boolean; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow ? <p className="text-[11px] font-semibold uppercase tracking-[0.3em] text-muted-foreground">{eyebrow}</p> : null}
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
          {title}
          <BetaBadge show={beta} className="ml-2" />
        </h1>
        {description ? <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

const BUTTON = {
  primary: "btn-primary bg-accent text-white hover:bg-accent-emphasis disabled:bg-disabled-fill",
  secondary: "border border-surface-border-strong bg-surface text-foreground hover:bg-surface-alt disabled:text-muted",
  ghost: "text-muted-foreground hover:bg-surface-alt hover:text-foreground",
  danger: "border border-danger-border bg-surface text-danger-strong hover:bg-danger-soft",
  success: "bg-success-emphasis text-white hover:opacity-90 disabled:bg-disabled-fill",
};

/** `lg`: a thumb-sized target for the mobile shell, at least 44 px high (`min-h-11`). */
export function buttonClass(variant: keyof typeof BUTTON = "secondary", size: "sm" | "md" | "lg" = "md"): string {
  return cx(
    "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors disabled:cursor-not-allowed",
    FOCUS_RING,
    size === "sm" ? "px-2.5 py-1.5 text-xs" : size === "lg" ? "min-h-11 w-full px-4 py-3 text-base" : "px-3.5 py-2 text-sm",
    BUTTON[variant],
  );
}

export function ButtonLink({ href, children, variant = "secondary", size = "md" }: { href: string; children: ReactNode; variant?: keyof typeof BUTTON; size?: "sm" | "md" }) {
  return (
    <Link href={href} className={buttonClass(variant, size)}>
      {children}
    </Link>
  );
}

/** A tab's classes: the selected one in the accent tint, the others muted until hovered. */
export function tabClass(selected: boolean): string {
  return cx(
    "inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-colors pointer-coarse:min-h-11",
    FOCUS_RING,
    selected ? "bg-accent-soft text-accent-strong" : "text-muted-foreground hover:bg-surface-alt hover:text-foreground",
  );
}

export interface TabItem {
  id: string;
  label: ReactNode;
  /** A link tab; without it the tab is a button calling `onSelect`. */
  href?: string;
  count?: number;
}

/** A row of tabs (`role="tablist"`), each `role="tab"` with `aria-selected` on the current one. */
export function Tabs({ label, items, selected, onSelect, className }: { label: string; items: TabItem[]; selected: string; onSelect?: (id: string) => void; className?: string }) {
  return (
    <div role="tablist" aria-label={label} className={cx("flex flex-wrap items-center gap-1", className)}>
      {items.map((item) => {
        const isSelected = item.id === selected;
        const content = (
          <>
            {item.label}
            {item.count !== undefined ? <span className={cx("rounded-full px-1.5 py-px text-[11px] font-semibold", isSelected ? "bg-surface text-accent-strong" : "bg-surface-alt text-muted-foreground")}>{item.count}</span> : null}
          </>
        );
        return item.href ? (
          <Link key={item.id} href={item.href} role="tab" aria-selected={isSelected} className={tabClass(isSelected)}>
            {content}
          </Link>
        ) : (
          <button key={item.id} type="button" role="tab" aria-selected={isSelected} onClick={() => onSelect?.(item.id)} className={tabClass(isSelected)}>
            {content}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A data table in a horizontal scroller: muted header, rows divided by the
 * surface border and highlighted on hover, all from theme tokens. `scroll:
 * false` drops the scroller for a table that fits its width by hiding columns
 * instead (In motion); `label` is the table's `aria-label`.
 */
export function Table({ children, className, label, scroll = true }: { children: ReactNode; className?: string; label?: string; scroll?: boolean }) {
  const table = (
    <table
      aria-label={label}
      className={cx(
        "w-full border-collapse text-left text-sm text-foreground",
        "[&_th]:border-b [&_th]:border-surface-border [&_th]:px-3 [&_th]:py-2 [&_th]:text-[11px] [&_th]:font-semibold [&_th]:uppercase [&_th]:tracking-wide [&_th]:text-muted-foreground",
        "[&_td]:border-b [&_td]:border-surface-border [&_td]:px-3 [&_td]:py-2.5 [&_tbody_tr:last-child_td]:border-b-0 [&_tbody_tr]:transition-colors [&_tbody_tr:hover]:bg-surface-alt",
        className,
      )}
    >
      {children}
    </table>
  );
  return scroll ? <div className="max-w-full overflow-x-auto">{table}</div> : table;
}

/** A progress bar: the accent fill by default, or a status tone's fill from STATUS_TONES. */
export function ProgressBar({ value, max = 100, tone, label, className }: { value: number; max?: number; tone?: StatusTone; label: string; className?: string }) {
  const percent = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className={cx("h-1.5 w-full overflow-hidden rounded-full bg-surface-alt", className)}>
      <div className={cx("h-full rounded-full transition-[width]", tone ? STATUS_TONES[tone].fill : "bg-accent")} style={{ width: `${percent}%` }} />
    </div>
  );
}

export function Stat({ label, value, hint, tone = "default" }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "default" | "attention" | "success" | "accent" }) {
  const color = tone === "attention" ? "text-warning-strong" : tone === "success" ? "text-success-strong" : tone === "accent" ? "text-accent-strong" : "text-foreground";
  return (
    <div className="rounded-xl border border-surface-border bg-surface px-4 py-3 shadow-card">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cx("mt-1 text-xl font-semibold tabular-nums", color)}>{value}</p>
      {hint ? <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** "5 min ago", from the server's clock; screens re-render often enough for it to stay honest. */
export function relativeTime(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const seconds = Math.round((now - Date.parse(iso)) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} d ago`;
  return new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric" });
}

/** "2m", "3h", "4d": for a feed where every line has a time. */
export function shortRelativeTime(iso: string, now = Date.now()): string {
  const seconds = Math.round((now - Date.parse(iso)) / 1000);
  if (seconds < 45) return "now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric" });
}

export function duration(from: string, to?: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : now) - Date.parse(from)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function ExternalLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cx("font-medium text-accent-strong hover:underline", className)}>
      {children}
    </a>
  );
}

/**
 * Release notes are Markdown written by the Release Manager; they are shown
 * as text with just enough structure (headings, bullets) — never as HTML.
 */
export function NotesText({ text }: { text: string }) {
  return (
    <div className="space-y-1 text-[13px] leading-6 text-foreground">
      {text.split("\n").map((line, index) => {
        const trimmed = line.trim();
        if (!trimmed) return null;
        if (trimmed.startsWith("# ")) return <p key={index} className="text-sm font-semibold">{trimmed.slice(2)}</p>;
        if (trimmed.startsWith("## ") || trimmed.startsWith("### ")) return <p key={index} className="pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{trimmed.replace(/^#+\s/, "")}</p>;
        if (/^[-*]\s/.test(trimmed)) return <p key={index} className="flex gap-2 pl-1"><span aria-hidden="true">•</span><span>{trimmed.slice(2)}</span></p>;
        return <p key={index}>{trimmed}</p>;
      })}
    </div>
  );
}
