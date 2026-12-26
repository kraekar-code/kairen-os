"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import type { IdeaSessionLaunch } from "@/lib/control-plane/domain/types";
import { isBriefReady, isBriefSectionFilled, STACK_CATEGORY_LABELS, type ProjectBrief } from "@/lib/control-plane/project-brief";
import { PROJECT_LAUNCH_STEPS, type ProjectLaunchStep } from "@/lib/control-plane/project-launch";
import type { ActionState } from "./action-state";
import { RoleAvatar } from "./role-avatar";
import { buttonClass, cx, WorkingDot } from "./ui";

/**
 * "Launch the project" in the "New idea with Veqi" conversation: the
 * 'Launch the project' button above the composer once 'Brief ready' is
 * green, Veqi's recap to confirm, then one Veqi message per pipeline step with
 * its live status, 'Retry this step' on a failure, and the closing message
 * linking to the project. The server runs the pipeline and saves its
 * progress on the session (`idea-session-launch.ts`); this renders it.
 */

export type LaunchStepStatus = "pending" | "running" | "done" | "failed";

export interface LaunchStepView {
  step: ProjectLaunchStep;
  status: LaunchStepStatus;
  /** The failure's explanation, on a failed step. */
  message?: string;
  /** The `marathon` feature is off: the brief's step opens the MVP's exploration instead. */
  withoutMarathon?: true;
}

const STEP_TEXT: Record<ProjectLaunchStep, { title: string; running: string; done: string; doing: string }> = {
  create_project: { title: "Create the project", running: "Creating the project…", done: "The project is created.", doing: "create the project" },
  create_repo: { title: "Create the GitHub repository", running: "Creating the GitHub repository…", done: "The GitHub repository is created.", doing: "create the GitHub repository" },
  provision: { title: "Start provisioning", running: "Starting provisioning…", done: "Provisioning is done.", doing: "provision the project" },
  write_marathon_brief: { title: "Write the marathon brief", running: "Writing the marathon brief…", done: "The marathon brief is written.", doing: "write the marathon brief" },
  launch_marathon: { title: "Launch the marathon", running: "Starting the marathon…", done: "The marathon is started.", doing: "start the marathon" },
  add_ideas: { title: "Add the long-term plan to the ideas", running: "Adding the long-term plan to the project's ideas…", done: "The long-term plan is in the project's ideas.", doing: "add the long-term plan to the ideas" },
};

const MVP_EXPLORATION_TEXT = { title: "Open the MVP's exploration", running: "Opening the MVP's exploration…", done: "The MVP is ready to plan in Explore.", doing: "open the MVP's exploration" };

function stepText(step: ProjectLaunchStep, withoutMarathon?: boolean) {
  return withoutMarathon && step === "write_marathon_brief" ? MVP_EXPLORATION_TEXT : STEP_TEXT[step];
}

/** The pill of each status, as StatusBadge's. */
const STATUS_PILL: Record<LaunchStepStatus, string> = {
  pending: "bg-surface-alt text-muted-foreground",
  running: "bg-accent-soft text-accent-strong",
  done: "bg-success-soft text-success-strong",
  failed: "bg-danger-soft text-danger-strong",
};

const PILL = "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold";

/** Veqi's plain-language explanation of a failed step. */
export function launchFailureExplanation(step: ProjectLaunchStep, message: string, withoutMarathon?: boolean): string {
  const reason = message.trim().replace(/[.\s]+$/, "");
  return `I couldn't ${stepText(step, withoutMarathon).doing}: ${reason}. I stopped there, so nothing after this step has started. Retry it once that is fixed: what is already done won't be redone.`;
}

/**
 * The step messages the conversation shows for `launch`: every step done so
 * far, then the one running or failed; nothing after it. `retrying` shows
 * the failed step as running again until the server answers; `confirming`
 * (no launch saved yet) shows the first step as pending.
 */
