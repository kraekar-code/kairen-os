import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { CouncilLogger } from "@/lib/council/logger";
import { ModelCallError, type ConfiguredModel, type DeferredAnswer, type GatewayRequest } from "@/lib/council/providers";
import type { AiMode, PlanCall, PlanCallRequest, PlanResume, PlanTask } from "./domain/ai";
import type { AgentRole } from "./domain/types";
import { GitHubError } from "./github/port";
import { runnerDispatchRefusal, runnerReadiness, type AnswerRunner, type AnswerRunnerInputs } from "./github/runner";
import { hashProgressToken, progressToken, progressTokenMatches } from "./runner-progress";
import { RevisionConflictError, type ControlStore } from "./store/store";
import { runnerUsageFigures } from "./usage";
import { errorMessage } from "@/lib/error-message";

/**
 * The missions on the owner's Claude plan, without an API key. A model call
 * cannot be answered while the request that needs it waits: Claude Code
 * answers it on Kairen's runner (.github/workflows/kairen-answer.yml), which
 * takes minutes. So a step that calls a model runs inside `PlanStep.run`:
 *
 * 1. the call is stored on the step's plan task, a run is started on the
 *    runner, and the step stops there with `PlanPendingError`;
 * 2. the runner posts the answer, and the step runs again from its start: the
 *    calls already answered are given back to it, in the same order. What it
 *    writes before its last call is written again: its ids and start time
 *    stay the same (`stableId`, `startedAt`);
 * 3. it goes on to its next call, or finishes, which closes the task.
 *
 * One task is open per scope, so that running a step again, however often and
 * from wherever, never asks the same thing twice. The run waits a little for
 * the step's next call: a step of several calls takes one GitHub run.
 *
 * In this mode no call of the missions ever reaches an API: one made outside
 * a step is refused. Only Veqi, who answers live, uses the owner's keys.
 */

export const PLAN_RUNNING = "Running on your Claude plan, on Kairen's runner";

/** The step stopped: its answer comes later, and it runs again then. Not a failure. */
export class PlanPendingError extends Error {
  constructor(message = `${PLAN_RUNNING}: this takes a few minutes, and the result appears here by itself`) {
    super(message);
    this.name = "PlanPendingError";
  }
}

export interface PlanStepKey {
  /** What the step is: one task is open for it at a time. */
  scope: string;
  ownerId: string;
  projectId: string;
  role?: AgentRole;
  /** What runs the step again. */
  resume: PlanResume;
}

export interface PlanStep {
  /** `new`: nothing asked yet. `waiting`: the runner has a call to answer. `answered`: run it again now. */
  state: "new" | "waiting" | "answered";
  /** The step's agent run: the same each time it runs again. */
  runId: string;
  startedAt: string;
  /** With `waiting`: what to say about it. */
  message?: string;
  /** Throws `PlanPendingError` when the step stops for an answer; any other error, and success, close the task. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** Forgets the task: what it was asked no longer matters. */
  drop(): Promise<void>;
}

export interface PlanDeskOptions {
  store: ControlStore;
  mode: () => AiMode;
  runner?: AnswerRunner;
  now: () => Date;
  newId: () => string;
  logger?: CouncilLogger;
}

interface StepContext {
  calls: PlanCall[];
  /** How many calls of each purpose this run of the step has made. */
  counts: Map<string, number>;
  asked: PlanCall[];
  stop: () => void;
  runId: string;
  startedAt: string;
  ids: number;
}

export type RunnerOutcome = "accepted" | "invalid" | "unauthorized" | "gone";

/** A usage limit whose end the CLI does not say is tried again after this. */
const LIMIT_RETRY_MS = 30 * 60_000;
/** A run nobody heard from since its dispatch: GitHub may have queued it this long. */
const QUEUE_MS = 45 * 60_000;
/** What a run may take beyond its call's own time limit. */
const RUN_MARGIN_MS = 10 * 60_000;
/** An answered step nothing ran again (its background work was lost) is run again after this. */
const RESUME_AFTER_MS = 3 * 60_000;
/** How long a pass keeps an answered step to itself: past a serverless function's own limit, it was lost. */
const CLAIM_MS = 6 * 60_000;
const MAX_RESUMES = 5;
/** A task nobody took up for this long belongs to a step that no longer exists. */
const ABANDONED_MS = 24 * 60 * 60_000;
const READY_MS = 10 * 60_000;
const ANSWER_CHARS = 400_000;

