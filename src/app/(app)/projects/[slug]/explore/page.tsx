import { startExplorationAction } from "@/app/(app)/actions";
import { ExtensionSlot } from "@/extensions/slots";
import { QuestionForm } from "@/components/control/explore";
import { explorationRow } from "@/components/control/exploration-filters";
import { ExplorationList } from "@/components/control/exploration-list";
import { AutoRefresh } from "@/components/control/navigation";
import { veqiFocusHref } from "@/components/control/veqi-focus-href";
import { ButtonLink, Card, EmptyState } from "@/components/control/ui";
import { attachmentsEnabled } from "@/lib/attachments/blob";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser, requestNow } from "../../../data";

export const maxDuration = 300;

/** Conversations with the Explorer: ask what is possible before deciding to build. */
export default async function ExplorePage({ params }: PageProps<"/projects/[slug]/explore">) {
  const { slug } = await params;
  const user = await currentUser();
  const { project, explorations } = await getControlPlane().service.explorations(user.id, slug);
  const now = requestNow();
  const working = explorations.some((exploration) => exploration.activity === "answering" || exploration.activity === "analysing");
  const rows = explorations.map((exploration) =>
    explorationRow(exploration, { href: `/projects/${slug}/explore/${exploration.number}`, activity: exploration.activity, nextAction: exploration.nextAction }),
  );

  return (
    <div className="space-y-6">
      <AutoRefresh intervalMs={working ? 5_000 : undefined} />
      {/* Veqi Focus is taking over from explorations: a live conversation on this project, which ends in a mission. */}
      <div role="note" className="flex flex-col gap-3 rounded-xl border border-accent-soft bg-accent-soft px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-accent-strong">Think it through live with Veqi: it reads the code, searches the web, draws screens and prepares the mission with you.</p>
        <ButtonLink href={veqiFocusHref(`/projects/${project.slug}/explore`, { project: project.slug })} variant="primary" size="sm">
          Open in Veqi Focus
        </ButtonLink>
      </div>
      <Card className="p-5">
        <QuestionForm
          action={startExplorationAction.bind(null, project.slug)}
          label="What would you like to find out?"
          submitLabel="Ask the Explorer"
          attachments={attachmentsEnabled()}
          veqi={{ slug: project.slug, title: project.name }}
        />
      </Card>
      <ExtensionSlot name="explore-launchers" userId={user.id} slug={slug} />
      {explorations.length === 0 ? (
        <Card>
          <EmptyState title="No explorations yet">Ask a question above. When you settle on something, the Explorer drafts the mission for you to review.</EmptyState>
        </Card>
      ) : null}
      {explorations.length ? <ExplorationList rows={rows} now={now} /> : null}
    </div>
  );
}