export function launchStepViews(launch: IdeaSessionLaunch | undefined, local: { confirming?: boolean; retrying?: boolean } = {}): LaunchStepView[] {
  if (!launch) return local.confirming ? [{ step: PROJECT_LAUNCH_STEPS[0], status: "pending" }] : [];
  const { withoutMarathon } = launch.state;
  const view = (step: ProjectLaunchStep, status: LaunchStepStatus): LaunchStepView => ({ step, status, ...(withoutMarathon ? { withoutMarathon } : {}) });
  const shown = PROJECT_LAUNCH_STEPS.filter((step) => !(withoutMarathon && step === "launch_marathon"));
  if (launch.status === "launched") return shown.map((step) => view(step, "done"));
  const current = launch.step ?? PROJECT_LAUNCH_STEPS.find((step) => !launch.state.completed.includes(step)) ?? PROJECT_LAUNCH_STEPS[0];
  const done = shown.filter((step) => PROJECT_LAUNCH_STEPS.indexOf(step) < PROJECT_LAUNCH_STEPS.indexOf(current)).map((step) => view(step, "done"));
  if (launch.status === "running" || local.retrying) return [...done, view(current, "running")];
  return [...done, { ...view(current, "failed"), message: launch.message ?? "Something went wrong." }];
}

function VeqiMessage({ children, ...data }: { children: ReactNode } & Record<`data-${string}`, string | undefined>) {
  return (
    <li data-message-role="assistant" {...data} className="flex min-w-0 gap-3 text-[13px] leading-6 text-foreground">
      <RoleAvatar role="assistant" size={28} className="h-7 w-7 rounded-full" />
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold leading-5 text-muted-foreground">Veqi</p>
        {children}
      </div>
    </li>
  );
}

function sectionEntries(brief: ProjectBrief | undefined, key: "target" | "mvpScope"): string[] {
  if (!isBriefSectionFilled(brief, key)) return [];
  const state = brief!.sections[key]!;
  return state.items ? state.items.filter((item) => item.trim()) : [state.text!.trim()];
}

function RecapRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

export type RecapState = "open" | "confirmed" | "cancelled";

/** Veqi's recap before anything runs: name, target, MVP scope and stack, the repository to create, then Confirm or Cancel. */
export function LaunchRecap({
  name,
  brief,
  state,
  repository,
  onRepositoryChange,
  onConfirm,
  onCancel,
  busy = false,
  error,
}: {
  name: string;
  brief?: ProjectBrief;
  state: RecapState;
  repository: string;
  onRepositoryChange?: (value: string) => void;
  onConfirm?: () => void;
  onCancel?: () => void;
  busy?: boolean;
  error?: string;
}) {
  const confirm = useRef<HTMLButtonElement>(null);
  const repositoryId = useId();
  const open = state === "open";
  useEffect(() => {
    if (open) confirm.current?.focus();
  }, [open]);
  const scope = sectionEntries(brief, "mvpScope");
  const stack = brief?.stack?.choices ?? [];
  return (
    <VeqiMessage data-launch-recap={state}>
      <p>{"Here is what I'm about to launch. Check it, then confirm: nothing runs before you do."}</p>
      <dl className="mt-2 flex flex-col gap-3 rounded-2xl border border-surface-border bg-surface-alt p-4">
        <RecapRow label="Name">{name}</RecapRow>
        <RecapRow label="Target">{sectionEntries(brief, "target").join(" ")}</RecapRow>
        <RecapRow label="MVP scope">
          <ul className="list-disc space-y-0.5 pl-5">
            {scope.map((entry, index) => (
              <li key={index}>{entry}</li>
            ))}
          </ul>
        </RecapRow>
        <RecapRow label="Stack">
          <ul className="space-y-0.5">
            {stack.map((choice) => (
              <li key={choice.category}>
                <span className="font-normal text-muted-foreground">{STACK_CATEGORY_LABELS[choice.category]}:</span> {choice.name}
              </li>
            ))}
          </ul>
        </RecapRow>
        {open ? (
          <div className="flex flex-col gap-1">
            <label htmlFor={repositoryId} className="text-xs text-muted-foreground">
              GitHub repository to create (owner/name)
            </label>
            <input
              id={repositoryId}
              name="repository"
              value={repository}
              onChange={(event) => onRepositoryChange?.(event.target.value)}
              placeholder="owner/name"
              aria-invalid={error ? true : undefined}
              className="w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground focus:border-accent focus:outline-none sm:text-sm"
            />
          </div>
        ) : (
          <RecapRow label="GitHub repository">{repository}</RecapRow>
        )}
      </dl>
      {open ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button ref={confirm} type="button" disabled={busy} onClick={onConfirm} className={cx(buttonClass("primary", "sm"), "pointer-coarse:min-h-11")}>
            {busy ? "Confirming…" : "Confirm"}
          </button>
          <button type="button" disabled={busy} onClick={onCancel} className={cx(buttonClass("secondary", "sm"), "pointer-coarse:min-h-11")}>
            Cancel
          </button>
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">{state === "confirmed" ? "Confirmed" : "Cancelled"}</p>
      )}
      {open && error ? (
        <p role="alert" className="mt-2 text-xs text-danger-strong">
          {error}
        </p>
      ) : null}
    </VeqiMessage>
  );
}

