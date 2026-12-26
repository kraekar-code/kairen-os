import type { ReactNode } from "react";
import { backlogPriority, rankBacklogItems } from "@/lib/control-plane/backlog";
import type { AuditPriority, AuditRole, BacklogItem } from "@/lib/control-plane/domain/types";
import type { BacklogView } from "@/lib/control-plane/service";
import { BacklogBoard, type BacklogItemPanelActions } from "./backlog-board";
import { PageHeader, WorkingDot, cx } from "./ui";

export { rankBacklogItems };

/** Each auditor's findings as the priority pill names their source. */
export const AUDIT_LABEL: Record<AuditRole, { source: string; auditor: string }> = {
  ciso: { source: "Security", auditor: "CISO" },
  dpo: { source: "Legal", auditor: "DPO" },
};

/** P0 and P1 must be fixed within days: danger and warning; P2 and P3 are planned: neutral. */
const PRIORITY_STYLE: Record<AuditPriority, string> = {
  P0: "bg-danger-soft text-danger-strong",
  P1: "bg-warning-soft text-warning-strong",
  P2: "bg-info-soft text-info-strong",
  P3: "bg-surface-alt text-muted-foreground",
};

const PILL = "inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-px text-[11px] font-semibold";

/** An item's priority before its title, with its source for an audit finding: "P1", "P1 · Security". Nothing without a priority. */
export function PriorityPill({ item }: { item: Pick<BacklogItem, "priority" | "audit"> }) {
  const priority = backlogPriority(item);
  if (!priority) return null;
  return (
    <span data-priority={priority} className={cx(PILL, PRIORITY_STYLE[priority])}>
      {priority}
      {item.audit ? ` · ${AUDIT_LABEL[item.audit.role].source}` : ""}
    </span>
  );
}

export const BACKLOG_DESCRIPTION = "Ideas and improvements proposed by your specialized agents. Review, prioritize and launch the ones that create the most value.";

/**
 * The project's Backlog page ("AI recommendations"): the heading with the
 * analysis button (`launch`) and its state (in progress, failed), then the
 * list of ideas with its category tabs, sort and status dropdowns, and the
 * selected idea's detail panel holding what the owner can do with it
 * (`actions`). The `initial…` props set the board's first render.
 */
export function BacklogPanel({
  slug,
  items,
  job,
  launch,
  actions,
  now,
  ...initial
}: Pick<BacklogView, "items" | "job"> & {
  slug: string;
  launch: ReactNode;
  actions?: (item: BacklogItem) => BacklogItemPanelActions;
  now?: number;
} & Pick<Parameters<typeof BacklogBoard>[0], "initialTab" | "initialSort" | "initialStatus" | "initialSelectedId" | "initialPanelTab" | "modern">) {
  const pending = job?.status === "pending";
  const itemActions = actions ? Object.fromEntries(items.filter((item) => item.status === "active").map((item) => [item.id, actions(item)])) : {};
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <PageHeader eyebrow="Backlog" title="AI recommendations" description={BACKLOG_DESCRIPTION} actions={launch} />
        {pending ? (
          <p role="status" className="flex items-center gap-2 rounded-xl border border-surface-border bg-accent-soft px-5 py-3 text-sm text-accent-strong">
            <WorkingDot />
            Analysis in progress… the backlog updates when it finishes.
          </p>
        ) : null}
        {job?.status === "failed" ? (
          <p role="alert" className="rounded-xl border border-danger-border bg-danger-soft px-5 py-3 text-sm text-danger-strong wrap-anywhere">
            The last analysis failed{job.lastError ? `: ${job.lastError}` : "."}
          </p>
        ) : null}
      </div>
      <BacklogBoard slug={slug} items={items} actions={itemActions} analysed={Boolean(job)} now={now} {...initial} />
    </div>
  );
}
