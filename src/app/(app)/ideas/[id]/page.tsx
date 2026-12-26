import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createMissionFromIdeaAction, deleteIdeaAction, launchIdeaAction } from "@/app/(app)/actions";
import { IdeaDetailView } from "@/components/control/control-center";
import { IdeaActions } from "@/components/control/idea-detail";
import { attachmentsEnabled } from "@/lib/attachments/blob";
import { mockupHref } from "@/lib/control-plane/domain/mockups";
import { explorationMockups } from "@/lib/control-plane/explorations";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { NotFoundError, type IdeaDetail } from "@/lib/control-plane/service";
import { currentUser, requestNow } from "../../data";

export const metadata: Metadata = { title: "Idea — Kairen" };

/** One idea: its summary first, the exploration it came from, and launching a mission from it or deleting it. Missing or someone else's: not found. */
export default async function IdeaPage({ params }: PageProps<"/ideas/[id]">) {
  const { id } = await params;
  const user = await currentUser();
  let detail: IdeaDetail;
  try {
    detail = await getControlPlane().service.idea(user.id, id);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const { exploration, idea } = detail;
  // The exploration's mockups the human may tick for the mission, when a Blob store can hold them.
  const mockups =
    exploration && attachmentsEnabled()
      ? explorationMockups(exploration).map((mockup) => ({ id: mockup.id, title: mockup.title, width: mockup.width, height: mockup.height, href: mockupHref(idea.projectSlug, exploration.number, mockup.id) }))
      : [];
  const commands = { launch: launchIdeaAction.bind(null, id), remove: deleteIdeaAction.bind(null, id), createMission: createMissionFromIdeaAction };
  return (
    <IdeaDetailView
      detail={detail}
      now={requestNow()}
      actions={(content) => (
        <IdeaActions idea={detail.idea} draft={detail.draft} mockups={mockups} commands={commands}>
          {content}
        </IdeaActions>
      )}
    />
  );
}
