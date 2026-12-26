import type { ActionState } from "@/app/(app)/actions";
import type { DevelopmentDispatchRecord } from "@/lib/control-plane/domain/types";
import { runPosition, workSteps, type DevelopmentHealth, type DevelopmentObservation, type RunPosition } from "@/lib/control-plane/github/observe";
import type { GitHubWorkflowJob } from "@/lib/control-plane/github/port";
import { currentPlanItem, latestAction, type ActionKind, type RunnerProgress } from "@/lib/control-plane/runner-progress";
import { AUTOMATIC_HAND_OVERS, RUNNER_BOUND_MS, SILENT_AFTER_MS, STALLED_AFTER_MS, SUPERVISION_INTERVAL_MS } from "@/lib/control-plane/supervision";
import { ActionButton } from "./forms";
import { FOCUS_AVATAR_SIZE, RoleAvatar, RoleMentionAvatar } from "./role-avatar";
import { BadgedAvatar, cx, duration, ExternalLink, relativeTime, WorkingDot } from "./ui";

/**
 * The live view of an external developer agent at work on GitHub: is it
 * running, which step of its run it is on, what it says it is doing, what
 * it pushed. Shown at the top of the Mission screen and summed up in the
 * header.
 */

const HEALTH: Record<DevelopmentHealth, { label: string; box: string; text: string; icon: string }> = {
  working: { label: "Working", box: "bg-accent-soft/60", text: "text-accent-strong", icon: "" },
  starting: { label: "Starting", box: "bg-accent-soft/60", text: "text-accent-strong", icon: "…" },
  quiet: { label: "Quiet", box: "bg-warning-soft/60", text: "text-warning-strong", icon: "!" },
  finished: { label: "Finished without a PR", box: "bg-warning-soft/60", text: "text-warning-strong", icon: "!" },
  unknown: { label: "No sign yet", box: "bg-warning-soft/60", text: "text-warning-strong", icon: "?" },
  not_started: { label: "Not started", box: "bg-danger-soft", text: "text-danger-strong", icon: "✕" },
  failed: { label: "Failed", box: "bg-danger-soft", text: "text-danger-strong", icon: "✕" },
};

/** The "Right now" panel's border and its avatar's ring, by health: accent while fine, amber when worrying, red when stopped. */
export const HEALTH_BORDER: Record<DevelopmentHealth, { border: string; ring: string }> = {
  working: { border: "border-accent", ring: "ring-accent" },
  starting: { border: "border-accent", ring: "ring-accent" },
  quiet: { border: "border-warning", ring: "ring-warning" },
  finished: { border: "border-warning", ring: "ring-warning" },
  unknown: { border: "border-warning", ring: "ring-warning" },
  not_started: { border: "border-danger", ring: "ring-danger" },
  failed: { border: "border-danger", ring: "ring-danger" },
};

function HealthIcon({ health }: { health: DevelopmentHealth }) {
  if (health === "working") return <WorkingDot />;
  return (
    <span className={cx("inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[10px] font-bold", HEALTH[health].text, "border-current")} aria-hidden="true">
      {HEALTH[health].icon}
    </span>
  );
}

/** The header's one-glance answer: is the agent fine? */
export function DevelopmentHealthChip({ observation, agentLabel, now }: { observation: DevelopmentObservation; agentLabel: string; now: number }) {
  const style = HEALTH[observation.health];
  return (
    <span className={cx("inline-flex items-center gap-1.5 text-xs", style.text)}>
      <HealthIcon health={observation.health} />
      <RoleMentionAvatar role="developer" />
      <span className="font-medium">
        {agentLabel}: {style.label.toLowerCase()}
      </span>
      {observation.lastSignAt ? <span className="text-muted-foreground">· last activity {relativeTime(observation.lastSignAt, now)}</span> : null}
    </span>
  );
}

const RUN_STATUS: Record<string, string> = { queued: "queued", in_progress: "running", waiting: "waiting", pending: "pending", requested: "requested", completed: "completed" };

