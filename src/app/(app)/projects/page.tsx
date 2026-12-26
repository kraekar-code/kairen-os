import type { Metadata } from "next";
import Link from "next/link";
import { unarchiveProjectAction } from "@/app/(app)/actions";
import { PeriodSwitch, ProjectCard, ProjectViewSwitch } from "@/components/control/control-center";
import { DeleteProjectDialog } from "@/components/control/DeleteProjectDialog";
import { ActionButton } from "@/components/control/forms";
import { ButtonLink, Card, EmptyState, PageHeader } from "@/components/control/ui";
import { DEFAULT_USAGE_PERIOD, parseUsagePeriod, usageReport } from "@/lib/control-plane/ai-usage";
import { DEFAULT_PROJECT_VIEW, parseProjectView, type ProjectListView } from "@/lib/control-plane/control-center";
import { isTerminal } from "@/lib/control-plane/domain/mission-machine";
import { currentUser, loadArchivedProjects, loadDashboard, requestNow } from "../data";

export const metadata: Metadata = { title: "Projects — Kairen" };

function projectsHref(view: ProjectListView, period: string): (patch: Partial<{ view: ProjectListView; period: string }>) => string {
  return (patch) => {
    const nextView = patch.view ?? view;
    const nextPeriod = patch.period ?? period;
    const params = new URLSearchParams();
    if (nextView !== DEFAULT_PROJECT_VIEW) params.set("view", nextView);
    if (nextPeriod !== DEFAULT_USAGE_PERIOD) params.set("period", nextPeriod);
    const qs = params.toString();
    return qs ? `/projects?${qs}` : "/projects";
  };
}

/** Every active project, each as its mini control center — or, switched to "Archived", every project paused and hidden from the rest of the app. */
export default async function ProjectsPage({ searchParams }: PageProps<"/projects">) {
  const user = await currentUser();
  const params = await searchParams;
  const view = parseProjectView(params.view);
  const period = parseUsagePeriod(params.period);
  const now = requestNow();
  const href = projectsHref(view, period);

  const dashboard = await loadDashboard(user.id);
  const archived = view === "archived" ? await loadArchivedProjects(user.id) : undefined;
  const projects = archived ? archived.projects : dashboard.projects;
  const usage = archived ? archived.usage : dashboard.usage;

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader
        eyebrow="Control center"
        title="Projects"
        description="Each project, its AI team and what it spends. Open one to talk to its team."
        actions={
          <>
            <ProjectViewSwitch view={view} counts={dashboard.counts} href={(option) => href({ view: option })} />
            <PeriodSwitch period={period} href={(option) => href({ period: option })} />
            <ButtonLink href="/projects/new" variant="primary">
              New project
            </ButtonLink>
          </>
        }
      />
      {projects.length === 0 ? (
        <Card>
          <EmptyState title={view === "archived" ? "No archived projects" : "No projects yet"}>
            {view === "archived" ? (
              "Projects you archive show up here."
            ) : (
              <Link href="/projects/new" className="font-semibold text-accent-strong hover:underline">
                Create your first project →
              </Link>
            )}
          </EmptyState>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {projects.map((card) => (
            <ProjectCard
              key={card.project.id}
              card={card}
              report={usageReport(
                usage.filter((record) => record.projectId === card.project.id),
                period,
                now,
              )}
              action={
                view === "archived" ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <ActionButton
                      action={unarchiveProjectAction.bind(null, card.project.slug)}
                      label="Unarchive"
                      pendingLabel="Unarchiving…"
                      size="sm"
                    />
                    <DeleteProjectDialog
                      slug={card.project.slug}
                      projectName={card.project.name}
                      hasActiveMissions={card.missions.some((mission) => !isTerminal(mission.status))}
                      triggerLabel="Delete permanently"
                      triggerSize="sm"
                    />
                  </div>
                ) : undefined
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
