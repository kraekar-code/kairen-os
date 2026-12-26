import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IdeaLabLibrary } from "@/components/control/idea-lab";
import { ButtonLink, PageHeader } from "@/components/control/ui";
import { IDEA_LAB_FLAG, ideaLabEnabled, ideaLabLaunchEnabled, isFeatureBeta } from "@/lib/feature-flags";
import { getIdeaLabStore } from "@/lib/idea-lab/runtime";
import { semanticIdeaLabSearchAction } from "../actions";
import { currentUser, requestNow } from "../data";

export const metadata: Metadata = { title: "Idea Lab — Kairen" };

/** Every inspiration shared with the Idea Lab bot, newest first, with its analysis. A failure to load goes to error.tsx, never to the empty state. */
export default async function IdeaLabPage() {
  if (!ideaLabEnabled()) notFound();
  await currentUser();
  const entries = await getIdeaLabStore().listLibrary();
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader
        eyebrow="Control center"
        title="Idea Lab"
        beta={isFeatureBeta(IDEA_LAB_FLAG)}
        description="The AI videos you shared from Instagram, newest first, with what the Analyst found in each."
        actions={
          <>
            <ButtonLink href="/idea-lab/concepts" size="sm">Concepts</ButtonLink>
            <ButtonLink href="/idea-lab/settings" size="sm">Settings</ButtonLink>
          </>
        }
      />
      <IdeaLabLibrary entries={entries} now={requestNow()} semanticSearch={ideaLabLaunchEnabled() ? semanticIdeaLabSearchAction : undefined} />
    </div>
  );
}
