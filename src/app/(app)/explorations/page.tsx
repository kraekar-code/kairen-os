import type { Metadata } from "next";
import { AutoRefresh } from "@/components/control/navigation";
import { ExplorationList } from "@/components/control/exploration-list";
import { explorationRow } from "@/components/control/exploration-filters";
import { PageHeader } from "@/components/control/ui";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser, requestNow } from "../data";

export const metadata: Metadata = { title: "Explorations — Kairen" };

/** Every exploration of the owner's projects, most recently active first. A failure to load goes to error.tsx, never to the empty state. */
export default async function ExplorationsPage() {
  const user = await currentUser();
  const explorations = await getControlPlane().service.allExplorations(user.id);
  const working = explorations.some((exploration) => exploration.activity === "answering" || exploration.activity === "analysing");
  const rows = explorations.map((exploration) =>
    explorationRow(exploration, {
      href: `/projects/${exploration.projectSlug}/explore/${exploration.number}`,
      activity: exploration.activity,
      nextAction: exploration.nextAction,
      projectName: exploration.projectName,
    }),
  );
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <AutoRefresh intervalMs={working ? 5_000 : undefined} />
      <PageHeader eyebrow="Control center" title="Explorations" description="Every conversation with the Explorer, across your projects, latest activity first." />
      <ExplorationList rows={rows} now={requestNow()} emptyHint="Start one from a project's Explore tab." />
    </div>
  );
}
