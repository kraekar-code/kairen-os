import { exploreCoachActionAction, keepCoachActionAction, runBusinessCoachAction } from "@/app/(app)/actions";
import { BusinessCoachPanel } from "@/components/control/business-coach";
import { ActionButton } from "@/components/control/forms";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser, requestNow } from "../../../data";

/** The Business Coach, launched by the owner: the latest run's actions, ranked by estimated revenue impact. */
export default async function CoachPage({ params }: PageProps<"/projects/[slug]/coach">) {
  const { slug } = await params;
  const user = await currentUser();
  const { project, latest, seat } = await getControlPlane().service.businessCoach(user.id, slug);

  return (
    <BusinessCoachPanel
      latest={latest}
      seat={seat}
      now={requestNow()}
      launch={
        <ActionButton
          action={runBusinessCoachAction.bind(null, project.slug)}
          label={latest ? "Run the coach again" : "Run the coach"}
          pendingLabel="Coaching…"
          variant="primary"
          size="sm"
        />
      }
      ctas={(run, action) => (
        <>
          <ActionButton action={exploreCoachActionAction.bind(null, project.slug, run.id, action.rank)} label="Open an exploration" pendingLabel="Opening…" size="sm" />
          <ActionButton action={keepCoachActionAction.bind(null, project.slug, run.id, action.rank)} label="Keep as idea" pendingLabel="Keeping…" variant="ghost" size="sm" />
        </>
      )}
    />
  );
}
