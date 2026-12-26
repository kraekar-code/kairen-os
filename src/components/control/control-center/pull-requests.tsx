import Link from "next/link";
import { pullRequestRoute } from "@/lib/control-plane/control-center";
import type { CheckState, Mission, Project } from "@/lib/control-plane/domain/types";
import { cx, ExternalLink, StatusBadge } from "../ui";
import { ProjectAvatar } from "./projects";

/** The pull requests screen. */

const CHECKS: Record<CheckState, { label: string; style: string }> = {
  none: { label: "No checks", style: "text-muted-foreground" },
  pending: { label: "Running", style: "text-accent-strong" },
  passing: { label: "Passing", style: "text-success-strong" },
  failing: { label: "Failing", style: "text-danger-strong" },
};

function PullRequestVerdict({ ok, label }: { ok?: boolean; label?: string }) {
  if (ok === undefined) return <span className="text-muted">—</span>;
  return (
    <span className={ok ? "text-success-strong" : "text-danger-strong"}>
      <span aria-hidden="true">{ok ? "✓ " : "✕ "}</span>
      {label}
    </span>
  );
}

/** Every open pull request in a group, each row linking to wherever its next action happens. */
export function PullRequestTable({ rows }: { rows: Array<{ project: Project; mission: Mission }> }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[820px] table-fixed text-left text-xs">
        <colgroup>
          <col className="w-[36%]" />
          <col className="w-[8%]" />
          <col className="w-[13%]" />
          <col className="w-[10%]" />
          <col className="w-[10%]" />
          <col className="w-[13%]" />
          <col className="w-[10%]" />
        </colgroup>
        <thead>
          <tr className="border-b border-surface-border text-[10px] uppercase tracking-wide text-muted-foreground">
            <th scope="col" className="px-5 py-2 font-medium">Pull request</th>
            <th scope="col" className="px-2 py-2 font-medium">Mission</th>
            <th scope="col" className="px-2 py-2 font-medium">Status</th>
            <th scope="col" className="px-2 py-2 font-medium">Checks</th>
            <th scope="col" className="px-2 py-2 font-medium">QA</th>
            <th scope="col" className="px-2 py-2 font-medium">Review</th>
            <th scope="col" className="px-5 py-2 font-medium">Merges</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-surface-border">
          {rows.map(({ project, mission }) => {
            const pr = mission.pullRequest!;
            const validated = pr.validatedSha === undefined || pr.validatedSha === pr.headSha;
            const route = pullRequestRoute(project, mission);
            return (
              <tr key={mission.id} className="align-top hover:bg-surface-alt/50">
                <td className="px-5 py-2.5">
                  <p className="flex min-w-0 items-center gap-2">
                    <ProjectAvatar name={project.name} size="sm" />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-foreground">
                        {pr.simulated ? `PR #${pr.number}` : <ExternalLink href={pr.url}>PR #{pr.number} ↗</ExternalLink>}{" "}
                        <Link href={route.href} className="hover:underline" title={`Open in Kairen: ${route.stage === "mission" ? "mission" : route.stage === "merge" ? "merge queue" : "release"}`}>
                          {pr.title}
                        </Link>
                      </span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {project.name} · <span className="font-mono">{pr.branch}</span>
                        {pr.draft ? " · draft" : ""}
                        {pr.simulated ? " · simulated" : ""}
                      </span>
                    </span>
                  </p>
                </td>
                <td className="whitespace-nowrap px-2 py-2.5">
                  <Link href={`/projects/${project.slug}/missions/${mission.number}`} className="font-medium text-foreground hover:underline">
                    #{mission.number}
                  </Link>
                </td>
                <td className="px-2 py-2.5">
                  <StatusBadge status={mission.status} />
                </td>
                <td className={cx("whitespace-nowrap px-2 py-2.5 font-medium", CHECKS[pr.checks].style)}>{CHECKS[pr.checks].label}</td>
                <td className="whitespace-nowrap px-2 py-2.5">{validated ? <PullRequestVerdict ok={mission.qa && mission.qa.verdict === "pass"} label={mission.qa?.verdict === "pass" ? "Passed" : "Failed"} /> : <span className="text-muted-foreground">New commits</span>}</td>
                <td className="whitespace-nowrap px-2 py-2.5">{validated ? <PullRequestVerdict ok={mission.review && mission.review.verdict === "approve"} label={mission.review?.verdict === "approve" ? "Approved" : "Changes"} /> : <span className="text-muted-foreground">New commits</span>}</td>
                <td className="whitespace-nowrap px-5 py-2.5">
                  {pr.mergeable === false ? <span className="font-medium text-danger-strong">Conflict</span> : pr.behind ? <span className="text-warning-strong">Behind base</span> : pr.mergeable ? <span className="text-success-strong">Clean</span> : <span className="text-muted-foreground">Checking</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
