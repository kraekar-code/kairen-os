import { unstable_rethrow } from "next/navigation";
import { approveReleaseAction, moveMissionToDeliverableAction, renameDeliverableAction, setDeliverableReleaseFlagAction, planIntoReleaseAction, prepareReleaseAction, publishMajorReleaseAction, regenerateNotesAction } from "@/app/(app)/actions";
import { bumpVersion, fitReleaseNotes, releaseFlagPlan } from "@/lib/control-plane/domain/release";
import { ActionButton } from "@/components/control/forms";
import { NextPatchRelease } from "@/components/control/control-center";
import { DeliverableList } from "@/components/control/deliverables";
import { ExtensionSlot } from "@/extensions/slots";
import { NextReleaseEmpty, NextReleaseError, NextReleasePanel } from "@/components/control/next-release";
import { MergedBehindFlags } from "@/components/control/release-flag-field";
import { ReleaseHistory } from "@/components/control/release-history";
import { releaseTitle } from "@/components/control/release-history-model";
import { relativeTime, StatusBadge } from "@/components/control/ui";
import { isIntegrated, isTerminal } from "@/lib/control-plane/domain/mission-machine";
import { modernLightTechEnabled } from "@/lib/feature-flags";
import { patchReleaseCadenceOf } from "@/lib/control-plane/domain/types";
import { nextPatchRelease, nextPatchReleaseLabel, patchWindowSince } from "@/lib/control-plane/release-cadence";
import { featureFlagEnabled } from "@/lib/control-plane/runtime";
import { currentUser, loadDeliverables, loadUnreleasedCommits, loadWorkspace, requestNow } from "../../../data";

export const maxDuration = 300;

/**
 * What is merged and what ships next. Production deploys when a mission merges
 * (behind a production branch, QA does, and approving the release deploys
 * production); a release tags and records what shipped. Under the automatic release policy
 * (or for Autopilot missions) Kairen publishes it on its own; a major is always
 * the human's.
 */
