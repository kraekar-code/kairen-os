import type { Metadata } from "next";
import { MissionsBoard, MissionStats } from "@/components/control/control-center";
import { FilterSelect } from "@/components/control/filters";
import { AutoRefresh } from "@/components/control/navigation";
import { Card, CardHeader, PageHeader } from "@/components/control/ui";
import { missionTiles, workflowBoard } from "@/lib/control-plane/control-center";
import { modernLightTechEnabled } from "@/lib/feature-flags";
import { currentUser, loadDashboard, requestNow } from "../data";

export const metadata: Metadata = { title: "Missions — Kairen" };

function single(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/** The engineering workflow across every project, or one project's when the `project` filter is set. */
export default async function MissionsOverviewPage({ searchParams }: PageProps<"/missions">) {
  const user = await currentUser();
  const { projects, attention, kpis } = await loadDashboard(user.id);
  const now = requestNow();
  const params = await searchParams;
  const project = projects.find((card) => card.project.slug === single(params.project))?.project;
  const columns = workflowBoard(projects, { projectSlug: project?.slug });
  const decisions = attention.filter((entry) => !project || entry.project.id === project.id).length;
  const tiles = missionTiles(columns, projects, decisions, now, project?.slug);
  const count = columns.reduce((sum, column) => sum + column.items.length, 0);
  const modern = modernLightTechEnabled();
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <AutoRefresh intervalMs={kpis.agentsWorking > 0 ? 15_000 : undefined} />
      <PageHeader
        eyebrow="Control center"
        title="Missions"
        description="Every mission in the pipeline, across your projects. Merged, released and cancelled missions stay in each project's Missions tab."
      />
      <div className="max-w-xs">
        <FilterSelect name="project" label="Project" value={project?.slug ?? ""} options={projects.map(({ project: entry }) => ({ value: entry.slug, label: entry.name }))} basePath="/missions" query={{ project: project?.slug }} />
      </div>
      <MissionStats tiles={tiles} modern={modern} />
      <Card>
        <CardHeader title="Engineering workflow" count={count} description="Who moves each mission next; a blocked mission sits where it will resume." />
        <MissionsBoard columns={columns} now={now} modern={modern} />
      </Card>
    </div>
  );
}
