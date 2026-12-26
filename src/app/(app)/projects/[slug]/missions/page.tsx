import { submitRequestAction } from "@/app/(app)/actions";
import { MissionComposer } from "@/components/control/forms";
import { attachmentsEnabled } from "@/lib/attachments/blob";
import { MissionRow } from "@/components/control/panels";
import { Card, CardHeader, EmptyState } from "@/components/control/ui";
import { splitRelations } from "@/lib/control-plane/control-center";
import { sortByLatestRelease } from "@/lib/control-plane/release-order";
import { BOARD_COLUMNS } from "@/lib/control-plane/views";
import { currentUser, loadWorkspace, requestNow } from "../../../data";

export const maxDuration = 300;

const COLLAPSED = new Set(["released", "cancelled"]);

/** The backlog, grouped by where each mission stands. */
export default async function MissionsPage({ params }: PageProps<"/projects/[slug]/missions">) {
  const { slug } = await params;
  const user = await currentUser();
  const { project, missions, releases, usage } = await loadWorkspace(user.id, slug);
  const now = requestNow();
  const relations = splitRelations(missions);
  const ordered = sortByLatestRelease(missions, releases);

  return (
    <div className="space-y-6">
      <Card className="scroll-mt-6 p-5" id="new-mission">
        <MissionComposer action={submitRequestAction.bind(null, project.slug)} attachments={attachmentsEnabled()} track={project.settings.defaultTrack ?? "none"} compact veqi={{ slug: project.slug, title: project.name }} />
      </Card>

      {missions.length === 0 ? (
        <Card>
          <EmptyState title="The backlog is empty">Describe a feature, a bug or an improvement above. Kairen refines it into a mission.</EmptyState>
        </Card>
      ) : (
        BOARD_COLUMNS.map((column) => {
          const entries = ordered.filter((mission) => column.statuses.includes(mission.status));
          if (entries.length === 0) return null;
          const list = (
            <ul className="divide-y divide-surface-border">
              {entries.map((mission) => (
                <MissionRow key={mission.id} mission={mission} slug={slug} now={now} usage={usage.byMission[mission.id]} split={relations.get(mission.id)} />
              ))}
            </ul>
          );
          if (COLLAPSED.has(column.id)) {
            return (
              <Card key={column.id}>
                <details>
                  <summary className="cursor-pointer list-none px-5 py-3.5 text-sm font-semibold text-foreground">
                    {column.label} <span className="ml-1 rounded-full bg-surface-alt px-1.5 text-[11px] text-muted-foreground">{entries.length}</span>
                  </summary>
                  <div className="border-t border-surface-border">{list}</div>
                </details>
              </Card>
            );
          }
          return (
            <Card key={column.id}>
              <CardHeader title={column.label} count={entries.length} />
              {list}
            </Card>
          );
        })
      )}
    </div>
  );
}