const FAILED = new Set(["failure", "timed_out", "cancelled", "startup_failure", "action_required", "stale"]);

type StepState = "done" | "running" | "failed" | "skipped" | "waiting";

function stepState(item: { status: string; conclusion: string | null }): StepState {
  if (item.status === "in_progress") return "running";
  if (item.status !== "completed") return "waiting";
  if (item.conclusion && FAILED.has(item.conclusion)) return "failed";
  if (item.conclusion === "skipped") return "skipped";
  return "done";
}

const STEP_MARK: Record<StepState, { mark: string; style: string }> = {
  done: { mark: "✓", style: "text-success-strong" },
  running: { mark: "", style: "text-accent-strong" },
  failed: { mark: "✕", style: "text-danger-strong" },
  skipped: { mark: "–", style: "text-muted" },
  waiting: { mark: "○", style: "text-muted" },
};

function StepMark({ state }: { state: StepState }) {
  if (state === "running") return <WorkingDot className="mt-1.5" />;
  return (
    <span className={cx("w-2 shrink-0 text-center", STEP_MARK[state].style)} aria-hidden="true">
      {STEP_MARK[state].mark}
    </span>
  );
}

/** How long a job or step took, or has been going: blank before it starts. */
function took(item: { startedAt?: string; completedAt?: string; status: string }, now: number): string {
  if (!item.startedAt) return "";
  return duration(item.startedAt, item.status === "completed" ? item.completedAt ?? item.startedAt : undefined, now);
}

function StepLine({ name, detail, state, time, strong }: { name: string; detail?: string; state: StepState; time: string; strong?: boolean }) {
  return (
    <li className={cx("flex items-start gap-2 leading-5", strong && "rounded-md bg-accent-soft/60 -mx-1.5 px-1.5 py-0.5")}>
      <StepMark state={state} />
      <span className={cx("min-w-0 flex-1", state === "running" || state === "failed" ? "font-medium" : "", state === "failed" ? "text-danger-strong" : state === "running" ? "text-accent-strong" : state === "done" ? "text-foreground" : "text-muted-foreground")}>
        {name}
        {detail ? <span className="font-normal text-muted-foreground"> · {detail}</span> : null}
        <span className="sr-only"> — {state}</span>
      </span>
      <span className="shrink-0 tabular-nums text-muted-foreground">{time}</span>
    </li>
  );
}

/**
 * The run's jobs as GitHub's run page lists them: the job at work (or the
 * one that failed) opened on its steps, the others on one line each.
 */
