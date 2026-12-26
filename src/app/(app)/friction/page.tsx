import type { Metadata } from "next";
import { exploreFrictionLeadAction, keepFrictionLeadAction, runFrictionReviewAction } from "@/app/(app)/actions";
import { ActionButton } from "@/components/control/forms";
import { FrictionReviewPanel } from "@/components/control/friction-review";
import { AutoRefresh } from "@/components/control/navigation";
import { PageHeader } from "@/components/control/ui";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser, requestNow } from "../data";

export const metadata: Metadata = { title: "Friction review — Kairen" };

/** The Product Owner's friction review, launched by the owner: the latest leads. */
export default async function FrictionPage() {
  const user = await currentUser();
  const view = await getControlPlane().service.frictionReview(user.id);
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Product Owner" title="Friction review" description="Where your projects lost time, and what to improve." />
      <FrictionReviewPanel
        {...view}
        now={requestNow()}
        leadActions={(reviewId, index) => (
          <>
            <ActionButton action={exploreFrictionLeadAction.bind(null, reviewId, index)} label="Ouvrir une exploration" pendingLabel="Ouverture…" size="sm" />
            <ActionButton action={keepFrictionLeadAction.bind(null, reviewId, index)} label="Garder en idée" pendingLabel="Enregistrement…" variant="ghost" size="sm" />
          </>
        )}
        launch={<ActionButton action={runFrictionReviewAction} label={view.latest ? "Run the review again" : "Run the review"} pendingLabel="Reviewing…" variant="primary" size="sm" />}
      />
      <AutoRefresh intervalMs={view.running ? 10_000 : undefined} />
    </div>
  );
}
