import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import {
  applyUnblockPlanAction,
  archiveExplorationAction,
  askExplorationAction,
  convertExplorationAction,
  convertExplorationPlanAction,
  challengeMarathonBriefAction,
  draftMarathonBriefAction,
  launchMarathonAction,
  reviseMarathonSectionAction,
  acceptMarathonRevisionAction,
  discardMarathonRevisionAction,
  saveMarathonSectionAction,
  draftUnblockFollowUpAction,
  declineAnalysisAction,
  deleteExplorationAction,
  draftExplorationAction,
  draftExplorationPlanAction,
  launchAnalysisAction,
  reopenExplorationAction,
  retryExplorationAction,
  saveIdeaAction,
} from "@/app/(app)/actions";
import { AnalysisLauncher, AnalysisProposalCard, type AnalysisDefaults } from "@/components/control/analysis";
import { billingText, estimateText } from "@/components/control/analysis-copy";
import { ExtensionSlot } from "@/extensions/slots";
import { RichAnswerText } from "@/components/control/answer-text";
import { ClaudeProgress } from "@/components/control/development";
import { CollapsibleHistory, DecisionActions, DeleteExplorationDialog, DiagnosisDossier, ExplorationActivityBadge, ExplorationNextActionBadge, ExplorationStateBanner, JumpToLatest, NextStepPanel, PathDecision, QuestionForm, ReadFiles } from "@/components/control/explore";
import { explorationPath } from "@/components/control/exploration-path";
import { ActionButton } from "@/components/control/forms";
import { MockupFrame } from "@/components/control/mockup-frame";
import { MvpPlanPanel } from "@/components/control/mvp-plan";
import { MarathonPanel } from "@/components/control/marathon-brief";
import { isFeatureBeta, MARATHON_FLAG, marathonEnabled, mvpPlanEnabled } from "@/lib/feature-flags";
import { UnblockPlanCard } from "@/components/control/unblock-plan-card";
import { AutoRefresh } from "@/components/control/navigation";
import { AttachmentGallery } from "@/components/control/outcomes";
import { attachmentsEnabled } from "@/lib/attachments/blob";
import { Card, CardHeader, cx, ExternalLink, relativeTime, WorkingDot } from "@/components/control/ui";
import { CLAUDE_MODELS } from "@/lib/control-plane/agents/catalog";
import { ANALYSIS_DEFAULT_BUDGET_USD, ANALYSIS_MAX_BUDGET_USD, ANALYSIS_MAX_TURNS } from "@/lib/control-plane/analyses";
import { defaultMode } from "@/lib/control-plane/autopilot";
import { MAX_ATTACHMENTS } from "@/lib/control-plane/domain/attachments";
import { MAX_MISSION_MOCKUPS, mockupHref } from "@/lib/control-plane/domain/mockups";
import { explorationImages, explorationMockups } from "@/lib/control-plane/explorations";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { NotFoundError } from "@/lib/control-plane/service";
import { currentUser, requestNow } from "../../../../data";
import { errorMessage } from "@/lib/error-message";

export const maxDuration = 300;

/** How many messages stay visible by default: the last 2 exchanges (a question and its answer each). */
const VISIBLE_HISTORY_MESSAGES = 4;

function money(value: number): string {
  return value >= 10 || Number.isInteger(value) ? `$${Math.round(value)}` : `$${value.toFixed(2)}`;
}

function hostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** One conversation with the Explorer, and the way out of it: a mission, or set aside. */
export default async function ExplorationPage({ params }: PageProps<"/projects/[slug]/explore/[number]">) {
  const { slug, number: raw } = await params;
  const user = await currentUser();
  const number = Number.parseInt(raw, 10);
  let view;
  try {
    view = await getControlPlane().service.exploration(user.id, slug, number);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const { exploration, answering, analysis: analysisView } = view;
  const now = requestNow();
  const open = exploration.status === "open";
  const awaiting = open && exploration.messages.at(-1)?.author === "human";
  const answered = exploration.messages.some((message) => message.author === "explorer");
  // The Next step panel is the only action area: once the Explorer has answered, and until the exploration is closed.
  const decisionCard = open && answered;
  // What the mission will carry: the mockups the human ticks (offered when a Blob store can hold them), then the conversation's images, most recent first, within the mission limit.
  const mockups = attachmentsEnabled() ? explorationMockups(exploration).map((mockup) => ({ id: mockup.id, title: mockup.title, width: mockup.width, height: mockup.height, href: mockupHref(slug, exploration.number, mockup.id) })) : [];
  const images = explorationImages(exploration, MAX_ATTACHMENTS - Math.min(mockups.length, MAX_MISSION_MOCKUPS));
  // A deep analysis: the one running, else the form that launches one, from the Explorer's proposal or the human's own question.
  const analysis = exploration.analysis;
  const running = analysis?.status === "running";
  const progress = analysisView.progress;
  const analysisDefaults = (question: string, angles: string[]): AnalysisDefaults => ({
    question,
    angles,
    model: analysisView.model ?? CLAUDE_MODELS[1].model,
    models: CLAUDE_MODELS.map(({ model, label }) => ({ id: model, label })),
    budgetUsd: ANALYSIS_DEFAULT_BUDGET_USD,
    maxBudgetUsd: ANALYSIS_MAX_BUDGET_USD,
    maxTurns: ANALYSIS_MAX_TURNS,
    estimate: estimateText(analysisView.estimate),
    billing: billingText(getControlPlane().plan.active ? "plan" : view.project.settings.developerBilling),
  });
  const proposalOpen = analysisView.canLaunch && exploration.messages.some((message) => message.proposal && !message.proposal.outcome);
  const lastQuestion = [...exploration.messages].reverse().find((message) => message.author === "human" && message.content.trim())?.content ?? "";

  // A question nobody is answering (the invocation that should have was lost) is picked up by opening the page.
  if (awaiting && !answering && !exploration.failure) {
    after(async () => {
      try {
        await getControlPlane().service.answerExploration(user.id, slug, number);
      } catch (error) {
        getControlPlane().logger.log("error", "control.exploration_answer_failed", { slug, number, message: errorMessage(error) });
      }
    });
  }

  // The last two exchanges stay visible; the older messages are behind a button.
  const earlier = exploration.messages.slice(0, Math.max(0, exploration.messages.length - VISIBLE_HISTORY_MESSAGES));
  const recent = exploration.messages.slice(earlier.length);
  const renderMessage = (message: (typeof exploration.messages)[number]) => (
    <li key={message.id} className={cx("px-5 py-4", message.author === "human" && "bg-surface-alt/60", message.analysis && "bg-accent-soft/20")}>
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {message.author === "human" ? "You" : message.analysis ? "Deep analysis" : "Explorer"} · {relativeTime(message.at, now)}
      </p>
      {message.analysis ? <p className="mb-2 text-xs text-muted-foreground">On “{message.analysis.question}”</p> : null}
      {message.author === "human" ? (
        message.content ? (
          <p className="whitespace-pre-wrap text-[13px] leading-6 text-foreground">{message.content}</p>
        ) : null
      ) : (
        <RichAnswerText text={message.content} />
      )}
      <AttachmentGallery attachments={message.attachments} className={message.content ? "mt-2" : undefined} />
      {message.mockups?.map((mockup) => (
        <MockupFrame key={mockup.id} src={mockupHref(slug, exploration.number, mockup.id)} title={mockup.title} width={mockup.width} height={mockup.height} />
      ))}
      {message.files?.length ? <ReadFiles files={message.files} /> : null}
      {view.unblock?.messageId === message.id ? <UnblockPlanCard view={view.unblock} apply={applyUnblockPlanAction.bind(null, slug, exploration.number, message.id)} draft={draftUnblockFollowUpAction.bind(null, slug, exploration.number, message.id)} /> : null}
      {message.analysis && (message.analysis.costUsd !== undefined || message.analysis.runUrl) ? (
        <p className="mt-2 flex flex-wrap gap-3 text-[11px] text-muted-foreground">
          {message.analysis.costUsd !== undefined ? <span>Cost ${message.analysis.costUsd.toFixed(2)}</span> : null}
          {message.analysis.runUrl ? <ExternalLink href={message.analysis.runUrl}>Run on GitHub</ExternalLink> : null}
        </p>
      ) : null}
      {message.proposal ? (
        !message.proposal.outcome && open && analysisView.canLaunch ? (
          <AnalysisProposalCard
            defaults={analysisDefaults(message.proposal.question, message.proposal.angles)}
            launch={launchAnalysisAction.bind(null, slug, exploration.number, message.id)}
            decline={declineAnalysisAction.bind(null, slug, exploration.number, message.id)}
          />
        ) : (
          <p className="mt-2 text-[11px] text-muted-foreground">
            Deep analysis proposed
            {message.proposal.outcome === "launched" ? " · launched" : message.proposal.outcome === "declined" ? " · declined" : running ? " · another one is running" : ""}: “{message.proposal.question}”
          </p>
        )
      ) : null}
      {message.sources?.length ? (
        <p className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
          <span>Web:</span>
          {message.sources.map((source) => (
            <a
              key={source.url}
              href={source.url}
              target="_blank"
              rel="noopener noreferrer nofollow"
              title={source.url}
              className="max-w-72 truncate rounded bg-surface-alt px-1.5 py-px hover:text-foreground hover:underline"
            >
              {source.title || hostname(source.url)}
            </a>
          ))}
        </p>
      ) : null}
    </li>
  );
  const statusLabel = exploration.status === "open" ? "Open" : exploration.status === "archived" ? "Set aside" : "Became a mission";

  const planPanel =
    mvpPlanEnabled() && !exploration.diagnosis && (decisionCard || exploration.status === "converted") ? (
      <MvpPlanPanel
        status={exploration.status}
        plan={exploration.plan}
        defaultMode={defaultMode(view.project)}
        mockups={mockups}
        awaiting={awaiting}
        missionsHref={`/projects/${slug}/missions`}
        draftAction={draftExplorationPlanAction.bind(null, slug, exploration.number)}
        convertAction={convertExplorationPlanAction.bind(null, slug, exploration.number)}
      />
    ) : null;

  // A plan's missions are listed by the plan panel, not as one converted mission. On an open exploration the plan sits inside the Next step panel, folded.
  const nextStepPanel =
    (decisionCard || exploration.status === "converted") && !(exploration.status === "converted" && (exploration.plan?.items.some((item) => item.mission) || exploration.marathon?.mission)) ? (
      <NextStepPanel
        status={exploration.status}
        mission={exploration.mission}
        missionHref={`/projects/${slug}/missions/${exploration.mission?.number}`}
        ideaHref={view.idea ? `/ideas/${view.idea.id}` : undefined}
        awaiting={awaiting}
        draft={exploration.draft}
        defaultMode={defaultMode(view.project)}
        images={images.length ? <AttachmentGallery attachments={images} /> : undefined}
        mockups={mockups}
        draftAction={draftExplorationAction.bind(null, slug, exploration.number)}
        saveIdeaAction={saveIdeaAction.bind(null, slug, exploration.number)}
        archiveAction={archiveExplorationAction.bind(null, slug, exploration.number)}
        convertAction={convertExplorationAction.bind(null, slug, exploration.number)}
        plan={decisionCard ? planPanel : undefined}
        planOpen={Boolean(exploration.plan)}
      />
    ) : null;

  const marathonPanel =
    (marathonEnabled() || exploration.marathon?.mission) && !exploration.diagnosis && (decisionCard || (exploration.status === "converted" && exploration.marathon?.mission)) ? (
      <MarathonPanel
        beta={isFeatureBeta(MARATHON_FLAG)}
        status={exploration.status}
        brief={exploration.marathon}
        awaiting={awaiting}
        models={CLAUDE_MODELS.map(({ model, label }) => ({ id: model, label }))}
        missionsHref={`/projects/${slug}/missions`}
        draftAction={draftMarathonBriefAction.bind(null, slug, exploration.number)}
        saveAction={saveMarathonSectionAction.bind(null, slug, exploration.number)}
        reviseAction={reviseMarathonSectionAction.bind(null, slug, exploration.number)}
        challengeAction={challengeMarathonBriefAction.bind(null, slug, exploration.number)}
        launchAction={launchMarathonAction.bind(null, slug, exploration.number)}
        acceptRevisionAction={acceptMarathonRevisionAction.bind(null, slug, exploration.number)}
        discardRevisionAction={discardMarathonRevisionAction.bind(null, slug, exploration.number)}
      />
    ) : null;

  return (
    <DecisionActions>
    <div className="space-y-6">
      <div className="flex flex-col gap-3 border-b border-surface-border pb-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
            <Link href={`/projects/${slug}/explore`} className="hover:text-foreground">
              Explore
            </Link>{" "}
            / Exploration #{exploration.number}
          </p>
          <h2 className="mt-1 truncate text-xl font-semibold tracking-tight text-foreground">{exploration.title || "New exploration"}</h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center rounded-full bg-surface-alt px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{statusLabel}</span>
            <ExplorationNextActionBadge nextAction={view.nextAction} />
            <ExplorationActivityBadge activity={view.activity} />
            <span>Started {relativeTime(exploration.createdAt, now)}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 self-start">
          {decisionCard ? (
            <a href="#decision" className="rounded-lg border border-surface-border px-2.5 py-1.5 text-xs font-semibold text-accent-strong hover:bg-surface-alt pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:items-center">
              Decide ↓
            </a>
          ) : null}
          {/* Deletable unless converted or kept as an idea; then the same button explains why, and deletes nothing. */}
          <DeleteExplorationDialog
            action={deleteExplorationAction.bind(null, slug, exploration.number)}
            number={exploration.number}
            title={exploration.title}
            messages={exploration.messages.length}
            images={new Set(exploration.messages.flatMap((message) => message.attachments?.map((attachment) => attachment.url) ?? [])).size}
            refusal={view.canDelete ? undefined : view.deleteRefusal}
          />
        </div>
      </div>

      {exploration.status === "archived" ? (
        <ExplorationStateBanner status="archived" missionHref="">
          <ActionButton action={reopenExplorationAction.bind(null, slug, exploration.number)} label="Reopen" size="sm" />
        </ExplorationStateBanner>
      ) : null}

      {view.waiting && !awaiting ? (
        <Card>
          <p role="status" className="flex items-center gap-2 p-5 text-sm text-accent-strong">
            <WorkingDot /> {view.waiting}. The result appears here by itself.
          </p>
        </Card>
      ) : exploration.notice ? (
        <Card>
          <p role="alert" className="p-5 text-sm text-danger-strong">
            {exploration.notice}
          </p>
        </Card>
      ) : null}

      {exploration.diagnosis ? <DiagnosisDossier diagnosis={exploration.diagnosis} missionHref={`/projects/${slug}/missions/${exploration.diagnosis.missionNumber}`} /> : null}

      <Card>
        <ol className="divide-y divide-surface-border">
          <CollapsibleHistory earlier={earlier.map(renderMessage)} count={earlier.length}>
            {recent.map(renderMessage)}
          </CollapsibleHistory>
          {awaiting && !exploration.failure ? (
            <li className="flex items-center gap-2 px-5 py-4 text-sm text-accent-strong">
              <WorkingDot /> {view.waiting ? `${view.waiting}. ` : null}The Explorer is reading the code (and the web, if it needs to) and writing its answer, with a mockup if you asked for one…
            </li>
          ) : null}
          {awaiting && exploration.failure ? (
            <li className="space-y-2 px-5 py-4">
              <p role="alert" className="text-sm text-danger-strong">
                The Explorer could not answer: {exploration.failure}
              </p>
              <ActionButton action={retryExplorationAction.bind(null, slug, exploration.number)} label="Try again" size="sm" />
            </li>
          ) : null}
        </ol>
        {open ? (
          <div className="border-t border-surface-border p-5">
            <QuestionForm
              action={askExplorationAction.bind(null, slug, exploration.number)}
              label="Ask a follow-up"
              submitLabel="Send"
              disabled={awaiting && !exploration.failure}
              disabledHint="Wait for the answer first."
              attachments={attachmentsEnabled()}
            />
          </div>
        ) : null}
      </Card>

      {decisionCard ? (
        // An open exploration: the owner picks Classic mission or Marathon before any panel shows (a single path skips the chooser).
        marathonPanel ? <PathDecision marathonBeta={isFeatureBeta(MARATHON_FLAG)} path={explorationPath(exploration)} mission={nextStepPanel} marathon={marathonPanel} /> : nextStepPanel
      ) : (
        <>
          {/* A converted exploration shows what it became: the mission's banner, the plan's missions or the marathon. */}
          {nextStepPanel}
          {planPanel}
          {marathonPanel}
        </>
      )}

      <ExtensionSlot name="exploration-analysis" userId={user.id} slug={slug} project={view.project} exploration={exploration} />

      {running && analysis ? (
        <Card>
          <CardHeader
            title={`${analysisView.label} running`}
            description={
              <>
                “{analysis.question}” · started {relativeTime(analysis.startedAt, now)} · <span className="font-mono">{analysis.model}</span> · up to {money(analysis.maxBudgetUsd)} or {analysis.maxTurns} turns. Its report lands in the conversation; you can keep asking meanwhile.
              </>
            }
          />
          <div className="p-5 text-xs">
            {progress ? (
              <ClaudeProgress progress={progress} agentLabel="Claude Code" now={now} readOnly />
            ) : (
              <p className="flex items-center gap-2 text-accent-strong">
                <WorkingDot /> Waiting for Kairen&apos;s runner to start Claude Code…
              </p>
            )}
          </div>
        </Card>
      ) : null}

      {/* An extension's analysis keeps its exploration: another analysis there would replace its result. */}
      {open && answered && analysisView.canLaunch && !proposalOpen && !analysis?.kind ? (
        <Card>
          <div className="p-5">
            <AnalysisLauncher defaults={analysisDefaults(lastQuestion, [])} launch={launchAnalysisAction.bind(null, slug, exploration.number, "")} />
          </div>
        </Card>
      ) : null}

      <JumpToLatest hasMessages={exploration.messages.length > 0} />

      <AutoRefresh
        intervalMs={(awaiting && !exploration.failure) || view.waiting ? 5_000 : running ? 10_000 : undefined}
        maxIntervalMs={running ? 30_000 : 15_000}
        version={`${exploration.revision}:${progress?.lines ?? 0}`}
      />
    </div>
    </DecisionActions>
  );
}