function RunSteps({ jobs, now }: { jobs: GitHubWorkflowJob[]; now: number }) {
  const position = runPosition(jobs);
  return (
    <ol className="space-y-1.5 text-xs">
      {jobs.map((job) => {
        const state = stepState(job);
        const steps = workSteps(job);
        const open = job.id === position?.job.id && (position.state === "running" || position.state === "failed");
        const header = <StepLine name={job.name} state={state} time={state === "waiting" ? "waiting" : took(job, now)} />;
        const list = (
          <ol className="ml-4 mt-1 space-y-0.5 border-l border-surface-border pl-3">
            {steps.map((step) => (
              <StepLine key={step.number} name={step.name} detail={step.detail} state={stepState(step)} time={took(step, now)} strong={step.number === position?.step?.number && open} />
            ))}
          </ol>
        );
        if (!steps.length) return <li key={job.id}><ol>{header}</ol></li>;
        return (
          <li key={job.id}>
            {open ? (
              <>
                <ol>{header}</ol>
                {list}
              </>
            ) : (
              <details className="group">
                <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  <ol>{header}</ol>
                </summary>
                {list}
              </details>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** "Claude Code · 4m 52s": the step the run is on, in a few words. */
function positionLine(position: RunPosition | undefined, now: number): { label: string; time?: string; of?: string } | undefined {
  if (!position) return undefined;
  const { job, step, state } = position;
  if (state === "queued") return { label: `${job.name} — waiting for a runner` };
  if (state === "failed") return { label: `Failed at ${step?.detail ?? step?.name ?? job.name}`, time: step ? took(step, now) : undefined };
  if (state === "done") return { label: "Run complete", time: took(job, now) };
  if (!step) return { label: job.name, time: took(job, now) };
  if (step.status === "completed") return { label: `${job.name} — between steps, after ${step.name}` };
  const steps = workSteps(job);
  const index = steps.findIndex((entry) => entry.number === step.number);
  return { label: step.name, time: took(step, now), of: index >= 0 ? `step ${index + 1} of ${steps.length}${step.name === job.name ? "" : ` in ${job.name}`}` : undefined };
}

const ACTION_MARK: Record<ActionKind, string> = { read: "◇", search: "⌕", edit: "✎", command: "›", web: "◎", agent: "⇢", other: "·" };

/** The run's report on Claude Code stops being news after this long without a new batch. */
const PROGRESS_QUIET_MS = 2 * 60_000;

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * Inside the Claude Code step: Claude's plan as it keeps it, what it did
 * last and how it went, and its latest words, from the runner's reports
 * (`runner-progress.ts`).
 */
export function ClaudeProgress({ progress, agentLabel, now, readOnly = false }: { progress: RunnerProgress; agentLabel: string; now: number; /** A run that edits nothing (a deep analysis): no count of files edited. */ readOnly?: boolean }) {
  const done = progress.plan.filter((item) => item.status === "completed").length;
  const actions = [...progress.recent].reverse();
  const shown = actions.slice(0, 6);
  const earlier = actions.slice(6);
  const { counts } = progress;
  const quiet = !progress.end && now - Date.parse(progress.updatedAt) > PROGRESS_QUIET_MS;
  const row = (action: RunnerProgress["recent"][number]) => (
    <li key={action.id} className={cx("flex items-start gap-2 leading-5", action.running && !action.sub && "font-medium text-accent-strong")}>
      {action.running ? <WorkingDot className="mt-1.5" /> : <span className={cx("w-2 shrink-0 text-center", action.error ? "text-danger-strong" : "text-muted")} aria-hidden="true">{action.error ? "✕" : ACTION_MARK[action.kind]}</span>}
      <span className={cx("min-w-0 flex-1 break-words", action.error ? "text-danger-strong" : action.running ? "" : "text-foreground")}>
        {action.sub ? <span className="text-muted-foreground">Sub-agent · </span> : null}
        {action.text}
        {action.error ? <span className="text-danger-strong"> — failed</span> : null}
      </span>
      <span className="shrink-0 text-muted-foreground">{relativeTime(action.at, now)}</span>
    </li>
  );
  return (
    <div className="space-y-4">
      {progress.plan.length > 0 ? (
        <div>
          <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            {agentLabel}&apos;s plan · {done}/{progress.plan.length} done
          </h4>
          <ol className="mt-1.5 space-y-0.5">
            {progress.plan.map((item, index) => (
              <StepLine key={`${index}:${item.text}`} name={item.status === "in_progress" && item.active ? item.active : item.text} state={item.status === "completed" ? "done" : item.status === "in_progress" && !progress.end ? "running" : "waiting"} time="" strong={item.status === "in_progress" && !progress.end} />
            ))}
          </ol>
        </div>
      ) : null}

      <div>
        <h4 className="flex flex-wrap items-baseline justify-between gap-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <span>What {agentLabel} did last</span>
          <span className={cx("font-normal normal-case tracking-normal", quiet && "text-warning-strong")}>
            {quiet ? `no report for ${relativeTime(progress.updatedAt, now).replace(/ ago$/, "")}` : `reported ${relativeTime(progress.updatedAt, now)}`}
          </span>
        </h4>
        {progress.note ? (
          <p className="mt-1.5 border-l-2 border-surface-border pl-2.5 italic leading-5 text-foreground">
            {progress.note.text}
            <span className="not-italic text-muted-foreground"> · {relativeTime(progress.note.at, now)}</span>
          </p>
        ) : null}
        {shown.length > 0 ? (
          <ol className="mt-1.5 space-y-0.5">{shown.map(row)}</ol>
        ) : (
          <p className="mt-1 text-muted-foreground">{agentLabel} has started: its first calls show here as it makes them.</p>
        )}
        {earlier.length > 0 ? (
          <details className="mt-1">
            <summary className="cursor-pointer text-accent-strong">{plural(earlier.length, "earlier call")}</summary>
            <ol className="mt-1 space-y-0.5">{earlier.map(row)}</ol>
          </details>
        ) : null}
        <p className="mt-2 text-muted-foreground">
          {readOnly ? null : `${plural(counts.files.length, "file")} edited · `}
          {plural(counts.commands, "command")}
          {counts.failedCommands ? <span className="text-danger-strong"> ({counts.failedCommands} failed)</span> : null} · {plural(counts.tools, "tool call")}
          {progress.end ? ` · ${progress.end.turns !== undefined ? `${plural(progress.end.turns, "turn")}` : "done"}${progress.end.cost !== undefined ? ` · $${progress.end.cost.toFixed(2)}` : ""}` : ""}
        </p>
        {counts.files.length > 0 ? (
          <details className="mt-1">
            <summary className="cursor-pointer text-accent-strong">Files edited</summary>
            <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-foreground">
              {counts.files.map((file) => (
                <li key={file} className="truncate">
                  {file}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </div>
  );
}

/** The big line while Claude Code works: its call running, else what it is on in its plan. */
function claudeLine(progress: RunnerProgress | undefined, agentLabel: string): { label: string; sub?: string } | undefined {
  if (!progress || progress.end) return undefined;
  const action = latestAction(progress);
  const item = currentPlanItem(progress);
  const done = progress.plan.filter((entry) => entry.status === "completed").length;
  const plan = item ? `On “${item.text}” · ${done}/${progress.plan.length} of its plan done` : undefined;
  if (action?.running) return { label: action.text, sub: plan };
  if (item) return { label: item.active ?? item.text, sub: `${done}/${progress.plan.length} of its plan done` };
  if (action) return { label: `${agentLabel} is thinking`, sub: `Last: ${action.text}` };
  return { label: `${agentLabel} is starting` };
}

/**
 * What the developer agent is doing right now, at the top of the Mission
 * screen while development is handed over: the run's step in large type,
 * the run's jobs and steps under it, and only what exists of the agent's
 * report and commits. The Coordinator's supervision (`DevelopmentUnblock`)
 * follows it; the history of earlier hand-overs stays in the timeline.
 */
export function DevelopmentNow({
  observation,
  progress,
  agentLabel,
  now,
  correction,
  children,
}: {
  observation: DevelopmentObservation;
  /** Claude Code's own reports from Kairen's runner, when it sends them. */
  progress?: RunnerProgress;
  agentLabel: string;
  now: number;
  /** A correction round: the agent pushes its fixes to the mission's pull request rather than opening one. */
  correction?: { round: number; pullRequest: number };
  children?: React.ReactNode;
}) {
  const { run, jobs, comment, commits } = observation;
  const style = HEALTH[observation.health];
  const position = runPosition(jobs);
  const line = positionLine(position, now);
  // Claude at work inside the run: what it is doing leads, the run's step follows.
  const inside = run?.status !== "completed" && position?.state !== "failed" ? claudeLine(progress, agentLabel) : undefined;
  // Claude's reports are signs of life too, and the freshest ones while it works.
  const lastSign = [observation.lastSignAt, progress?.updatedAt].filter((at): at is string => Boolean(at)).sort().at(-1);
  const done = comment?.tasks.filter((task) => task.done).length ?? 0;
  const runsUnread = observation.errors.some((error) => error.startsWith("Workflow runs:"));
  return (
    <section id="now" data-health={observation.health} className={cx("w-full rounded-2xl border-2", HEALTH_BORDER[observation.health].border, style.box)} aria-label="Right now">
      <div className="flex items-start gap-4 px-5 pb-4 pt-4">
        <BadgedAvatar
          className="mt-0.5"
          avatar={<RoleAvatar role="developer" size={FOCUS_AVATAR_SIZE} className={cx("h-16 w-16 rounded-full ring-2 ring-offset-2 ring-offset-surface", HEALTH_BORDER[observation.health].ring)} />}
          status={observation.health === "working" || observation.health === "starting" ? <WorkingDot /> : <HealthIcon health={observation.health} />}
          tag={correction ? <span title={`Correction round ${correction.round}`}>Round {correction.round}</span> : undefined}
        />
        <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center justify-between gap-2">
          <span className={cx("inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest", style.text)}>
            <HealthIcon health={observation.health} />
            Right now · {agentLabel} {style.label.toLowerCase()}
            {correction ? ` · correction round ${correction.round}` : ""}
          </span>
          {run ? <ExternalLink href={run.url} className="text-xs">Open the run on GitHub ↗</ExternalLink> : null}
        </p>

        {inside ? (
          <>
            <p className="mt-2 flex items-start gap-2">
              <WorkingDot className="mt-2.5" />
              <span className="min-w-0 break-words text-lg font-semibold tracking-tight text-foreground">{inside.label}</span>
            </p>
            <p className="mt-0.5 pl-4 text-sm text-muted-foreground">
              {inside.sub ? `${inside.sub} · ` : ""}
              {line ? `${line.label}${line.time ? ` step running for ${line.time}` : ""}` : "in the run"}
            </p>
          </>
        ) : line ? (
          <p className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className={cx("text-lg font-semibold tracking-tight", position?.state === "failed" ? "text-danger-strong" : "text-foreground")}>{line.label}</span>
            {line.time ? <span className="text-sm tabular-nums text-muted-foreground">{position?.state === "running" ? `running for ${line.time}` : line.time}</span> : null}
            {line.of ? <span className="text-sm text-muted-foreground">{line.of}</span> : null}
          </p>
        ) : null}
        <p className={cx("leading-5", line || inside ? "mt-1 text-[13px] text-muted-foreground" : "mt-2 text-[15px] font-medium text-foreground")}>{observation.headline}</p>
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          Handed over {relativeTime(observation.since, now)}
          {run ? ` · run ${run.status === "completed" ? run.conclusion ?? "completed" : RUN_STATUS[run.status] ?? run.status} for ${duration(run.createdAt, run.status === "completed" ? run.updatedAt : undefined, now)}` : ""}
          {lastSign ? ` · last activity ${relativeTime(lastSign, now)}` : ""}
          {` · checked ${relativeTime(observation.observedAt, now)}`}
        </p>
        </div>
      </div>

      <div className="space-y-4 rounded-b-2xl border-t border-surface-border bg-surface px-5 py-4 text-xs">
        {progress ? <ClaudeProgress progress={progress} agentLabel={agentLabel} now={now} /> : null}

        {jobs?.length ? (
          <div>
            <h4 className="flex flex-wrap items-baseline justify-between gap-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              <span>Steps of the run</span>
              {run?.title ? <span className="min-w-0 truncate font-normal normal-case tracking-normal">{run.title}</span> : null}
            </h4>
            <div className="mt-2">
              <RunSteps jobs={jobs} now={now} />
            </div>
          </div>
        ) : !run ? (
          <p className="text-muted-foreground">
            {observation.actionsVisible
              ? runsUnread
                ? "Kairen could not read the runs just now; it reads them again on its next check."
                : "No run found for this hand-over yet."
              : observation.runner
                ? `Kairen cannot read GitHub Actions on its runner repository ${observation.runner}. Give its GitHub App (or token) the Actions: Read and write permission there to see the run.`
                : "Kairen cannot read GitHub Actions on this repository. Give its GitHub App (or token) the Actions: Read-only permission to see the run."}
          </p>
        ) : null}

        {comment ? (
          <div>
            <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              What the agent reports{comment.tasks.length ? ` · ${done}/${comment.tasks.length} done` : ""}
              <span className="font-normal normal-case tracking-normal"> · updated {relativeTime(comment.updatedAt, now)}</span>
            </h4>
            <p className="mt-1 font-medium text-foreground">{comment.headline}</p>
            {comment.tasks.length > 0 ? (
              <ul className="mt-1 space-y-0.5">
                {comment.tasks.map((task, index) => (
                  <li key={`${index}:${task.text}`} className="flex gap-2 leading-5">
                    <span className={cx("shrink-0", task.done ? "text-success-strong" : "text-muted")}>{task.done ? "✓" : "○"}</span>
                    <span className={task.done ? "text-muted-foreground" : "text-foreground"}>{task.text}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="mt-1 flex flex-wrap gap-x-3">
              {comment.lines.length > 0 ? (
                <details className="w-full">
                  <summary className="cursor-pointer text-accent-strong">Full message</summary>
                  <div className="mt-1 max-h-64 space-y-1 overflow-y-auto rounded-md bg-surface-alt px-2.5 py-2 leading-5 text-foreground">
                    {comment.lines.map((text, index) => (
                      <p key={index}>{text}</p>
                    ))}
                  </div>
                </details>
              ) : null}
              <ExternalLink href={comment.url}>Comment on GitHub ↗</ExternalLink>
              {comment.links
                .filter((link) => !/\/actions\/runs\//.test(link.url) || !run)
                .slice(0, 4)
                .map((link) => (
                  <ExternalLink key={link.url} href={link.url}>
                    {link.text} ↗
                  </ExternalLink>
                ))}
            </p>
          </div>
        ) : null}

        {commits.length > 0 ? (
          <div>
            <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Pushed{observation.branch ? (
                <>
                  {" to "}
                  <code className="font-mono normal-case tracking-normal">{observation.branch}</code>
                </>
              ) : null}
            </h4>
            <ul className="mt-1 space-y-0.5">
              {commits.map((commit) => (
                <li key={commit.sha} className="flex items-baseline gap-2 leading-5">
                  <a href={commit.url} target="_blank" rel="noreferrer" className="shrink-0 font-mono text-[11px] text-accent-strong hover:underline">
                    {commit.sha.slice(0, 7)}
                  </a>
                  <span className="min-w-0 truncate text-foreground">{commit.message}</span>
                  <span className="shrink-0 text-muted-foreground">{relativeTime(commit.at, now)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <p className="text-muted-foreground">
          <span className="font-semibold uppercase tracking-wide text-[11px]">Next · </span>
          {correction
            ? observation.runner
              ? `When ${agentLabel} is done, the runner pushes its commits to PR #${correction.pullRequest}${observation.branch ? ` (${observation.branch})` : ""} and posts the agent's summary there; Kairen then runs CI, QA and code review on the pull request again.`
              : `${agentLabel} pushes its fixes to PR #${correction.pullRequest}; Kairen picks them up on its own and runs CI, QA and code review again.`
            : observation.runner
              ? `When ${agentLabel} is done, the runner pushes its commits${observation.branch ? ` to ${observation.branch}` : ""}, opens the pull request and posts the agent's summary on the thread.`
              : comment
                ? `${agentLabel} opens the pull request; Kairen picks it up on its own.`
                : `${agentLabel} comments on the thread as it works and opens the pull request; Kairen picks it up on its own.`}
        </p>

        {children}

        {observation.errors.length > 0 ? <p className="text-[11px] text-muted-foreground">Could not read: {observation.errors.join(" · ")}</p> : null}
      </div>
    </section>
  );
}

const minutes = (ms: number) => `${Math.round(ms / 60_000)} min`;

/**
 * How to get a stuck agent moving again: what the Coordinator does about it
 * on its own, and the same two moves by hand — hand the task over again, or
 * open the pull request from the branch the agent pushed its work to.
 */
export function DevelopmentUnblock({
  dispatch,
  observation,
  agentLabel,
  hasPullRequest,
  now,
  handOver,
  openPullRequest,
}: {
  dispatch: DevelopmentDispatchRecord;
  observation?: DevelopmentObservation;
  agentLabel: string;
  hasPullRequest: boolean;
  now: number;
  handOver: () => Promise<ActionState>;
  openPullRequest: () => Promise<ActionState>;
}) {
  const supervision = dispatch.supervision;
  const attempt = dispatch.attempt ?? 1;
  const branch = !hasPullRequest && observation?.commits.length ? observation.branch : undefined;
  const waiting = supervision?.waitUntil && Date.parse(supervision.waitUntil) > now ? supervision.waitUntil : undefined;
  const next = attempt < AUTOMATIC_HAND_OVERS ? "it hands the task over again once, then asks you" : "it asks you (it already handed the task over again)";
  // What the person needs to know now, when there is something; otherwise the rules stay a click away.
  let notice: string | undefined;
  if (dispatch.again) notice = `A new hand-over to ${agentLabel} is on its way (${dispatch.again.by === "human" ? "you asked for it" : "the Coordinator asked for it"}).`;
  else if (supervision?.decisionId) notice = "The Coordinator could not get the agent moving on its own and asks for your decision above.";
  else if (waiting) notice = `You chose to keep waiting: the Coordinator looks at ${agentLabel} again in ${duration(new Date(now).toISOString(), waiting, now)}.`;
  const rules = observation?.runner
    ? // Kairen's runner: a run in progress is working until its own time limit, and runs Kairen cannot read are waited for.
      `It waits while the run on ${observation.runner} is going. If the run fails, if Kairen reads the runs and none shows ${minutes(SILENT_AFTER_MS)} after the hand-over, or if it still cannot read them ${Math.round(RUNNER_BOUND_MS / 3_600_000)} h after it, ${next}; the runner opens the pull request itself.`
    : `If its run fails, if nothing shows ${minutes(SILENT_AFTER_MS)} after the hand-over, or if it stops making progress for ${minutes(STALLED_AFTER_MS)}, ${next}; if the agent pushed its work without opening the pull request, it opens it.`;
  return (
    <div className="border-t border-surface-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground">
          <span className="text-[11px] font-semibold uppercase tracking-wide">Supervision · </span>
          The Coordinator checks every {minutes(SUPERVISION_INTERVAL_MS)}
          {supervision?.checkedAt && !supervision.decisionId && !dispatch.again ? `, last ${relativeTime(supervision.checkedAt, now)}` : ""}
          {attempt > 1 ? ` · hand-over ${attempt} for this ${dispatch.round > 0 ? "round" : "task"}` : ""}
        </p>
        {!dispatch.again ? (
          <div className="flex flex-wrap items-start gap-2">
            <ActionButton
              action={handOver}
              label="Hand over again"
              pendingLabel="Handing over…"
              size="sm"
              confirm={`Post the task again for ${agentLabel}? Do it when the agent never started, failed or stopped; a run still going would work alongside the new one.`}
            />
            {branch ? <ActionButton action={openPullRequest} label={`Open the pull request from ${branch}`} pendingLabel="Opening…" size="sm" confirm={`Open a pull request from ${branch} into the base branch? QA and review then validate it as usual.`} /> : null}
          </div>
        ) : null}
      </div>
      {notice ? <p className="mt-1.5 font-medium leading-5 text-warning-strong">{notice}</p> : null}
      <details className="mt-1">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">When does it step in?</summary>
        <p className="mt-1 leading-5 text-muted-foreground">{rules}</p>
      </details>
    </div>
  );
}
