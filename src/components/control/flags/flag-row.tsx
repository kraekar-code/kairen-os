import Link from "next/link";
import { cx } from "../ui";
import { FlagToggle, type ToggleFlagAction } from "./flag-toggle";
import type { FeatureFlagRow, FlagState, FlagStateRow } from "@/lib/control-plane/feature-flags-admin";

/**
 * What every row of the Flags page shares, decided once for the page so all
 * rows line up: the branches, and whether there is a Production column.
 */
export interface FlagColumns {
  defaultBranch: string;
  productionBranch?: string;
}

/** Where a row's toggle commits, and what it runs. */
export interface FlagToggleTarget {
  slug: string;
  repository: string;
  toggle: ToggleFlagAction;
}

const STATE_LABEL: Record<FlagState, string> = { on: "On", off: "Off", absent: "Absent" };

const STATE_CHIP: Record<FlagState, string> = {
  on: "bg-success-soft text-success-strong",
  off: "bg-surface-alt text-muted-foreground",
  absent: "bg-warning-soft text-warning-strong",
};

/** A flag's value on a branch: `QA On`, `Prod Off`, or `Absent` when the branch does not declare it. */
export function FlagStateChip({ environment, state }: { environment: "QA" | "Prod"; state: FlagState }) {
  return (
    <span data-flag-state={state} className={cx("inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", STATE_CHIP[state])}>
      {state === "absent" ? STATE_LABEL.absent : `${environment} ${STATE_LABEL[state]}`}
    </span>
  );
}

/** The columns of a row from `sm:` up: name, QA, Production when there is one, the toggle. */
function rowGrid(columns: FlagColumns): string {
  return columns.productionBranch ? "sm:grid sm:grid-cols-[minmax(0,1fr)_7rem_11rem_minmax(7rem,auto)] sm:items-start sm:gap-4" : "sm:grid sm:grid-cols-[minmax(0,1fr)_7rem_minmax(7rem,auto)] sm:items-start sm:gap-4";
}

/** The column headings above a list of rows, from `sm:` up (below, each chip names its environment). */
export function FlagColumnsHeader({ columns }: { columns: FlagColumns }) {
  return (
    <div aria-hidden="true" className={cx("hidden border-b border-surface-border px-5 py-2 text-[11px] font-medium text-muted-foreground", rowGrid(columns))}>
      <span>Flag</span>
      <span className="whitespace-nowrap">QA ({columns.defaultBranch})</span>
      {columns.productionBranch ? <span className="whitespace-nowrap">Production ({columns.productionBranch})</span> : null}
      <span />
    </div>
  );
}

/** The QA and Production cells of a flag or sub-option, and its toggle. */
function StateCells({ row, flag, option, columns, target }: { row: FlagStateRow; flag: string; option?: string; columns: FlagColumns; target?: FlagToggleTarget }) {
  return (
    <>
      <div className="flex items-center gap-2">
        <FlagStateChip environment="QA" state={row.qa} />
      </div>
      {columns.productionBranch ? (
        <div className="flex flex-col items-start gap-1">
          <FlagStateChip environment="Prod" state={row.production ?? "absent"} />
          {row.pendingRelease ? (
            <p className="text-xs text-muted-foreground">
              Arrive en production à la prochaine release{row.plannedProduction && row.plannedProduction !== row.qa ? ` (${STATE_LABEL[row.plannedProduction]})` : ""}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="sm:justify-self-end">
        {target ? <FlagToggle slug={target.slug} toggle={target.toggle} repository={target.repository} branch={columns.defaultBranch} flag={flag} option={option} enabled={row.qa !== "on"} /> : null}
      </div>
    </>
  );
}

/**
 * A flag's row and, nested beneath it, a row per sub-option: indented, tied
 * to the flag by a connector (a left rule and an elbow, border utilities so
 * both themes draw it), with the same chips and toggle.
 */
export function FlagRow({ slug, row, columns, target }: { slug: string; row: FeatureFlagRow; columns: FlagColumns; target?: FlagToggleTarget }) {
  return (
    <li data-flag={row.name} className="border-b border-surface-border last:border-b-0">
      <div className={cx("flex flex-col gap-2 px-5 py-3", rowGrid(columns))}>
        <div className="min-w-0">
          <p className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 truncate font-mono text-sm font-medium text-foreground">{row.name}</span>
            {row.pendingActivation ? <span className="whitespace-nowrap rounded-full bg-info-soft px-2 py-px text-[11px] font-semibold text-info-strong">Pending activation on the next release</span> : null}
          </p>
          {row.deliverable ? (
            <p className="mt-0.5 text-xs text-muted-foreground">
              Release flag of{" "}
              <Link href={`/projects/${slug}/releases`} className="font-medium text-accent-strong hover:underline">
                {row.deliverable}
              </Link>
            </p>
          ) : null}
          {row.description ? <p className="mt-0.5 text-xs text-muted-foreground">{row.description}</p> : null}
        </div>
        <StateCells row={row} flag={row.name} columns={columns} target={target} />
      </div>
      {row.subOptions.length > 0 ? (
        <ul aria-label={`Sub-options of ${row.name}`}>
          {row.subOptions.map((option) => (
            <li
              key={option.name}
              data-sub-option={option.name}
              className="relative border-t border-surface-border before:absolute before:inset-y-0 before:left-7 before:border-l before:border-surface-border-strong after:absolute after:left-7 after:top-5 after:w-3 after:border-t after:border-surface-border-strong last:before:bottom-auto last:before:h-5"
            >
              <div className={cx("flex flex-col gap-2 py-3 pr-5 pl-11 sm:pl-13", rowGrid(columns))}>
                <div className="min-w-0">
                  <p className="min-w-0 truncate font-mono text-xs font-medium text-foreground">{option.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">Sub-option{option.description ? ` — ${option.description}` : ""}</p>
                </div>
                <StateCells row={option} flag={row.name} option={option.name} columns={columns} target={target} />
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** A list of flag rows under its column headings. */
export function FlagList({ id, label, slug, rows, columns, target, hidden }: { id?: string; label: string; slug: string; rows: readonly FeatureFlagRow[]; columns: FlagColumns; target?: FlagToggleTarget; hidden?: boolean }) {
  return (
    <div id={id} hidden={hidden}>
      <FlagColumnsHeader columns={columns} />
      <ul aria-label={label}>
        {rows.map((row) => (
          <FlagRow key={row.name} slug={slug} row={row} columns={columns} target={target} />
        ))}
      </ul>
    </div>
  );
}
