import Link from "next/link";
import type { ReactNode } from "react";
import { topBacklogItems, type BacklogAnalysisState } from "@/lib/control-plane/backlog";
import type { BacklogItem } from "@/lib/control-plane/domain/types";
import { PriorityPill } from "./backlog";
import { cx, relativeTime, WorkingDot } from "./ui";

/**
 * Product Owner recommends: the top active backlog items by
 * ROI, each with its rationale, value, size and cost, and the files it is
 * grounded in, with the Backlog page's actions. Refresh re-runs the analysis
 * (the Product Owner grooms, then the Business Coach values the items).
 */

/** File chips shown per item; the rest are on the Backlog page. */
export const GROUNDED_FILES_SHOWN = 3;

const CHIP = "inline-flex items-center rounded-full px-2 py-px text-[11px] whitespace-nowrap";

const SPARK_ICON = (
  <svg viewBox="0 0 16 16" className="h-4.5 w-4.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 2.5 9.3 6.7 13.5 8 9.3 9.3 8 13.5 6.7 9.3 2.5 8 6.7 6.7z" />
  </svg>
);

function wholeDollars(amount: number): string {
  return `$${Math.round(amount).toLocaleString("en-US")}`;
}

function dollars(amount: number): string {
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function sizeLabel(size: string): string {
  return size.charAt(0).toUpperCase() + size.slice(1);
}

function fileName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

function Recommendation({ item, rank, actions }: { item: BacklogItem; rank: number; actions?: ReactNode }) {
  const valued = item.monthlyValueUsd !== undefined;
  const files = item.files.slice(0, GROUNDED_FILES_SHOWN);
  return (
    <li data-testid="po-recommendation" className="grid grid-cols-[2rem_minmax(0,1fr)] items-start gap-x-3.5 gap-y-3 rounded-xl border border-surface-border px-3.5 py-3 md:grid-cols-[2rem_minmax(0,1fr)_auto]">
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-soft text-[13px] font-semibold text-accent-strong" aria-hidden="true">
        {rank}
      </span>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-foreground wrap-anywhere">{item.title}</p>
        <p className="mt-0.5 text-[13px] text-muted-foreground wrap-anywhere">{(valued && item.valueRationale) || item.summary}</p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <PriorityPill item={item} />
          {valued ? <span className={cx(CHIP, "bg-success-soft font-semibold text-success-strong")}>≈ {wholeDollars(item.monthlyValueUsd!)}/month</span> : null}
          <span className={cx(CHIP, "bg-surface-alt font-semibold text-foreground")}>
            {sizeLabel(item.size)} · {dollars(item.estimatedCostUsd)}
          </span>
          {item.defaultEstimate ? <span className={cx(CHIP, "bg-surface-alt font-medium text-muted-foreground")}>Default estimate</span> : null}
          {files.length > 0 ? (
            <>
              <span className="text-[11px] text-muted-foreground">Grounded in</span>
              {files.map((file) => (
                <code key={file} title={file} className="rounded-md bg-surface-alt px-1.5 py-px font-mono text-[11px] text-foreground">
                  {fileName(file)}
                </code>
              ))}
            </>
          ) : null}
        </div>
        {valued || item.audit ? null : <p className="mt-1.5 text-xs text-warning-strong">No value estimate: the Business Coach was unavailable, so this item has no ROI.</p>}
      </div>
      {actions ? <div className="col-start-2 flex flex-wrap items-start gap-1.5 md:col-start-3">{actions}</div> : null}
    </li>
  );
}

export interface PoRecommendsProps {
  slug: string;
  items: readonly BacklogItem[];
  /** Where the analysis stands, from the latest job: the header's one source. */
  analysis: BacklogAnalysisState;
  now: number;
  /** The Refresh button. */
  refresh: ReactNode;
  /** The row actions (Create mission, Explore) for an item. */
  actions?: (item: BacklogItem) => ReactNode;
}

/** The Overview's Product Owner recommends card. */
export function PoRecommends({ slug, items, analysis, now, refresh, actions }: PoRecommendsProps) {
  const top = topBacklogItems(items);
  const running = analysis.kind === "running";
  const title = (
    <h2 id="po-recommends-title" className="flex items-center gap-2.5 text-base font-semibold text-foreground">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-strong" aria-hidden="true">
        {SPARK_ICON}
      </span>
      Product Owner recommends
    </h2>
  );
  const state = running ? (
    <span role="status" className="inline-flex items-center gap-1.5 font-medium text-accent-strong">
      <WorkingDot />
      Analysis in progress…
    </span>
  ) : analysis.kind === "never" ? null : (
    <span className={analysis.kind === "failed" ? "text-danger-strong" : undefined}>
      {analysis.kind === "failed" ? "Last analysis failed" : "Updated"} {relativeTime(analysis.at, now)}
    </span>
  );
  const header = (
    <div className="flex flex-wrap items-center gap-3">
      {title}
      <div className="ml-auto flex items-center gap-2.5">
        <p className="text-right text-xs leading-tight text-muted-foreground">
          {state}
          <small className="block text-[11px]">Refresh runs the Product Owner and the Business Coach</small>
        </p>
        {refresh}
      </div>
    </div>
  );

  // Nothing to recommend: one short line with Refresh, no title, header or footer.
  if (top.length === 0) {
    return (
      <section aria-label="Product Owner recommends" className="flex items-center gap-3 rounded-2xl border border-surface-border bg-surface px-5 py-2.5">
        <p className="text-sm text-muted-foreground">{running ? state : "No recommendations yet."}</p>
        <div className="ml-auto">{refresh}</div>
      </section>
    );
  }

  return (
    <section aria-labelledby="po-recommends-title" className="rounded-2xl border border-surface-border bg-surface px-5 py-4">
      {header}
      <ol className="mt-3.5 flex flex-col gap-2.5">
        {top.map((item, index) => (
          <Recommendation key={item.id} item={item} rank={index + 1} actions={actions?.(item)} />
        ))}
      </ol>
      <Link href={`/projects/${slug}/backlog`} className="mt-3 inline-block text-sm font-medium text-accent-strong hover:underline">
        View backlog <span aria-hidden="true">→</span>
      </Link>
    </section>
  );
}