export const NO_ANSWER_RUNNER = "the missions run on your Claude plan, which needs Kairen's runner (Settings, AI connection says what is missing)";

export class PlanDesk {
  private readonly steps = new AsyncLocalStorage<StepContext | "live">();
  private readonly operations = new Map<PlanResume["operation"], (...args: PlanResume["args"]) => Promise<unknown>>();
  private readyUntil = 0;

  constructor(private readonly options: PlanDeskOptions) {}

  get active(): boolean {
    return this.options.mode() === "plan";
  }

  /** What runs an operation's steps again. */
  on(operation: PlanResume["operation"], run: (...args: PlanResume["args"]) => Promise<unknown>): void {
    this.operations.set(operation, run);
  }

  /** Work done for Veqi, who answers live: its calls go to the owner's own keys. */
  live<T>(work: () => Promise<T>): Promise<T> {
    return this.steps.run("live", work);
  }

  /** The next id of the step running here, the same each time it runs again; undefined outside a step. */
  stableId(): string | undefined {
    const context = this.context();
    if (!context) return undefined;
    context.ids += 1;
    const hex = createHash("sha256").update(`${context.runId}:${context.ids}`).digest("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  }

  /** When the step running here started, however often it ran again since; undefined outside a step. */
  startedAt(): string | undefined {
    return this.context()?.startedAt;
  }

  private context(): StepContext | undefined {
    const context = this.steps.getStore();
    return context === "live" ? undefined : context;
  }

  /** What the project's open steps wait for, by scope: shown where the result will appear. */
  async pending(projectId: string): Promise<{ scope: string; role?: AgentRole; message: string }[]> {
    if (!this.active) return [];
    return (await this.options.store.listPlanTasks()).filter((task) => task.projectId === projectId).map((task) => ({ scope: task.scope, ...(task.role ? { role: task.role } : {}), message: waitingMessage(task) }));
  }

  /** Whether the runner can answer, and what it lacks (Settings, AI connection). */
  async readiness(): Promise<{ status: "ready" | "blocked"; message: string; url?: string }> {
    if (!this.options.runner) return { status: "blocked", message: "Kairen has no runner: connect GitHub, set KAIREN_RUNNER_REPOSITORY and KAIREN_PUBLIC_URL, then come back here." };
    const setup = await runnerReadiness(this.options.runner, "answers");
    if (setup.status !== "blocked") return { status: "ready", message: setup.status === "ready" && setup.unchecked ? "The runner is in place, but Kairen may not read its secrets: check yourself that CLAUDE_CODE_OAUTH_TOKEN is there." : "Ready: the runner and the secret are in place." };
    return { status: "blocked", message: setup.message, ...(setup.url ? { url: setup.url } : {}) };
  }

  /** The step as it stands. On API keys it only runs its work. */
  async step(key: PlanStepKey): Promise<PlanStep> {
    // Within a step already: what it asks belongs to that one.
    if (!this.active || this.context()) return { state: "new", runId: this.stableId() ?? this.options.newId(), startedAt: this.startedAt() ?? this.now(), run: (work) => work(), drop: async () => {} };
    const task = await this.options.store.getPlanTaskByScope(key.scope);
    const runId = task?.runId ?? this.options.newId();
    const waiting = task?.calls.some((call) => !settled(call));
    return {
      state: !task ? "new" : waiting ? "waiting" : "answered",
      runId,
      startedAt: task?.createdAt ?? this.now(),
      ...(task && waiting ? { message: waitingMessage(task) } : {}),
      run: (work) => this.run(key, runId, task, work),
      drop: async () => {
        if (task) await this.options.store.deletePlanTask(task.id);
      },
    };
  }

  /** `ModelGateway.defer`: the stored answer of a step's call, a wait that never ends for a new one, a refusal outside a step. */
  async defer(configured: ConfiguredModel, request: GatewayRequest<unknown>): Promise<DeferredAnswer | undefined> {
    // Veqi answers live, on the owner's own keys, whoever pays for the missions.
    if (!this.active || request.trace?.role === "assistant" || this.steps.getStore() === "live") return undefined;
    const context = this.context();
    if (!context) {
      // Retryable: work the owner's API keys started before they chose the plan runs again there, as a step.
      throw new ModelCallError("This needs an API key, and Kairen runs on your Claude plan (Settings, AI connection)", { code: "model_not_configured", provider: configured.provider, model: configured.model, retryable: true });
    }
    const purpose = request.trace?.purpose ?? request.response?.name ?? (request.webSearch ? "web_research" : "text");
    const count = (context.counts.get(purpose) ?? 0) + 1;
    context.counts.set(purpose, count);
    const key = `${purpose}#${count}`;
    const call = context.calls.find((candidate) => candidate.key === key);
    if (call?.answer) {
      const usage = runnerUsageFigures(call.answer.usage, {});
      return {
        text: call.answer.text,
        usage: usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cacheReadTokens, cacheWriteInputTokens: usage.cacheWriteTokens } : {},
        ...(call.answer.sources ? { sources: call.answer.sources } : {}),
      };
    }
    if (call?.failure) throw new ModelCallError(call.failure, { code: "provider_error", provider: configured.provider, model: configured.model, retryable: TRANSIENT.test(call.failure) });
    if (!call) context.asked.push({ key, request: planRequest(configured, request), askedAt: this.now() });
    context.stop();
    // Never settles: whatever catches errors around this call must not take the wait for a failure.
    return new Promise(() => {});
  }

  private async run<T>(key: PlanStepKey, runId: string, task: PlanTask | undefined, work: () => Promise<T>): Promise<T> {
    if (task?.calls.some((call) => !settled(call))) throw new PlanPendingError(waitingMessage(task));
    // One pass at a time runs an answered step; the others find it taken.
    if (task && !(await this.change(task.id, (current) => (current.claimedAt && this.clock() - Date.parse(current.claimedAt) < CLAIM_MS ? undefined : { ...current, claimedAt: this.now() })))) {
      throw new PlanPendingError();
    }
    let stop!: () => void;
    const stopped = new Promise<"stopped">((resolve) => (stop = () => resolve("stopped")));
    const context: StepContext = { calls: task?.calls ?? [], counts: new Map(), asked: [], stop, runId, startedAt: task?.createdAt ?? this.now(), ids: 0 };
    let result: "stopped" | { value: T };
    try {
      result = await Promise.race([this.steps.run(context, work).then((value) => ({ value })), stopped]);
    } catch (error) {
      if (task) await this.options.store.deletePlanTask(task.id);
      throw error;
    }
    if (result !== "stopped") {
      if (task) await this.options.store.deletePlanTask(task.id);
      return result.value;
    }
    // Calls made side by side are asked together.
    await new Promise((resolve) => setImmediate(resolve));
    if (context.asked.length > 0) await this.ask(key, runId, context.asked);
    throw new PlanPendingError();
  }

  /** Stores the calls, and starts a run on the runner unless one is still there to take them. */
  private async ask(key: PlanStepKey, runId: string, asked: PlanCall[]): Promise<void> {
    const at = this.now();
    const { scope, ownerId, projectId, role, resume } = key;
    const { task, created } = await this.options.store.openPlanTask({ id: this.options.newId(), scope, ownerId, projectId, ...(role ? { role } : {}), runId, resume, calls: asked, createdAt: at, updatedAt: at, revision: 1 });
    if (!created) {
      const saved = await this.change(task.id, (current) => {
        const added = asked.filter((call) => !current.calls.some((known) => known.key === call.key));
        return added.length ? { ...current, calls: [...current.calls, ...added], lostRuns: 0, claimedAt: undefined, resumes: 0 } : undefined;
      });
      if (!saved) return;
    }
    const refusal = await this.start(task.id);
    if (!refusal) return;
    await this.options.store.deletePlanTask(task.id);
    throw new Error(refusal);
  }

  /** Starts a run for the task's waiting call when none is there; why GitHub or the runner refused, if it did. */
  private async start(taskId: string): Promise<string | undefined> {
    const { runner } = this.options;
    if (!runner) return NO_ANSWER_RUNNER;
    const token = progressToken();
    const dispatchId = `t${this.options.newId().replace(/[^A-Za-z0-9]/g, "").slice(0, 16).padEnd(16, "0")}`;
    const claimed = await this.change(taskId, (current) => {
      if (current.runner || !current.calls.some((call) => !settled(call)) || this.limited(current)) return undefined;
      return { ...current, limitedUntil: undefined, runner: { dispatchId, tokenHash: token.hash, seenAt: this.now() } };
    });
    if (claimed?.runner?.dispatchId !== dispatchId) return undefined;
    let refusal: string | undefined;
    try {
      if (this.clock() > this.readyUntil) {
        const ready = await runnerReadiness(runner, "answers");
        if (ready.status === "blocked") refusal = ready.message;
        else this.readyUntil = this.clock() + READY_MS;
      }
      const inputs: AnswerRunnerInputs = { dispatch_id: dispatchId, task_id: taskId, task_url: runner.taskUrl, progress_token: token.token };
      if (!refusal) await runner.github.dispatchWorkflow(runner.config.workflow, runner.config.ref, inputs);
    } catch (error) {
      this.readyUntil = 0;
      refusal = (error instanceof GitHubError ? runnerDispatchRefusal(runner.config, error) : undefined) ?? `Kairen could not start its runner: ${errorMessage(error)}`;
    }
    if (refusal) await this.change(taskId, (current) => (current.runner?.dispatchId === dispatchId ? { ...current, runner: undefined } : undefined));
    return refusal;
  }

  // ----- the runner's side (/api/runner/task) -------------------------------------------

  /** The call the runner answers next; `wait` while the step works out whether it has another. `leaving` ends the run unless there is one. */
  async next(token: string | undefined, taskId: string, leaving = false): Promise<{ outcome: "unauthorized" | "gone" | "wait" } | { outcome: "ok"; key: string; request: PlanCallRequest }> {
    const task = await this.options.store.getPlanTask(taskId);
    if (!task?.runner || !this.active) return { outcome: "gone" };
    if (!token || !progressTokenMatches(token, task.runner.tokenHash)) return { outcome: "unauthorized" };
    if (await this.abandoned(task)) {
      await this.options.store.deletePlanTask(task.id);
      return { outcome: "gone" };
    }
    const tokenHash = hashProgressToken(token);
    // Read and marked in one write: a call added meanwhile finds the run either still there, or gone and starts another.
    const saved = await this.change(taskId, (current) => {
      if (current.runner?.tokenHash !== tokenHash) return undefined;
      const pending = current.calls.some((call) => !settled(call));
      return { ...current, runner: leaving && !pending ? undefined : { ...current.runner, seenAt: this.now(), started: true } };
    }, false);
    if (!saved) return { outcome: "gone" };
    const call = saved.calls.find((candidate) => !settled(candidate));
    if (call) return { outcome: "ok", key: call.key, request: call.request };
    return { outcome: leaving ? "gone" : "wait" };
  }

  /** The runner's answer to a call, or why there is none. Once per call: the same answer posted again changes nothing. */
  async answer(token: string | undefined, body: unknown): Promise<{ outcome: RunnerOutcome; resume?: () => Promise<void> }> {
    const raw = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const text = typeof raw.text === "string" ? raw.text.slice(0, ANSWER_CHARS) : "";
    const { task_id: taskId, key, outcome } = raw;
    if (typeof taskId !== "string" || typeof key !== "string" || !["succeeded", "failed", "limited"].includes(outcome as string) || (outcome === "succeeded" && !text.trim())) return { outcome: "invalid" };
    const task = await this.options.store.getPlanTask(taskId);
    const call = task?.calls.find((candidate) => candidate.key === key);
    if (!task?.runner || !call) return { outcome: "gone" };
    if (!token || !progressTokenMatches(token, task.runner.tokenHash)) return { outcome: "unauthorized" };
    if (settled(call)) return { outcome: "accepted" };
    const at = this.now();
    const reason = (typeof raw.reason === "string" ? raw.reason.trim().slice(0, 2000) : "") || "Claude Code gave no reason";
    const sources = Array.isArray(raw.sources) ? raw.sources.flatMap(webSource).slice(0, 40) : [];
    const runUrl = typeof raw.run_url === "string" && /^https:\/\/[^\s"<>]{1,300}$/.test(raw.run_url) ? raw.run_url : undefined;
    const saved = await this.change(taskId, (current) => {
      if (current.runner?.dispatchId !== task.runner?.dispatchId) return undefined;
      if (outcome === "limited") return { ...current, runner: undefined, limitedUntil: limitEnd(reason, this.options.now()).toISOString() };
      return {
        ...current,
        lostRuns: 0,
        runner: current.runner && { ...current.runner, seenAt: at, started: true, ...(runUrl ? { runUrl } : {}) },
        calls: current.calls.map((candidate) =>
          candidate.key !== key || settled(candidate)
            ? candidate
            : { ...candidate, ...(outcome === "succeeded" ? { answer: { text, at, ...(raw.usage !== undefined ? { usage: raw.usage } : {}), ...(sources.length ? { sources } : {}) } } : { failure: runUrl ? `${reason} (${runUrl})` : reason }) },
        ),
      };
    });
    if (!saved) return { outcome: "gone" };
    return { outcome: "accepted", resume: () => this.resume(saved) };
  }

  // ----- the scheduled pass ----------------------------------------------------------------

  /** Starts what waited for the plan's limit, replaces or gives up on lost runs, runs again the steps nothing took up. */
  async sweep(): Promise<number> {
    let moved = 0;
    for (const task of await this.options.store.listPlanTasks()) {
      try {
        if (await this.sweepTask(task)) moved += 1;
      } catch (error) {
        this.options.logger?.log("warn", "control.plan_task_failed", { taskId: task.id, scope: task.scope, message: errorMessage(error) });
      }
    }
    return moved;
  }

  private async sweepTask(task: PlanTask): Promise<boolean> {
    if (await this.abandoned(task)) return this.options.store.deletePlanTask(task.id);
    if (!this.active) {
      // Back on API keys: the step runs there, from its start. Its task goes once it has run, so that a pass cut short is taken up by a later one.
      if ((task.resumes ?? 0) >= MAX_RESUMES) return this.options.store.deletePlanTask(task.id);
      const claimed = await this.change(task.id, (current) => (current.claimedAt && this.clock() - Date.parse(current.claimedAt) < CLAIM_MS ? undefined : { ...current, claimedAt: this.now(), resumes: (current.resumes ?? 0) + 1 }));
      if (!claimed) return false;
      try {
        await this.resume(claimed);
      } finally {
        await this.options.store.deletePlanTask(task.id);
      }
      return true;
    }
    const idle = this.clock() - Date.parse(task.updatedAt);
    const waiting = task.calls.find((call) => !settled(call));
    if (!waiting) {
      if (idle < RESUME_AFTER_MS) return false;
      if (idle > ABANDONED_MS || (task.resumes ?? 0) >= MAX_RESUMES) return this.options.store.deletePlanTask(task.id);
      await this.change(task.id, (current) => ({ ...current, resumes: (current.resumes ?? 0) + 1 }));
      await this.resume(task);
      return true;
    }
    if (task.runner) {
      const { started } = task.runner;
      const silent = this.clock() - Date.parse(task.runner.seenAt);
      if (silent < (started ? 0 : QUEUE_MS) + waiting.request.timeoutSeconds * 1000 + RUN_MARGIN_MS) return false;
      const lost = (task.lostRuns ?? 0) + 1;
      if (lost > 1) return this.fail(task, "Kairen's runner went silent twice without answering: its runs are on the runner repository's Actions tab");
      await this.change(task.id, (current) => (current.runner?.dispatchId === task.runner?.dispatchId ? { ...current, runner: undefined, lostRuns: lost } : undefined));
    } else if (this.limited(task)) {
      return false;
    }
    const refusal = await this.start(task.id);
    return refusal ? this.fail(task, refusal) : true;
  }

  private async fail(task: PlanTask, reason: string): Promise<boolean> {
    const saved = await this.change(task.id, (current) => ({ ...current, runner: undefined, calls: current.calls.map((call) => (settled(call) ? call : { ...call, failure: reason })) }));
    if (saved) await this.resume(saved);
    return Boolean(saved);
  }

  private async resume(task: PlanTask): Promise<void> {
    await this.operations.get(task.resume.operation)?.(...task.resume.args);
  }

  /** The mission was cancelled, or no longer exists. */
  private async abandoned(task: PlanTask): Promise<boolean> {
    if (task.resume.operation !== "mission") return false;
    const mission = await this.options.store.getMission(String(task.resume.args[0]));
    return !mission || mission.status === "cancelled";
  }

  private limited(task: PlanTask): boolean {
    return Boolean(task.limitedUntil && Date.parse(task.limitedUntil) > this.clock());
  }

  /** One change to the task as it is now; undefined when it is closed, or `mutate` leaves it. `touch` false: its step did not move. */
  private async change(id: string, mutate: (task: PlanTask) => PlanTask | undefined, touch = true): Promise<PlanTask | undefined> {
    for (let attempt = 0; ; attempt += 1) {
      const current = await this.options.store.getPlanTask(id);
      const next = current && mutate(current);
      if (!next) return undefined;
      try {
        return await this.options.store.updatePlanTask(touch ? { ...next, updatedAt: this.now() } : next);
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || attempt >= 8) throw error;
      }
    }
  }

  private clock(): number {
    return this.options.now().getTime();
  }

  private now(): string {
    return this.options.now().toISOString();
  }
}

const TRANSIENT = /\b(?:429|500|502|503|504|529)\b|overloaded|timed? ?out|went silent|ECONNRESET|ENOTFOUND|network/i;

function settled(call: PlanCall): boolean {
  return Boolean(call.answer || call.failure);
}

function waitingMessage(task: PlanTask): string {
  if (task.limitedUntil && !task.runner) {
    return `Your Claude plan reached its usage limit: this continues by itself after ${task.limitedUntil.slice(0, 16).replace("T", " ")} UTC`;
  }
  return PLAN_RUNNING;
}

/**
 * When the plan's limit ends: the time the CLI gives ("…|1766700000", or
 * "resets 4:19pm (UTC)" and "resets Dec 28, 9am (UTC)": GitHub's machines are
 * on UTC), else in half an hour. Never past a week.
 */
export function limitEnd(reason: string, now: Date): Date {
  const latest = now.getTime() + 7 * 24 * 60 * 60_000;
  const epoch = Number(/\|(\d{10})\b/.exec(reason)?.[1]) * 1000;
  const said = /resets (?:([A-Z][a-z]{2}) (\d{1,2})(?:,| at) )?(\d{1,2})(?::(\d{2}))?([ap])m \(UTC\)/.exec(reason);
  let stamp = epoch;
  if (said) {
    const [, month, day, hour, minute = "0", half] = said;
    const at = new Date(now);
    if (month) at.setUTCMonth("JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(month) / 3, Number(day));
    at.setUTCHours((Number(hour) % 12) + (half === "p" ? 12 : 0), Number(minute) + 1, 0, 0);
    // The next time that comes round: tomorrow for an hour already past, next year for a date.
    if (at <= now) at.setTime(month ? at.setUTCFullYear(at.getUTCFullYear() + 1) : at.getTime() + 24 * 60 * 60_000);
    stamp = at.getTime();
  }
  return new Date(stamp > now.getTime() && stamp <= latest ? stamp : now.getTime() + LIMIT_RETRY_MS);
}

function webSource(value: unknown): { url: string; title?: string }[] {
  const { url, title } = (value ?? {}) as { url?: unknown; title?: unknown };
  if (typeof url !== "string" || !/^https?:\/\/\S{1,2000}$/.test(url)) return [];
  return [{ url, ...(typeof title === "string" && title.trim() ? { title: title.trim().slice(0, 300) } : {}) }];
}

function planRequest(configured: ConfiguredModel, request: GatewayRequest<unknown>): PlanCallRequest {
  return {
    model: configured.model,
    ...(request.reasoningEffort ? { effort: request.reasoningEffort } : {}),
    system: request.system,
    prompt: [request.context, request.user].filter(Boolean).join("\n\n"),
    ...(request.response ? { schema: request.response.schema } : {}),
    ...(request.webSearch ? { webSearches: request.webSearch.maxSearches } : {}),
    ...(request.images?.length ? { images: [...request.images] } : {}),
    ...(request.maxOutputTokens ? { maxOutputTokens: request.maxOutputTokens } : {}),
    // Claude Code starts slower than the API answers.
    timeoutSeconds: Math.min(1500, Math.max(600, Math.round((2 * (request.timeoutMs ?? 240_000)) / 1000))),
  };
}
