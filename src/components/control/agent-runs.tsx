import Link from "next/link";
import { ROLE_INFO, roleNoun } from "@/lib/control-plane/agents/catalog";
import { runSummaryText } from "@/lib/control-plane/domain/run-diagnostics";
import type { AgentRole, AgentRunStatus } from "@/lib/control-plane/domain/types";
import type { RoleRun } from "@/lib/control-plane/service/reads";
import { Card, CardHeader, cx, duration, EmptyState, ExternalLink, relativeTime } from "./ui";
import { usageLine } from "./usage";

/** An agent page's Runs tab: each time the agent worked, newest first, with what it concluded. */

const STATUS: Record<AgentRunStatus, { label: string; tone: string }> = {
  running: { label: "Working", tone: "bg-accent-soft text-accent-strong" },
  dispatched: { label: "On GitHub", tone: "bg-accent-soft text-accent-strong" },
  succeeded: { label: "Done", tone: "bg-success-soft text-success-strong" },
  failed: { label: "Failed", tone: "bg-danger-soft text-danger-strong" },
};

export function AgentRuns({ role, runs, now }: { role: AgentRole; runs?: readonly RoleRun[]; now: number }) {
  const name = roleNoun(role);
  return (
    <Card>
      <CardHeader title="Latest runs" description={`Each time ${name} worked, across your active projects`} count={runs?.length} />
      {!runs ? (
        <EmptyState title="Unavailable">The runs could not be read. Reload the page to try again.</EmptyState>
      ) : runs.length === 0 ? (
        <EmptyState title="No run yet">
          {role === "merge" ? "Kai follows Kairen's rules and records no run: his merges are in each project's merge queue." : role === "assistant" ? "Veqi's conversations are in Focus with Veqi." : `The work of the ${ROLE_INFO[role].label} appears here from its first mission.`}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-surface-border" data-field="role-runs">
          {runs.map(({ run, projectName, projectSlug, missionNumber, missionTitle }) => {
            const outcome = run.error ?? runSummaryText(run.summary);
            return (
              <li key={run.id} className="px-5 py-3.5">
                <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium text-foreground">
                      {missionNumber ? (
                        <Link href={`/projects/${projectSlug}/missions/${missionNumber}`} className="hover:underline">
                          #{missionNumber} {missionTitle}
                        </Link>
                      ) : (
                        run.activity
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {projectName}
                      {missionNumber ? ` · ${run.activity}` : ""}
                    </p>
                  </div>
                  <p className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
                    <span>
                      {relativeTime(run.startedAt, now)} · {duration(run.startedAt, run.finishedAt, now)}
                    </span>
                    <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-semibold", STATUS[run.status].tone)}>{STATUS[run.status].label}</span>
                  </p>
                </div>
                {outcome ? <p className={cx("mt-1.5 line-clamp-3 whitespace-pre-line break-words text-xs leading-5", run.error ? "text-danger-strong" : "text-foreground")}>{outcome}</p> : null}
                {run.usage || run.externalUrl ? (
                  <p className="mt-1 flex flex-wrap gap-x-3 text-[11px] tabular-nums text-muted-foreground">
                    {run.usage ? <span>{usageLine(run.usage)}</span> : null}
                    {run.externalUrl ? <ExternalLink href={run.externalUrl}>See it on GitHub ↗</ExternalLink> : null}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