export default async function ReleasesPage({ params }: PageProps<"/projects/[slug]/releases">) {
  const { slug } = await params;
  const user = await currentUser();
  const { project, missions, releases, nextRelease: next, readiness } = await loadWorkspace(user.id, slug);
  // The rest of the release data: when it fails to load, the Next Release panel says so and shows nothing partial.
  let releaseData: { deliverables: Awaited<ReturnType<typeof loadDeliverables>>; unreleased: Awaited<ReturnType<typeof loadUnreleasedCommits>> | undefined } | undefined;
  let releaseError: string | undefined;
  try {
    const deliverables = await loadDeliverables(user.id, slug);
    // No mission yet, but commits on the default branch production lacks (a flag toggled from Flags): a patch ships them.
    const unreleased = next && (readiness?.total ?? 0) === 0 && project.settings.productionBranch ? await loadUnreleasedCommits(user.id, slug) : undefined;
    releaseData = { deliverables, unreleased };
  } catch (error) {
    unstable_rethrow(error);
    releaseError = error instanceof Error && error.message ? error.message : "the release data is unavailable.";
  }
  const deliverables = releaseData?.deliverables;
  const unreleased = releaseData?.unreleased;
  const now = requestNow();
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  // Missions of a flagged deliverable that is not complete ship dark: listed apart, under their flag. The same plan
  // decides the notes Kairen stores and publishes, so the Included list and the notes always agree.
  const plan = next && deliverables ? releaseFlagPlan(next, missions, deliverables, releases) : undefined;
  const dark = plan?.dark ?? [];
  const included = plan?.published ?? [];
  const notes = next?.notes && plan ? fitReleaseNotes(next.notes, plan) : undefined;
  const plannable = next ? missions.filter((mission) => !next.missionIds.includes(mission.id) && !isTerminal(mission.status) && mission.status !== "ready_for_release") : [];
  const past = releases.filter((release) => release.status === "released");
  const commits = unreleased?.commits ?? [];
  const patchVersion = bumpVersion(project.currentVersion, "patch");
  const majorVersion = bumpVersion(project.currentVersion, "major");
  // Behind the "patch-release-cadence" flag, like the cadence the orchestrator follows: on "daily" or "weekly", when the next patch goes out.
  const shipped = next ? next.missionIds.flatMap((id) => byId.get(id) ?? []) : [];
  const patchSince = patchWindowSince(past.flatMap((release) => release.releasedAt ?? []), shipped);
  const cadenceOn = featureFlagEnabled("patch-release-cadence");
  const nextPatch = cadenceOn ? nextPatchReleaseLabel(new Date(now), patchSince, patchReleaseCadenceOf(project)) : undefined;
  const nextPatchAt = cadenceOn ? nextPatchRelease(new Date(now), patchSince, patchReleaseCadenceOf(project)) : undefined;

  return (
    <div className="min-w-0 space-y-6">
      {releaseError ? (
        <NextReleaseError message={releaseError} />
      ) : next ? (
        <NextReleasePanel
          slug={slug}
          version={next.version}
          status={next.status}
          summary={next.plan?.summary || undefined}
          policyNote={next.status !== "ready" && project.settings.releasePolicy === "auto" ? "Published automatically as soon as what it ships is merged: a patch, or a minor when a feature is complete." : undefined}
          targetDate={nextPatchAt ? `${nextPatchAt.toISOString().slice(0, 16).replace("T", " ")} UTC` : undefined}
          missions={included.map((mission) => ({ id: mission.id, number: mission.number, title: mission.title, status: mission.status, integrated: isIntegrated(mission.status) }))}
          commits={commits}
          branches={unreleased ? { defaultBranch: unreleased.defaultBranch, productionBranch: unreleased.productionBranch } : undefined}
          blockers={readiness?.blockers.map((blocker) => blocker.message) ?? []}
          readiness={readiness ? { ready: readiness.ready, total: readiness.total } : undefined}
          notes={notes}
          canPublish={Boolean(readiness?.canApprove) || commits.length > 0}
          publishVersion={commits.length > 0 ? patchVersion : next.version}
          publishConfirm={`Publish v${commits.length > 0 ? patchVersion : next.version}?${project.repository ? project.settings.productionBranch ? ` Kairen tags it, publishes the GitHub release and moves ${project.settings.productionBranch} to it: production deploys what QA runs.` : " Kairen tags it and publishes the GitHub release; production already runs what is merged." : ""}`}
          majorVersion={majorVersion}
          majorConfirm={`Publish v${majorVersion} now, as a major release?${project.repository ? " Kairen tags it and publishes the GitHub release." : ""}`}
          majorDisabled={(readiness?.blockers.length ?? 0) > 0}
          actions={{
            prepare: prepareReleaseAction.bind(null, slug),
            generateNotes: regenerateNotesAction.bind(null, slug, next.id),
            publish: approveReleaseAction.bind(null, slug, next.id),
            publishMajor: publishMajorReleaseAction.bind(null, slug),
          }}
        >
          {dark.length > 0 ? (
            <div className="border-t border-surface-border px-5 pb-4">
              <MergedBehindFlags slug={slug} groups={dark.map((group) => ({ flag: group.flag, deliverableName: group.deliverableName, missions: group.missions.map(({ id, number, title }) => ({ id, number, title })) }))} />
            </div>
          ) : null}
          {next.plan ? (
            <details className="border-t border-surface-border px-5 py-3 text-sm">
              <summary className="cursor-pointer text-xs font-medium text-accent-strong">Coordinator&apos;s release plan</summary>
              <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Version</dt>
                  <dd className="mt-0.5">
                    v{next.version} — {next.plan.bump}
                    {next.plan.bumpReason ? <span className="text-muted-foreground">: {next.plan.bumpReason}</span> : null}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-muted-foreground">Timing</dt>
                  <dd className="mt-0.5">
                    {next.plan.cutNow ? "Proposed for approval as soon as everything included is merged" : "Waits until no other work is in flight"}
                    {next.plan.waitFor.length > 0 ? (
                      <span className="text-muted-foreground">
                        {" "}
                        · waits for{" "}
                        {next.plan.waitFor
                          .map((id) => byId.get(id))
                          .filter((mission) => mission !== undefined)
                          .map((mission) => `#${mission.number}`)
                          .join(", ")}
                      </span>
                    ) : null}
                  </dd>
                </div>
                {next.plan.risks.length > 0 ? (
                  <div>
                    <dt className="text-xs font-medium text-muted-foreground">Risks</dt>
                    <dd>
                      <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-xs leading-5">
                        {next.plan.risks.map((risk) => (
                          <li key={risk}>{risk}</li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                ) : null}
                {next.plan.checklist.length > 0 ? (
                  <div>
                    <dt className="text-xs font-medium text-muted-foreground">Verify after release</dt>
                    <dd>
                      <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-xs leading-5">
                        {next.plan.checklist.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                ) : null}
                {next.plan.rollback ? (
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-medium text-muted-foreground">Rollback</dt>
                    <dd className="mt-0.5 text-xs leading-5">{next.plan.rollback}</dd>
                  </div>
                ) : null}
              </dl>
              <p className="mt-3 text-[11px] text-muted-foreground">Planned {relativeTime(next.plan.at, now)}. Production still needs your approval.</p>
            </details>
          ) : null}
          {plannable.length > 0 ? (
            <details className="border-t border-surface-border px-5 py-3">
              <summary className="cursor-pointer text-xs font-medium text-accent-strong">Plan more missions into v{next.version}</summary>
              <ul className="mt-2 space-y-1.5">
                {plannable.map((mission) => (
                  <li key={mission.id} className="flex items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1 truncate">
                      #{mission.number} {mission.title}
                    </span>
                    <StatusBadge status={mission.status} />
                    <ActionButton action={planIntoReleaseAction.bind(null, slug, next.id, mission.id, true)} label="Add" size="sm" />
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </NextReleasePanel>
      ) : (
        <>
          <NextPatchRelease label={nextPatch} />
          <NextReleaseEmpty prepare={prepareReleaseAction.bind(null, slug)} />
        </>
      )}

      {deliverables ? (
        <DeliverableList slug={slug} deliverables={deliverables} missions={missions} renameAction={renameDeliverableAction.bind(null, slug)} moveAction={moveMissionToDeliverableAction.bind(null, slug)} releaseFlagAction={setDeliverableReleaseFlagAction.bind(null, slug)} modern={modernLightTechEnabled()} />
      ) : null}

      <ExtensionSlot name="release-sync" userId={user.id} slug={slug} />

      <ReleaseHistory
        slug={slug}
        now={now}
        error={releaseError}
        emptyTitle={`Nothing released through Kairen yet — v${project.currentVersion} is in production`}
        releases={past.map((release) => ({
          id: release.id,
          version: release.version,
          title: releaseTitle(release.plan?.summary, release.notes),
          releasedAt: release.releasedAt,
          notes: release.notes,
          githubUrl: release.githubUrl,
          missions: release.missionIds.flatMap((id) => {
            const mission = byId.get(id);
            return mission ? [{ number: mission.number, title: mission.title }] : [];
          }),
        }))}
      />
    </div>
  );
}
