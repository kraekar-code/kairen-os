import type { Metadata } from "next";
import { PullRequestTable } from "@/components/control/control-center";
import { Card, CardHeader, PageHeader } from "@/components/control/ui";
import type { MissionStatus } from "@/lib/control-plane/domain/types";
import { currentUser, loadDashboard } from "../data";

export const metadata: Metadata = { title: "Pull requests — Kairen" };

const GROUPS: Array<{ id: string; title: string; description: string; statuses: MissionStatus[] }> = [
  { id: "merge", title: "Ready to merge", description: "Validated by QA and code review; the merge queue sequences them.", statuses: ["ready_to_merge"] },
  { id: "review", title: "In review", description: "With QA or code review.", statuses: ["testing", "review"] },
  { id: "development", title: "In development", description: "The developer is still working on them.", statuses: ["in_progress", "blocked", "inbox", "refining", "ready"] },
];

/** Every open pull request the AI team made, grouped by how close it is to merging. */
export default async function PullRequestsPage() {
  const user = await currentUser();
  const { projects } = await loadDashboard(user.id);
  const open = projects.flatMap(({ project, missions }) => missions.filter((mission) => mission.pullRequest?.state === "open" && mission.status !== "cancelled").map((mission) => ({ project, mission })));
  open.sort((a, b) => b.mission.updatedAt.localeCompare(a.mission.updatedAt));
  const groups = GROUPS.map((group) => ({ ...group, rows: open.filter(({ mission }) => group.statuses.includes(mission.status)) }));
  const other = open.filter(({ mission }) => !GROUPS.some((group) => group.statuses.includes(mission.status)));

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Control center" title="Pull requests" description="Every open pull request your AI team made, across your projects. Each project's merge queue decides the order they merge in." />
      {open.length === 0 ? (
        <Card>
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">No open pull request. They appear here as developers open them.</p>
        </Card>
      ) : null}
      {[...groups, { id: "other", title: "Other", description: "Merged missions waiting for their pull request to close.", rows: other }]
        .filter((group) => group.rows.length > 0)
        .map((group) => (
          <Card key={group.id}>
            <CardHeader title={group.title} count={group.rows.length} description={group.description} />
            <PullRequestTable rows={group.rows} />
          </Card>
        ))}
    </div>
  );
}
