import { deploymentEnvironment } from "@/lib/accounts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ClaudeCodeHandoff } from "@/components/control/claude-code-handoff";
import { DiagnoseButton } from "@/components/control/diagnose-button";
import { canDiagnose } from "@/lib/control-plane/blocker-dossier";
import { UnblockPlanCard } from "@/components/control/unblock-plan-card";
import { ProvideInstruction } from "@/components/control/provide-instruction";
import { attachmentsEnabled } from "@/lib/attachments/blob";
import { canProvideInstruction, instructionThreadItems } from "@/lib/control-plane/domain/instruction-thread";
import { applyUnblockPlanAction, cancelMissionAction, diagnoseBlockerAction, draftUnblockFollowUpAction,executeMergeAction, pauseMissionAction, planIntoReleaseAction, recordMergedPullRequestAction, resumeMissionAction, saveMissionDescriptionAction, setMissionModeAction, setWorkflowChangesAction, unblockDevelopmentAction } from "@/app/(app)/actions";
import { MissionDescription, MissionDetailLayout, MissionHeading, MissionProgress, MissionRelationships, missionStageIndex } from "@/components/control/control-center";
import { ActionButton } from "@/components/control/forms";
import { DevelopmentHealthChip, DevelopmentNow, DevelopmentUnblock } from "@/components/control/development";
import { MergedElsewhere } from "@/components/control/merged-elsewhere";
import { MissionModeSwitch } from "@/components/control/mission-mode-switch";
import { marathonPaths } from "@/lib/control-plane/domain/marathon";
import { MissionNotices } from "@/components/control/mission-notices";
import { CHECKS, missionOutcomes } from "@/components/control/outcomes";
import { DecisionCard, Timeline } from "@/components/control/panels";
import { PausedMissionPanel } from "@/components/control/paused-mission";
import { RoleMentionAvatar } from "@/components/control/role-avatar";
import { MissionCostCard, RoundUsageTable, SpentChip } from "@/components/control/usage";
import { ACTOR_LABEL, Card, CardHeader, cx, ExternalLink, PriorityTag, relativeTime, StatusBadge, TypeTag, WorkingDot } from "@/components/control/ui";
import { mergesAutomatically, missionMode } from "@/lib/control-plane/autopilot";
import { handoffLinks } from "@/lib/control-plane/claude-code-handoff";
import { canPause, developerRunInFlight, isInDevelopment, isTerminal } from "@/lib/control-plane/domain/mission-machine";
import { MISSION_DESCRIPTION_MAX_CHARS, type Mission } from "@/lib/control-plane/domain/types";
import { missionNotices } from "@/lib/control-plane/mission-notices";
import { NotFoundError, type MissionView } from "@/lib/control-plane/service";
import { getControlPlane, missionPageUrlFromEnv } from "@/lib/control-plane/runtime";
import { currentUser, requestNow } from "../../../../data";

export const maxDuration = 300;

function Section({ title, description, children, action }: { title: string; description?: React.ReactNode; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} description={description} action={action} />
      {children}
    </Card>
  );
}

function RelatedGroup({ title, hint, warning, children }: { title: string; hint: string; warning?: boolean; children: React.ReactNode }) {
  return (
    <div className={cx(warning && "rounded-lg bg-warning-soft/60 px-3 py-2")}>
      <h3 className={cx("text-[11px] font-semibold uppercase tracking-wide", warning ? "text-warning-strong" : "text-muted-foreground")}>{title}</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      <ul className="mt-1.5 space-y-1">{children}</ul>
    </div>
  );
}

function RelatedRow({ mission, slug, note, current }: { mission: Mission; slug: string; note?: string; current?: boolean }) {
  return (
    <li className="flex items-center justify-between gap-2">
      <span className="min-w-0 truncate">
        {current ? (
          <span className="font-semibold">
            #{mission.number} {mission.title} <span className="font-normal text-muted-foreground">(this mission)</span>
          </span>
        ) : (
          <Link href={`/projects/${slug}/missions/${mission.number}`} className="hover:underline">
            #{mission.number} {mission.title}
          </Link>
        )}
        {note ? <span className="block text-xs text-muted-foreground">{note}</span> : null}
      </span>
      <StatusBadge status={mission.status} />
    </li>
  );
}

