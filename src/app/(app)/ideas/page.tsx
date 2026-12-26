import type { Metadata } from "next";
import { createMissionFromIdeaAction } from "@/app/(app)/actions";
import { IdeaList } from "@/components/control/control-center";
import { Card, CardHeader, PageHeader } from "@/components/control/ui";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser, requestNow } from "../data";

export const metadata: Metadata = { title: "Ideas — Kairen" };

/** Every idea saved from an exploration, across the projects, newest first. A failure to load goes to error.tsx, never to the empty state. */
export default async function IdeasPage() {
  const user = await currentUser();
  const [ideas, projects] = await Promise.all([getControlPlane().service.ideas(user.id), getControlPlane().service.listProjects(user.id)]);
  const active = projects.find((project) => project.status !== "archived");
  const exploreHref = active ? `/projects/${active.slug}/explore` : "/projects";
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Control center" title="Ideas" description="Explorations saved for later." />
      <Card>
        <CardHeader title="Saved ideas" count={ideas.length} description="Newest first. Each one keeps the exploration it came from." />
        <IdeaList ideas={ideas} now={requestNow()} exploreHref={exploreHref} createMission={createMissionFromIdeaAction} />
      </Card>
    </div>
  );
}
