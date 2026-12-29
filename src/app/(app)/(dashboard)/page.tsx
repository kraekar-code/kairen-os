import Link from "next/link";
import { AiFactory, DashboardProjectCard, DashboardStats, factoryEntries, factoryPage, missionCosts, type FactoryProject } from "@/components/control/dashboard";
import { BranchMap } from "@/components/control/branch-map";
import { branchMapAction } from "../branch-map-actions";
import { ViewAllLink } from "@/components/control/control-center";
import { FirstSteps } from "@/components/control/first-steps";
import { AutoRefresh } from "@/components/control/navigation";
import { projectMarkSrc } from "@/components/control/project-mark-src";
import { BetaBadge, ButtonLink, Card, CardHeader, EmptyState, PageHeader } from "@/components/control/ui";
import { usageReport } from "@/lib/control-plane/ai-usage";
import { missionTiles } from "@/lib/control-plane/control-center";
import { VeqiIdeasCard } from "@/components/control/veqi-ideas-card";
import { launchedSessionRows, listIdeaSessions, NEW_IDEA_WITH_VEQI_HREF } from "@/lib/control-plane/idea-sessions";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser, loadDashboard, requestNow } from "../data";

export const maxDuration = 300;

/** What an account of its own still has to connect before its first project; undefined with shared accounts, where the host did. */
async function firstSteps(ownerId: string): Promise<{ aiKey: boolean } | undefined> {
  const { connections } = getControlPlane();
  if (!connections.separate) return undefined;
  await connections.refresh();
  const connection = connections.of(ownerId);
  return { aiKey: connection.source("anthropic") !== "none" || connection.source("openai") !== "none" };
}

function pageHref(page: number): string {
  return page === 1 ? "/" : `/?page=${page}`;
}

/**
 * The AI engineering factory ("mission factory"): four figures, every
 * mission in motion behind its project's mark, and the projects — across
 * every project, readable in a few seconds.
 */
export default async function DashboardPage({ searchParams }: PageProps<"/">) {
  const user = await currentUser();
  const [{ projects, workflow, usage }, sessions, branchMap] = await Promise.all([loadDashboard(user.id), listIdeaSessions(getControlPlane().store, user.id), getControlPlane().service.branchMap(user.id)]);
  const now = requestNow();
  const steps = projects.length === 0 ? await firstSteps(user.id) : undefined;

  const entries = factoryEntries(workflow);
  const { page, pages } = factoryPage((await searchParams).page, entries.length);
  const marks = new Map<string, FactoryProject>(projects.map(({ project }) => [project.slug, { name: project.name, slug: project.slug, markSrc: projectMarkSrc(project) }]));
  // A mission belongs to a project: with one, straight to its form; with several, pick the project first.
  const newMissionHref = projects.length === 1 ? `/projects/${projects[0].project.slug}/missions#new-mission` : projects.length ? "/projects" : "/projects/new";

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <AutoRefresh intervalMs={entries.some((entry) => entry.item.working) ? 15_000 : undefined} />

      <div className="space-y-5">
        <PageHeader
          eyebrow="Welcome to"
          title="Kairen"
          description="Your AI engineering factory. Multiple agents. Real progress."
          actions={
            <>
              <ButtonLink href={newMissionHref} variant="primary">
                + New mission
              </ButtonLink>
              <ButtonLink href="/explorations">Explore</ButtonLink>
              <ButtonLink href="/office">
                Kairen HQ
                <BetaBadge show className="ml-1.5" />
              </ButtonLink>
            </>
          }
        />
        <DashboardStats activeProjects={projects.length} running={entries.length} delivered={missionTiles(workflow, projects, 0, now).shipped} cost={usageReport(usage, "7d", now)} />
      </div>

      {steps ? (
        <Card>
          <CardHeader title="Get started" description="Two steps before your AI team can work" />
          <FirstSteps {...steps} />
        </Card>
      ) : null}

      {projects.length > 0 ? <BranchMap initial={branchMap} refresh={branchMapAction} /> : null}

      {/* The way in, above the projects: it needs no project, and each launched session stays its project's thread. */}
      <VeqiIdeasCard sessions={launchedSessionRows(sessions)} now={now} />

      <AiFactory entries={entries} projects={marks} costs={missionCosts(usage)} page={page} pages={pages} now={now} pageHref={pageHref} newMissionHref={newMissionHref} />

      <Card>
        <CardHeader title="Projects" description="Your AI teams working on each project." action={<ViewAllLink href="/projects" />} />
        {projects.length === 0 ? (
          <EmptyState title="No projects yet">
            <Link href="/projects/new" className="font-semibold text-accent-strong hover:underline">
              Create your first project →
            </Link>{" "}
            or{" "}
            <Link href={NEW_IDEA_WITH_VEQI_HREF} className="font-semibold text-accent-strong hover:underline">
              talk an idea through with Veqi →
            </Link>
          </EmptyState>
        ) : (
          <ul className="grid gap-4 p-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {projects.map((card) => (
              <DashboardProjectCard key={card.project.id} card={card} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