/**
 * The missions this one is related to, by kind of relation: the parts of the
 * same split, the missions it waits for or that wait for it, and the ones that
 * only change the same files. Kairen decides the order; nothing here is edited.
 */
function RelatedMissions({ view, slug }: { view: MissionView; slug: string }) {
  const { mission } = view;
  const inSplit = new Set(view.splitParts.map((part) => part.id));
  const waitsFor = view.dependencies.filter((other) => !inSplit.has(other.id));
  const waitedBy = view.dependents.filter((other) => !inSplit.has(other.id));
  const splitNote = (part: Mission) => {
    const after = part.dependsOn.filter((id) => inSplit.has(id)).map((id) => `#${view.splitParts.find((other) => other.id === id)!.number}`);
    return after.length ? `after ${after.join(", ")}` : "can start first";
  };
  if (view.splitParts.length === 0 && waitsFor.length === 0 && waitedBy.length === 0 && view.overlaps.length === 0) {
    return <p className="px-5 py-4 text-xs text-muted-foreground">Linked to no other mission, and no other mission is changing the same files.</p>;
  }
  return (
    <div className="space-y-4 px-5 py-4 text-sm">
      {view.splitParts.length > 0 ? (
        <RelatedGroup
          title={mission.splitFrom ? `Split from #${mission.splitFrom.number}` : "Split into"}
          hint="The Product Owner split one request into these parts; each one waits for the parts it builds on."
        >
          {view.splitParts.map((part) => (
            <RelatedRow key={part.id} mission={part} slug={slug} note={splitNote(part)} current={part.id === mission.id} />
          ))}
        </RelatedGroup>
      ) : null}
      {waitsFor.length > 0 ? (
        <RelatedGroup title="Waits for" hint="This mission starts only once these are merged.">
          {waitsFor.map((other) => (
            <RelatedRow key={other.id} mission={other} slug={slug} />
          ))}
        </RelatedGroup>
      ) : null}
      {waitedBy.length > 0 ? (
        <RelatedGroup title="Needed by" hint="These start only once this mission is merged.">
          {waitedBy.map((other) => (
            <RelatedRow key={other.id} mission={other} slug={slug} />
          ))}
        </RelatedGroup>
      ) : null}
      {view.overlaps.length > 0 ? (
        <RelatedGroup warning title="Same files" hint="Not linked, but changing the same files: Kairen does not start one while the other is in development.">
          {view.overlaps.map(({ mission: other, areas }) => (
            <RelatedRow key={other.id} mission={other} slug={slug} note={`${areas.slice(0, 2).join(", ")}${areas.length > 2 ? ` and ${areas.length - 2} more` : ""}`} />
          ))}
        </RelatedGroup>
      ) : null}
    </div>
  );
}

