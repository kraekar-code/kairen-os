import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IdeaLabDetailView } from "@/components/control/idea-lab-detail";
import { IDEA_LAB_FLAG, ideaLabEnabled, isFeatureBeta } from "@/lib/feature-flags";
import { getIdeaLabStore } from "@/lib/idea-lab/runtime";
import { currentUser, requestNow } from "../../data";

export const metadata: Metadata = { title: "Inspiration — Idea Lab — Kairen" };

/** One inspiration with its analysis and the original post. Unknown id: not found. */
export default async function InspirationPage({ params }: PageProps<"/idea-lab/[id]">) {
  if (!ideaLabEnabled()) notFound();
  const { id } = await params;
  await currentUser();
  const entry = await getIdeaLabStore().getLibraryEntry(id);
  if (!entry) notFound();
  return <IdeaLabDetailView beta={isFeatureBeta(IDEA_LAB_FLAG)} entry={entry} now={requestNow()} />;
}
