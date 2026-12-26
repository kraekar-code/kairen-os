import Link from "next/link";
import { startExplorationAction, submitRequestAction } from "@/app/(app)/actions";
import { currentUser, loadDashboard } from "@/app/(app)/data";
import { CaptureForm } from "@/components/control/capture";

/** Quick capture: a thought, typed or dictated, becomes an exploration or a mission on a project. */
export default async function MobileCapturePage() {
  const user = await currentUser();
  const { projects } = await loadDashboard(user.id);

  return (
    <>
      <header className="space-y-1">
        <Link href="/m" className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:text-foreground">
          ← Kairen
        </Link>
      </header>
      {projects.length === 0 ? (
        <p className="rounded-xl border border-surface-border bg-surface px-4 py-8 text-center text-sm font-medium text-foreground">No projects</p>
      ) : (
        <CaptureForm projects={projects.map(({ project }) => ({ slug: project.slug, name: project.name }))} actions={{ explore: startExplorationAction, mission: submitRequestAction }} />
      )}
    </>
  );
}