export default async function MissionPage({ params }: PageProps<"/projects/[slug]/missions/[number]">) {
  const { slug, number: raw } = await params;
  const user = await currentUser();
  let view: MissionView;
  try {
    view = await getControlPlane().service.missionView(user.id, slug, Number.parseInt(raw, 10));
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const { mission, project } = view;
  const now = requestNow();
  const openDecisions = view.decisions.filter((decision) => decision.status === "open");
  const instructionItems = instructionThreadItems(mission);
  const pr = mission.pullRequest;
  // In development (or blocked there) with no pull request Kairen follows: its work may have been merged through another one.
  const mergedElsewhere =
    Boolean(project.repository) && !(pr && !pr.simulated) && (isInDevelopment(mission.status) || (mission.status === "blocked" && !!mission.blocker && isInDevelopment(mission.blocker.resumeStatus)));
  const detail = mission.blocker?.message ?? mission.waiting?.message;
  const agentLabel = (agentId: string) => view.team.find((seat) => seat.agent?.id === agentId)?.agent?.label ?? agentId;
  const developerLabel = view.team.find((seat) => seat.role === "developer")?.agent?.label ?? "The developer";
  const development = view.development;
  // Hands the mission to a Claude Code session the owner drives; only for a project on GitHub.
  const handoff =
    project.repository && !isTerminal(mission.status)
      ? <ClaudeCodeHandoff repository={`${project.repository.owner}/${project.repository.name}`} links={handoffLinks({ mission, repository: project.repository, missionUrl: missionPageUrlFromEnv(deploymentEnvironment(), slug, mission.number) })} />
      : null;

  // What an opened step shows first: the live state of the work in progress. The
  // development agent's is in its own panel right below the timeline instead (`now`).
  const extras: Record<string, React.ReactNode> = {};
  const live =
    development && mission.dispatch ? (
      <DevelopmentNow
        observation={development}
        progress={view.progress}
        agentLabel={developerLabel}
        now={now}
        correction={mission.dispatch.round > 0 && pr ? { round: mission.dispatch.round, pullRequest: pr.number } : undefined}
      >
        {mission.status === "in_progress" ? (
          <DevelopmentUnblock
            dispatch={mission.dispatch}
            observation={development}
            agentLabel={developerLabel}
            hasPullRequest={Boolean(pr && !pr.simulated)}
            now={now}
            handOver={unblockDevelopmentAction.bind(null, slug, mission.number, "hand_over", mission.dispatch.at)}
            openPullRequest={unblockDevelopmentAction.bind(null, slug, mission.number, "open_pull_request")}
          />
        ) : null}
      </DevelopmentNow>
    ) : undefined;
  if (live) extras.developed = <p className="text-xs text-muted-foreground"><a href="#now" className="font-medium text-accent-strong hover:underline">What {developerLabel} is doing right now ↓</a></p>;
  else if (mission.track === "pair" && ["in_progress", "testing", "ready_to_merge"].includes(mission.status))
    extras.developed = (
      <div className="rounded-lg border border-accent/30 bg-accent-soft/40 p-3 text-sm">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-accent-strong">Pair — yours to build</p>
        {mission.issue && project.repository ? (
          <p className="mt-1 text-lg font-semibold text-foreground">
            <ExternalLink href={mission.issue.url}>
              {project.repository.owner}/{project.repository.name} #{mission.issue.number}
            </ExternalLink>
          </p>
        ) : (
          <p className="mt-1 text-muted-foreground">No GitHub issue: connect the project to a repository to build it in Pair.</p>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          Open a new session in <ExternalLink href="https://claude.ai/code">Claude Code</ExternalLink> on this repository and give it the issue number. The issue says how to open the pull request so that Kairen attaches it; CI validates it and you merge it on GitHub.
        </p>
        {mission.waiting?.message ? <p className="mt-2 text-xs font-medium text-foreground">{mission.waiting.message}</p> : null}
      </div>
    );
  else if (mission.status === "in_progress" && mission.dispatch?.mode === "external")
    extras.developed = (
      <p className="text-xs text-muted-foreground">
        Handed to {developerLabel} {relativeTime(mission.dispatch.at, now)}
        {mission.dispatch.externalUrl ? (
          <>
            {" — "}
            <ExternalLink href={mission.dispatch.externalUrl}>see the hand-over ↗</ExternalLink>
          </>
        ) : null}
        . Kairen cannot read this repository&apos;s activity, so it only learns about the work when the pull request appears.
      </p>
    );
  const outcomes = missionOutcomes(view, now, agentLabel, developerLabel);
  const notices = missionNotices({ mission, project, developerLabel, mergeQueue: view.mergeQueue, release: view.release });
  // First in the queue on a manual merge policy: the merge waits for this click, here as in the merge queue.
  const mergeStep = !mergesAutomatically(project, mission) && view.mergeQueue?.step?.position === 1 ? view.mergeQueue.step : undefined;
  const mergeButton =
    mergeStep && pr ? (
      <ActionButton
        action={executeMergeAction.bind(null, slug, mission.id)}
        label={mergeStep.kind === "merge" ? "Merge" : "Update branch"}
        pendingLabel={mergeStep.kind === "merge" ? "Merging…" : "Updating…"}
        variant="primary"
        size="sm"
        confirm={mergeStep.kind === "merge" && !pr.simulated ? `Merge PR #${pr.number} into the main branch?` : undefined}
      />
    ) : undefined;

  const header = (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
            <span>
              <Link href={`/projects/${slug}/missions`} className="hover:text-foreground">
                Missions
              </Link>{" "}
              / Mission #{mission.number}
              {mission.exploration ? (
                <>
                  {" · Origin: "}
                  <Link href={`/projects/${slug}/explore/${mission.exploration.number}`} className="hover:text-foreground">
                    Exploration #{mission.exploration.number}
                  </Link>
                </>
              ) : null}
            </span>
            <span aria-hidden="true">·</span>
            <TypeTag type={mission.type} />
            <PriorityTag priority={mission.priority} hideNormal={false} />
          </p>
          <MissionHeading title={mission.title} />
        </div>
        {!isTerminal(mission.status) ? (
          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            {handoff}
            {canPause(mission) && !mission.pause ? (
              <ActionButton
                action={pauseMissionAction.bind(null, slug, mission.number)}
                label="Pause"
                pendingLabel="Pausing…"
                size="sm"
                confirm={mission.activeRun || developerRunInFlight(mission) ? "An agent is working on this mission: its run ends on its own, and no new work starts until you resume. Pause it?" : undefined}
              />
            ) : null}
            {mission.marathon ? null : <MissionModeSwitch action={setMissionModeAction.bind(null, slug, mission.number)} mode={missionMode(mission)} />}
            <details className="relative">
              <summary aria-label="More mission actions" title="More actions" className="flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-md border border-surface-border text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                <span aria-hidden="true">⋯</span>
              </summary>
              <div className="absolute right-0 z-20 mt-1 rounded-lg border border-surface-border bg-surface p-2 shadow-lg">
                <ActionButton
                  action={cancelMissionAction.bind(null, slug, mission.number)}
                  label="Cancel mission"
                  pendingLabel="Cancelling…"
                  variant="danger"
                  size="sm"
                  confirm={`Cancel Mission #${mission.number}? Its GitHub issue will be closed.`}
                />
              </div>
            </details>
          </div>
        ) : null}
      </div>
      <MissionProgress status={mission.status} detail={detail} />
      <div className="flex flex-wrap items-center gap-2.5">
        <StatusBadge status={mission.status} />
        {mission.pause ? <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-semibold text-warning-strong">Paused</span> : null}
        {mission.track === "pair" ? (
          <span className="rounded-full bg-surface-alt px-2 py-0.5 text-[11px] font-semibold text-foreground" title="You build it in your own Claude Code session from its GitHub issue; Kairen attaches the pull request and waits for its CI.">
            Pair
          </span>
        ) : null}
        {mission.track === "autopilot" ? (
          <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent-strong" title="The agents take it all the way: Kairen answers their questions, merges it and releases it on its own.">
            Autopilot
          </span>
        ) : null}
        {mission.marathon ? (
          <span
            className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent-strong"
            title={`Built from its brief (${marathonPaths(mission.number).brief}) by long runs on its own branch: up to ${mission.marathon.settings.maxTurns} turns a run${mission.marathon.settings.model ? ` on ${mission.marathon.settings.model}` : ""}, ${mission.marathon.settings.continuations} continuations. CI validates it.`}
          >
            Marathon · continuation {mission.marathon.continuationsUsed}/{mission.marathon.settings.continuations}
          </span>
        ) : null}
        {mission.activeRun ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-accent-strong">
            <WorkingDot /> <RoleMentionAvatar role={mission.activeRun.role} /> {ACTOR_LABEL[mission.activeRun.role]} working
          </span>
        ) : development ? (
          <a href="#now" className="hover:underline">
            <DevelopmentHealthChip observation={development} agentLabel={developerLabel} now={now} />
          </a>
        ) : null}
        {detail && missionStageIndex(mission.status) < 0 ? <span className={cx("text-xs", mission.status === "blocked" ? "text-danger-strong" : "text-warning-strong")}>{detail}</span> : null}
        {view.usage.total.calls ? (
          <span className="text-xs text-muted-foreground">
            <SpentChip usage={view.usage.total} />
          </span>
        ) : null}
      </div>
      {mission.pause && !isTerminal(mission.status) ? (
        <PausedMissionPanel
          mission={{ ...mission, pause: mission.pause }}
          saveAction={saveMissionDescriptionAction.bind(null, slug, mission.number)}
          resumeAction={resumeMissionAction.bind(null, slug, mission.number)}
          maxLength={MISSION_DESCRIPTION_MAX_CHARS}
          running={Boolean(mission.activeRun) || developerRunInFlight(mission)}
          now={now}
        />
      ) : null}
      <MissionDescription summary={mission.spec?.summary} request={mission.request} />
    </div>
  );

  const github = (
    <Section title="GitHub">
      <dl className="space-y-2 px-5 py-4 text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Issue</dt>
          <dd>{mission.issue ? <ExternalLink href={mission.issue.url}>#{mission.issue.number}</ExternalLink> : <span className="text-muted-foreground">—</span>}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Branch</dt>
          <dd className="min-w-0 truncate font-mono text-xs">{pr?.branch ?? mission.branch ?? "—"}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Pull request</dt>
          <dd className="text-right">
            {pr ? (
              <>
                {pr.simulated || !pr.url ? <span className="font-medium">#{pr.number} (simulated)</span> : <ExternalLink href={pr.url}>#{pr.number}</ExternalLink>}
                <span className="block text-xs text-muted-foreground">
                  {pr.state}
                  {pr.state === "open" ? (
                    <>
                      {" · "}
                      <span className={CHECKS[pr.checks].style}>{CHECKS[pr.checks].label}</span>
                      {pr.mergeable === false ? <span className="text-danger-strong"> · conflicts</span> : null}
                      {pr.behind ? " · behind" : ""}
                    </>
                  ) : null}
                </span>
              </>
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </dd>
        </div>
        {mergedElsewhere ? (
          <div>
            <MergedElsewhere action={recordMergedPullRequestAction.bind(null, slug, mission.number)} missionNumber={mission.number} />
          </div>
        ) : null}
        {pr && pr.files.length > 0 ? (
          <div>
            <dt className="text-muted-foreground">Files ({pr.files.length})</dt>
            <dd className="mt-1 max-h-32 space-y-0.5 overflow-y-auto">
              {pr.files.map((file) => (
                <p key={file} className="truncate font-mono text-[11px] text-foreground">
                  {file}
                </p>
              ))}
            </dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-3" data-field="workflow-changes">
          <dt className="text-muted-foreground">Workflow changes</dt>
          <dd className="flex flex-col items-end gap-1 text-right">
            <span className={mission.allowWorkflowChanges ? "text-warning-strong" : "text-muted-foreground"}>{mission.allowWorkflowChanges ? "Allowed by you" : "Refused"}</span>
            {!isTerminal(mission.status) ? (
              <ActionButton
                action={setWorkflowChangesAction.bind(null, slug, mission.number, !mission.allowWorkflowChanges)}
                label={mission.allowWorkflowChanges ? "Refuse" : "Allow"}
                pendingLabel="Saving…"
                size="sm"
                confirm={
                  mission.allowWorkflowChanges
                    ? undefined
                    : `Let Mission #${mission.number} change workflows? Kairen's runner will push its changes under .github/workflows/ (and, on the runner repository, .github/ and scripts/runner/); a pushed workflow runs with the repository's secrets before any review.`
                }
              />
            ) : null}
          </dd>
        </div>
        {mission.dispatch?.externalUrl ? (
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Handed to agent</dt>
            <dd>
              <ExternalLink href={mission.dispatch.externalUrl}>{relativeTime(mission.dispatch.at, now)}</ExternalLink>
            </dd>
          </div>
        ) : null}
      </dl>
    </Section>
  );

  const release = (
    <Section title="Release">
      <div className="px-5 py-4 text-sm">
        {view.release ? (
          <p>
            Included in{" "}
            <Link href={`/projects/${slug}/releases`} className="font-semibold hover:underline">
              v{view.release.version}
            </Link>{" "}
            <span className="text-muted-foreground">({view.release.status})</span>
          </p>
        ) : (
          <p className="text-muted-foreground">Joins the next release when it merges.</p>
        )}
        {!isTerminal(mission.status) && mission.status !== "ready_for_release" && view.openReleases[0] ? (
          <div className="mt-2">
            {view.release?.id === view.openReleases[0].id ? (
              <ActionButton action={planIntoReleaseAction.bind(null, slug, view.openReleases[0].id, mission.id, false)} label={`Remove from v${view.openReleases[0].version}`} size="sm" />
            ) : (
              <ActionButton action={planIntoReleaseAction.bind(null, slug, view.openReleases[0].id, mission.id, true)} label={`Plan into v${view.openReleases[0].version}`} size="sm" />
            )}
          </div>
        ) : null}
      </div>
    </Section>
  );

  return (
    <MissionDetailLayout
      header={header}
      decisions={openDecisions.map((decision) => (
        <div key={decision.id} className="space-y-2">
          <DecisionCard decision={decision} now={now} />
          {view.unblockPlans?.[decision.id] ? (
            <UnblockPlanCard
              summary
              view={view.unblockPlans[decision.id]}
              apply={applyUnblockPlanAction.bind(null, slug, view.unblockPlans[decision.id].explorationNumber, view.unblockPlans[decision.id].messageId)}
              draft={draftUnblockFollowUpAction.bind(null, slug, view.unblockPlans[decision.id].explorationNumber, view.unblockPlans[decision.id].messageId)}
              explorationHref={`/projects/${slug}/explore/${view.unblockPlans[decision.id].explorationNumber}`}
            />
          ) : null}
          {canDiagnose(mission, decision) ? <DiagnoseButton action={diagnoseBlockerAction.bind(null, slug, decision.id)} /> : null}
          {canProvideInstruction(mission, decision) ? (
            <ProvideInstruction key={decision.id} missionId={mission.id} decisionId={decision.id} items={instructionItems} now={now} uploadsEnabled={attachmentsEnabled()} pullRequestNumber={pr && !pr.simulated ? pr.number : undefined} />
          ) : null}
        </div>
      )).concat(
        // Once the block is answered, the panel's thread stays on the page.
        instructionItems.length > 0 && !openDecisions.some((decision) => canProvideInstruction(mission, decision))
          ? [<ProvideInstruction key="instruction-thread" missionId={mission.id} items={instructionItems} now={now} uploadsEnabled={false} />]
          : [],
      )}
      notices={<MissionNotices notices={notices} now={now} actions={{ merge: mergeButton }} />}
      timeline={
        <Card id="progress">
          <CardHeader title="Progress" description="Open a step to see what it produced — your request, the specification, the pull request, the verdicts — and what happened there." />
          <Timeline steps={view.timeline} now={now} currentDetail={detail} details={view.details} extras={extras} outcomes={outcomes} agentLabel={agentLabel} />
        </Card>
      }
      now={live}
      relationships={<MissionRelationships split={view.split} slug={slug} />}
      release={release}
      dependencies={
        <Section
          title="Dependencies"
          description="Kairen sets the order itself: a mission starts once the missions it waits for are merged, and not while another one is changing the same files."
        >
          <RelatedMissions view={view} slug={slug} />
        </Section>
      }
      github={github}
      cost={
        <Section title="Cost">
          <MissionCostCard
            usage={view.usage}
            empty="No model call recorded for this mission yet."
            note={
              view.team.find((seat) => seat.role === "developer")?.agent?.kind === "coding_agent" && !mission.developerUsage?.reports.length
                ? `${developerLabel}'s runs on GitHub count once Kairen’s runner reports them, when it delivers the work.`
                : undefined
            }
            developerLabel={developerLabel}
            reports={mission.developerUsage?.reports ?? []}
            now={now}
          />
        </Section>
      }
      costByRound={
        view.usageByRound.rounds.length ? (
          <Section title="Cost by round">
            <RoundUsageTable breakdown={view.usageByRound} rounds={view.usageByRound.rounds} empty="No model call recorded for this mission yet." />
          </Section>
        ) : null
      }
      footer={
        <p className="text-[11px] text-muted-foreground">
          Created {relativeTime(mission.createdAt, now)} · {project.name} · Mission id <code className="font-mono">{mission.id}</code>
        </p>
      }
    />
  );
}
