import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IdeaLabConcepts } from "@/components/control/idea-lab-concepts";
import { ButtonLink, PageHeader } from "@/components/control/ui";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { IDEA_LAB_FLAG, ideaLabEnabled, ideaLabLaunchEnabled, isFeatureBeta } from "@/lib/feature-flags";
import { getIdeaLabStore, getIdeaLabSynthesisStore } from "@/lib/idea-lab/runtime";
import { decideConceptAction, launchConceptAction } from "../../actions";
import { currentUser, requestNow } from "../../data";

export const metadata: Metadata = { title: "Concepts — Idea Lab — Kairen" };

/** The Strategist's concepts, new first, each with Go, Plus tard and Rejeté and the reason they require; a Go concept launches as a project (flag `idea-lab-launch`). */
export default async function IdeaLabConceptsPage() {
  if (!ideaLabEnabled()) notFound();
  const user = await currentUser();
  const [concepts, entries, projects] = await Promise.all([getIdeaLabSynthesisStore().listConcepts(), getIdeaLabStore().listLibrary(), getControlPlane().service.listProjects(user.id)]);
  const sourceLabels = Object.fromEntries(entries.map(({ inspiration, analysis }) => [inspiration.id, analysis?.core_idea || inspiration.sourceUrl]));
  const projectHrefs = Object.fromEntries(projects.map((project) => [project.id, `/projects/${project.slug}`]));
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader
        eyebrow="Idea Lab"
        title="Concepts"
        beta={isFeatureBeta(IDEA_LAB_FLAG)}
        description="What the Strategist proposed from your inspirations, new first. Each decision needs a one-line reason."
        actions={
          <>
            <ButtonLink href="/idea-lab" size="sm">Library</ButtonLink>
            <ButtonLink href="/idea-lab/settings" size="sm">Settings</ButtonLink>
          </>
        }
      />
      <IdeaLabConcepts
        concepts={concepts}
        sourceLabels={sourceLabels}
        decide={(id) => decideConceptAction.bind(null, id)}
        launch={ideaLabLaunchEnabled() ? (id) => launchConceptAction.bind(null, id) : undefined}
        projectHrefs={projectHrefs}
        now={requestNow()}
      />
    </div>
  );
}
