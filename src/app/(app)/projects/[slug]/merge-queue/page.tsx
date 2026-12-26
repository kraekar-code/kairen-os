import Link from "next/link";
import { coordinateAction } from "@/app/(app)/actions";
import { ActionButton } from "@/components/control/forms";
import { MergePlanList } from "@/components/control/panels";
import { Card, CardHeader, EmptyState, relativeTime, StatusBadge } from "@/components/control/ui";
import { currentUser, loadWorkspace, requestNow } from "../../../data";

export const maxDuration = 300;

/** The Merge Agent's plan: what to integrate, in which order, and why. */
export default async function MergeQueuePage({ params }: PageProps<"/projects/[slug]/merge-queue">) {
  const { slug } = await params;
  const user = await currentUser();
  const { project, mergePlan } = await loadWorkspace(user.id, slug);
  const base = project.repository?.defaultBranch ?? "main";
  const coordinator = mergePlan.coordinator;
  const now = requestNow();

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Coordinator"
          description={
            coordinator
              ? `${coordinator.agentLabel}${coordinator.model ? ` (${coordinator.model})` : ""} orders the queue and plans the release; Kairen's rules keep every merge safe.`
              : "The Coordinator runs on Kairen's rules alone. Give it a model in Settings to let it sequence merges and plan releases."
          }
          action={coordinator ? <ActionButton action={coordinateAction.bind(null, slug)} label="Re-plan now" pendingLabel="Planning…" size="sm" /> : <Link href={`/projects/${slug}/settings`} className="text-xs font-medium text-accent-strong hover:underline">Settings</Link>}
        />
        {coordinator ? (
          <div className="space-y-2 px-5 py-3 text-sm">
            {coordinator.running ? <p className="text-accent-strong">Planning now…</p> : null}
            {coordinator.summary ? (
              <p className="text-foreground">
                {coordinator.summary}
                {coordinator.at ? <span className="ml-2 text-xs text-muted-foreground">{relativeTime(coordinator.at, now)}</span> : null}
              </p>
            ) : !coordinator.running ? (
              <p className="text-muted-foreground">No plan yet: the Coordinator plans as soon as there is something to sequence or release.</p>
            ) : null}
            {coordinator.warnings.length > 0 ? (
              <ul className="space-y-0.5 text-xs text-warning-strong">
                {coordinator.warnings.map((warning) => (
                  <li key={warning}>⚠ {warning}</li>
                ))}
              </ul>
            ) : null}
            {coordinator.error ? <p className="text-xs text-danger-strong">Last attempt failed: {coordinator.error}. Kairen&apos;s rules apply meanwhile.</p> : null}
          </div>
        ) : null}
      </Card>

      <Card>
        <CardHeader
          title="Merge sequence"
          count={mergePlan.steps.length}
          description={
            project.autopilot?.suspended
              ? `Automatic merges are paused: ${project.autopilot.suspended.reason}. Only the head of the sequence can merge, on your click.`
              : project.settings.mergePolicy === "auto"
                ? `The Merge Agent merges into ${base} on its own when the head of the sequence is safe.`
                : `Validated pull requests, in the order that is safe to merge into ${base}. Only the head of the sequence can merge; Autopilot missions merge on their own, the others on your click (change the policy in settings).`
          }
        />
        <MergePlanList plan={mergePlan} slug={slug} interactive baseBranch={base} />
      </Card>

      <Card>
        <CardHeader title="Still in validation" count={mergePlan.upcoming.length} description="Pull requests in QA or review, with the queued ones they overlap — conflicts are visible before they reach the queue." />
        {mergePlan.upcoming.length === 0 ? (
          <EmptyState title="Nothing in validation" />
        ) : (
          <ul className="divide-y divide-surface-border">
            {mergePlan.upcoming.map((entry) => (
              <li key={entry.missionId} className="flex items-center gap-3 px-5 py-3 text-sm">
                <Link href={`/projects/${slug}/missions/${entry.missionNumber}`} className="min-w-0 flex-1 truncate hover:underline">
                  <span className="font-semibold">PR #{entry.prNumber}</span> — {entry.title}
                </Link>
                {entry.overlapsWith.length > 0 ? <span className="text-xs text-warning-strong">overlaps #{entry.overlapsWith.join(", #")}</span> : null}
                <StatusBadge status={entry.status} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