/** One pipeline step as a Veqi message: its status pill (live for screen readers), and on a failure Veqi's explanation and 'Retry this step'. */
export function LaunchStepMessage({ view, onRetry, retryError }: { view: LaunchStepView; onRetry?: () => void; retryError?: string }) {
  const text = stepText(view.step, view.withoutMarathon);
  const item = useRef<HTMLDivElement>(null);
  useEffect(() => {
    item.current?.scrollIntoView?.({ block: "nearest" });
  }, [view.status]);
  return (
    <VeqiMessage data-launch-step={view.step} data-launch-status={view.status}>
      <div ref={item}>
        <p className="font-medium">{text.title}</p>
        <div aria-live="polite" className="mt-1 flex flex-wrap items-center gap-2">
          {view.status === "running" ? (
            <span className={cx(PILL, STATUS_PILL.running)}>
              <WorkingDot />
              {text.running}
            </span>
          ) : (
            <span className={cx(PILL, STATUS_PILL[view.status])}>{view.status === "done" ? "Done" : view.status === "failed" ? "Failed" : "Pending"}</span>
          )}
          {view.status === "done" ? <span className="text-xs text-muted-foreground">{text.done}</span> : null}
        </div>
        {view.status === "failed" ? (
          <div className="mt-2 flex flex-col items-start gap-2">
            <p className="text-sm text-foreground">{launchFailureExplanation(view.step, view.message ?? "", view.withoutMarathon)}</p>
            {onRetry ? (
              <button type="button" onClick={onRetry} className={cx(buttonClass("danger", "sm"), "pointer-coarse:min-h-11")}>
                Retry this step
              </button>
            ) : null}
            {retryError ? (
              <p role="alert" className="text-xs text-danger-strong">
                {retryError}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </VeqiMessage>
  );
}

export const projectHref = (slug: string) => `/projects/${encodeURIComponent(slug)}`;

const PROJECT_LINK = "text-sm font-semibold text-accent-strong hover:underline";

/** Veqi's closing message once every step is done. */
export function LaunchedMessage({ name, slug, mvpExploration }: { name: string; slug: string; /** The exploration holding the MVP, when no marathon builds it. */ mvpExploration?: number }) {
  return (
    <VeqiMessage data-launch-done="">
      {mvpExploration === undefined ? <p>{name} is live: the project, its repository and its marathon are all set up.</p> : (
        <p>
          {name} is live: the project and its repository are set up. Nothing is being built yet:{" "}
          <Link href={`${projectHref(slug)}/explore/${mvpExploration}`} className={PROJECT_LINK}>
            choose how to build its MVP
          </Link>
          .
        </p>
      )}
      <Link href={projectHref(slug)} className={PROJECT_LINK}>
        Open the project
      </Link>
    </VeqiMessage>
  );
}

/** The session header's status once launched: a 'Launched' pill and the project's link. */
export function LaunchedSessionStatus({ slug }: { slug: string }) {
  return (
    <span data-session-status="launched" className="flex shrink-0 items-center gap-2">
      <span className={cx(PILL, STATUS_PILL.done)}>Launched</span>
      <Link href={projectHref(slug)} className={PROJECT_LINK}>
        {projectHref(slug)}
      </Link>
    </span>
  );
}

/** 'Launch the project': the screen's single primary action, in a sticky row above the composer. */
export function LaunchProjectBar({ onLaunch }: { onLaunch: () => void }) {
  return (
    <div data-launch-bar="" className="sticky bottom-0 flex justify-end border-t border-surface-border bg-surface px-4 py-3">
      <button type="button" onClick={onLaunch} className={cx(buttonClass("primary", "lg"), "sm:min-h-0 sm:w-auto sm:px-3.5 sm:py-2 sm:text-sm")}>
        Launch the project
      </button>
    </div>
  );
}

export interface ProjectLaunchProps {
  /** The session's name, the project's. */
  name: string;
  brief?: ProjectBrief;
  /** The saved progress, a cut-off run already shown as failed (`launchProgress`). */
  launch?: IdeaSessionLaunch;
  /** The repository the recap proposes, `owner/name`; empty when no owner is known. */
  suggestedRepository: string;
  /** Claims a run, the first or a retry, bound to the session: `launchIdeaProjectAction`. */
  start: (repository: string) => Promise<ActionState>;
}

/**
 * The launch's parts of the conversation: `thread`, the Veqi messages after
 * the conversation's, and `bar`, the 'Launch the project' row above the
 * composer: shown only while 'Brief ready' is green and nothing is
 * launching, so no primary action competes with the recap's Confirm.
 */
export function useProjectLaunch(props: ProjectLaunchProps | undefined): { thread: ReactNode; bar: ReactNode; running: boolean } {
  const { name = "", brief, launch, suggestedRepository = "", start } = props ?? {};
  const [recap, setRecap] = useState<"closed" | "open" | "cancelled">("closed");
  const [repository, setRepository] = useState(suggestedRepository);
  const [error, setError] = useState<string>();
  const [action, setAction] = useState<"confirm" | "retry">();
  const [pending, startTransition] = useTransition();
  const busy = pending ? action : undefined;

  function run(kind: "confirm" | "retry") {
    setAction(kind);
    setError(undefined);
    startTransition(async () => {
      if (!start) return;
      const result = await start(kind === "confirm" ? repository : (launch?.repository ?? repository));
      if (result.error) setError(result.error);
    });
  }

  const views = launchStepViews(launch, { confirming: busy === "confirm", retrying: busy === "retry" });
  const recapState: RecapState | undefined = launch ? "confirmed" : recap === "closed" ? undefined : recap === "cancelled" ? "cancelled" : "open";
  const slug = launch?.status === "launched" ? launch.state.project?.slug : undefined;
  const thread =
    recapState || views.length > 0 ? (
      <ul aria-label="Project launch" className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 pb-5 sm:px-5">
        {recapState ? (
          <LaunchRecap
            name={name}
            brief={brief}
            state={recapState}
            repository={launch?.repository ?? repository}
            onRepositoryChange={setRepository}
            onConfirm={() => run("confirm")}
            onCancel={() => {
              setError(undefined);
              setRecap("cancelled");
            }}
            busy={busy === "confirm"}
            error={action === "confirm" ? error : undefined}
          />
        ) : null}
        {views.map((view) => (
          <LaunchStepMessage key={view.step} view={view} onRetry={view.status === "failed" ? () => run("retry") : undefined} retryError={action === "retry" ? error : undefined} />
        ))}
        {slug ? <LaunchedMessage name={name} slug={slug} mvpExploration={launch?.state.withoutMarathon ? launch.state.exploration?.number : undefined} /> : null}
      </ul>
    ) : null;
  if (!props) return { thread: null, bar: null, running: false };
  const bar = !launch && recap !== "open" && isBriefReady(brief) ?<LaunchProjectBar onLaunch={() => setRecap("open")} /> : null;
  return { thread, bar, running: launch?.status === "running" };
}
