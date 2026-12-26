import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * What Claude Code is doing inside Kairen's runner, while it does it.
 *
 * The runner's claude job runs the CLI with `--output-format stream-json`
 * and, every few seconds, posts what the stream added to Kairen
 * (scripts/runner/run-claude.sh, `POST /api/runner/progress`), reduced to
 * what a person follows: the tools Claude calls and on what (a file, a
 * command, a search), its plan (TodoWrite, or TaskCreate/TaskUpdate), its
 * own short narration, and how the session ended. Never a file's content, a
 * command's output or an edit's text: they stay on the runner.
 *
 * Kairen folds each batch into one small `RunnerProgress` per mission —
 * bounded however long Claude works — and the Mission screen reads that. An
 * exploration's deep analysis reports the same way, as the exploration's
 * (`exploration_id` instead of `mission_id`), for the Exploration screen.
 * A batch carries the stream's line numbers, so a batch sent twice (a retry
 * after a timeout) is folded once.
 *
 * The runner proves itself with a token Kairen made for the dispatch: only
 * its hash is stored on the mission, and it is refused once the mission has
 * moved on to another dispatch or the dispatch is older than any run lasts.
 * Whatever the claude job runs (the project's own scripts) could read the
 * token, so everything here is display data, validated and clipped.
 */

// ----- the token --------------------------------------------------------------------

export function progressToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashProgressToken(token) };
}

export function hashProgressToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function progressTokenMatches(token: string, hash: string): boolean {
  const given = Buffer.from(hashProgressToken(token), "hex");
  const stored = Buffer.from(hash, "hex");
  return given.length === stored.length && timingSafeEqual(given, stored);
}

/** A run cannot last longer than this after its dispatch (the claude job's own limit, queueing included): later batches are refused. */
export const PROGRESS_WINDOW_MS = 6 * 60 * 60_000;

// ----- what the runner sends ----------------------------------------------------------

export interface ToolInput {
  path?: string;
  pattern?: string;
  command?: string;
  description?: string;
  url?: string;
  query?: string;
  subject?: string;
  activeForm?: string;
  status?: string;
  taskId?: string;
  todos?: Array<{ content: string; status: string; activeForm?: string }>;
}

/** One entry of the stream, as the runner reduced it; `l` is its line in the stream. */
export type ProgressEvent =
  | { l: number; t: "init"; model?: string }
  | { l: number; t: "text"; text: string; sub?: boolean }
  | { l: number; t: "tool"; id: string; name: string; input: ToolInput; sub?: boolean }
  | { l: number; t: "result"; id: string; error: boolean; task?: string }
  | { l: number; t: "end"; subtype?: string; error?: boolean; turns?: number; cost?: number };

/** Whose hand-over a batch reports on: a mission's, or an exploration's deep analysis. Exactly one is set. */
export interface ProgressOwner {
  missionId?: string;
  explorationId?: string;
}

export interface ProgressBatch extends ProgressOwner {
  dispatchId: string;
  /** The stream lines this batch covers: [from, to). */
  from: number;
  to: number;
  events: ProgressEvent[];
}

export class ProgressBatchError extends Error {}

const MAX_EVENTS = 1000;
const MAX_LINES = 5000;

function clip(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function count(value: unknown, max: number): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max ? value : undefined;
}

function line(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined;
}

function toolInput(raw: unknown): ToolInput {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: ToolInput = {};
  const fields: Array<[keyof ToolInput, number]> = [
    ["path", 300],
    ["pattern", 200],
    ["command", 300],
    ["description", 200],
    ["url", 300],
    ["query", 200],
    ["subject", 200],
    ["activeForm", 200],
    ["status", 20],
    ["taskId", 40],
  ];
  for (const [key, max] of fields) {
    const value = clip(input[key], max);
    if (value) (out as Record<string, unknown>)[key] = value;
  }
  if (Array.isArray(input.todos)) {
    out.todos = input.todos
      .slice(0, 50)
      .map((todo) => (todo && typeof todo === "object" ? (todo as Record<string, unknown>) : {}))
      .map((todo) => ({ content: clip(todo.content, 200) ?? "", status: clip(todo.status, 20) ?? "pending", ...(clip(todo.activeForm, 200) ? { activeForm: clip(todo.activeForm, 200)! } : {}) }))
      .filter((todo) => todo.content);
  }
  return out;
}

function progressEvent(raw: unknown, from: number, to: number): ProgressEvent | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const event = raw as Record<string, unknown>;
  const l = line(event.l);
  if (l === undefined || l < from || l >= to) return undefined;
  const sub = event.sub === true ? { sub: true } : {};
  switch (event.t) {
    case "init": {
      const model = clip(event.model, 80);
      return { l, t: "init", ...(model ? { model } : {}) };
    }
    case "text": {
      const text = clip(event.text, 400);
      return text ? { l, t: "text", text, ...sub } : undefined;
    }
    case "tool": {
      const id = clip(event.id, 100);
      const name = clip(event.name, 80);
      if (!id || !name || !/^[A-Za-z0-9_.:-]+$/.test(name)) return undefined;
      return { l, t: "tool", id, name, input: toolInput(event.input), ...sub };
    }
    case "result": {
      const id = clip(event.id, 100);
      const task = clip(event.task, 40);
      return id ? { l, t: "result", id, error: event.error === true, ...(task ? { task } : {}) } : undefined;
    }
    case "end": {
      const subtype = clip(event.subtype, 40);
      const turns = count(event.turns, 100_000);
      const cost = count(event.cost, 100_000);
      return { l, t: "end", ...(subtype ? { subtype } : {}), ...(event.error === true ? { error: true } : {}), ...(turns !== undefined ? { turns } : {}), ...(cost !== undefined ? { cost } : {}) };
    }
    default:
      return undefined;
  }
}

/** The runner's POST body, checked and clipped; throws `ProgressBatchError` for a body that is not one. */
export function parseProgressBatch(body: unknown): ProgressBatch {
  if (!body || typeof body !== "object") throw new ProgressBatchError("Expected a JSON object");
  const raw = body as Record<string, unknown>;
  const id = (value: unknown) => (typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) ? value : undefined);
  const missionId = id(raw.mission_id);
  const explorationId = id(raw.exploration_id);
  const dispatchId = typeof raw.dispatch_id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(raw.dispatch_id) ? raw.dispatch_id : undefined;
  const from = line(raw.from);
  const to = line(raw.to);
  const both = raw.mission_id !== undefined && raw.exploration_id !== undefined;
  if (!dispatchId || both || !(missionId || explorationId)) throw new ProgressBatchError("dispatch_id and either mission_id or exploration_id are required");
  if (from === undefined || to === undefined || to < from || to - from > MAX_LINES) throw new ProgressBatchError("from and to must be the batch's stream lines");
  if (!Array.isArray(raw.events) || raw.events.length > MAX_EVENTS) throw new ProgressBatchError(`events must be a list of at most ${MAX_EVENTS}`);
  const events = raw.events.map((event) => progressEvent(event, from, to)).filter((event): event is ProgressEvent => Boolean(event));
  return { ...(missionId ? { missionId } : { explorationId }), dispatchId, from, to, events };
}

// ----- what Kairen keeps --------------------------------------------------------------

export type ActionKind = "read" | "search" | "edit" | "command" | "web" | "agent" | "other";

export interface ProgressAction {
  /** The tool call's id, to attach its result. */
  id: string;
  at: string;
  kind: ActionKind;
  /** "Editing src/app/page.tsx", "Running npm test". */
  text: string;
  /** Called and not answered yet. */
  running: boolean;
  error?: boolean;
  /** Called by a sub-agent Claude started. */
  sub?: boolean;
}

export interface PlanItem {
  /** TaskCreate's task id, when the plan is kept with tasks. */
  id?: string;
  text: string;
  /** "Running the tests": the item's wording while in progress. */
  active?: string;
  status: "pending" | "in_progress" | "completed";
}

export interface RunnerProgress extends ProgressOwner {
  dispatchId: string;
  startedAt: string;
  updatedAt: string;
  /** Stream lines folded so far: a batch's events below it were already folded. */
  lines: number;
  model?: string;
  /** Claude's own plan, as it keeps it. */
  plan: PlanItem[];
  /** The latest calls, oldest first. */
  recent: ProgressAction[];
  /** Claude's latest words between its calls. */
  note?: { text: string; at: string };
  counts: { tools: number; commands: number; failedCommands: number; files: string[] };
  /** Ids of TaskCreate calls waiting for their task id, with the plan item they made. */
  creating: Record<string, number>;
  end?: { at: string; error: boolean; subtype?: string; turns?: number; cost?: number };
}

const RECENT = 30;
const FILES = 200;
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const PLAN_TOOLS = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList"]);
const STATUSES = new Set(["pending", "in_progress", "completed"]);

function status(value: string | undefined): PlanItem["status"] {
  return value && STATUSES.has(value) ? (value as PlanItem["status"]) : "pending";
}

function quoted(text: string, max = 80): string {
  return `“${text.length > max ? `${text.slice(0, max - 1)}…` : text}”`;
}

/** A tool call in a few words, and what kind of work it is. */
export function describeTool(name: string, input: ToolInput): { kind: ActionKind; text: string } {
  const path = input.path;
  switch (name) {
    case "Read":
      return { kind: "read", text: path ? `Reading ${path}` : "Reading a file" };
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return { kind: "edit", text: path ? `Editing ${path}` : "Editing a file" };
    case "Write":
      return { kind: "edit", text: path ? `Writing ${path}` : "Writing a file" };
    case "Bash": {
      if (input.description) return { kind: "command", text: input.description };
      return { kind: "command", text: input.command ? `Running ${input.command.split("\n")[0]}` : "Running a command" };
    }
    case "Grep":
      return { kind: "search", text: input.pattern ? `Searching the code for ${quoted(input.pattern)}` : "Searching the code" };
    case "Glob":
      return { kind: "search", text: input.pattern ? `Looking for files matching ${input.pattern}` : "Looking for files" };
    case "WebFetch":
      return { kind: "web", text: input.url ? `Reading ${input.url}` : "Reading a web page" };
    case "WebSearch":
      return { kind: "web", text: input.query ? `Searching the web for ${quoted(input.query)}` : "Searching the web" };
    case "Agent":
    case "Task":
      return { kind: "agent", text: input.description ? `Delegating: ${input.description}` : "Delegating to a sub-agent" };
    default:
      return { kind: "other", text: `Using ${name.replace(/^mcp__/, "").replace(/__/g, " › ")}` };
  }
}

function fresh(batch: ProgressBatch, now: string): RunnerProgress {
  const owner = batch.missionId ? { missionId: batch.missionId } : { explorationId: batch.explorationId };
  return { ...owner, dispatchId: batch.dispatchId, startedAt: now, updatedAt: now, lines: 0, plan: [], recent: [], counts: { tools: 0, commands: 0, failedCommands: 0, files: [] }, creating: {} };
}

function planTool(progress: RunnerProgress, event: Extract<ProgressEvent, { t: "tool" }>): void {
  const { input } = event;
  if (event.name === "TodoWrite" && input.todos) {
    progress.plan = input.todos.map((todo) => ({ text: todo.content, status: status(todo.status), ...(todo.activeForm ? { active: todo.activeForm } : {}) }));
    progress.creating = {};
  } else if (event.name === "TaskCreate" && input.subject) {
    // Claude Code numbers tasks 1, 2, 3…: the id until the result says otherwise.
    if (progress.plan.some((item) => !item.id)) progress.plan = [];
    progress.plan.push({ id: String(progress.plan.length + 1), text: input.subject, status: "pending", ...(input.activeForm ? { active: input.activeForm } : {}) });
    progress.creating[event.id] = progress.plan.length - 1;
  } else if (event.name === "TaskUpdate" && input.taskId) {
    const index = progress.plan.findIndex((item) => item.id === input.taskId);
    if (index < 0) return;
    if (input.status === "deleted") {
      progress.plan.splice(index, 1);
      return;
    }
    const item = progress.plan[index];
    if (input.status) item.status = status(input.status);
    if (input.subject) item.text = input.subject;
    if (input.activeForm) item.active = input.activeForm;
  }
}

function apply(progress: RunnerProgress, event: ProgressEvent, at: string): void {
  switch (event.t) {
    case "init":
      if (event.model) progress.model = event.model;
      return;
    case "text":
      if (!event.sub) progress.note = { text: event.text, at };
      return;
    case "tool": {
      progress.counts.tools += 1;
      if (PLAN_TOOLS.has(event.name)) {
        planTool(progress, event);
        return;
      }
      const { kind, text } = describeTool(event.name, event.input);
      if (event.name === "Bash") progress.counts.commands += 1;
      if (EDIT_TOOLS.has(event.name) && event.input.path && !progress.counts.files.includes(event.input.path) && progress.counts.files.length < FILES) progress.counts.files.push(event.input.path);
      progress.recent.push({ id: event.id, at, kind, text, running: true, ...(event.sub ? { sub: true } : {}) });
      if (progress.recent.length > RECENT) progress.recent.splice(0, progress.recent.length - RECENT);
      return;
    }
    case "result": {
      const creating = progress.creating[event.id];
      if (creating !== undefined) {
        if (event.task && progress.plan[creating]) progress.plan[creating].id = event.task;
        delete progress.creating[event.id];
      }
      const action = progress.recent.find((entry) => entry.id === event.id);
      if (!action) return;
      action.running = false;
      if (event.error) {
        action.error = true;
        if (action.kind === "command") progress.counts.failedCommands += 1;
      }
      return;
    }
    case "end":
      progress.end = { at, error: Boolean(event.error), ...(event.subtype ? { subtype: event.subtype } : {}), ...(event.turns !== undefined ? { turns: event.turns } : {}), ...(event.cost !== undefined ? { cost: event.cost } : {}) };
      for (const action of progress.recent) action.running = false;
      return;
  }
}

/**
 * The progress with a batch folded in. A batch of another dispatch starts
 * afresh (a new hand-over); lines already folded are skipped.
 */
export function foldProgress(current: RunnerProgress | undefined, batch: ProgressBatch, now: string): RunnerProgress {
  const same = current && current.dispatchId === batch.dispatchId && current.missionId === batch.missionId && current.explorationId === batch.explorationId;
  const progress: RunnerProgress = same ? structuredClone(current) : fresh(batch, now);
  for (const event of batch.events) if (event.l >= progress.lines) apply(progress, event, now);
  progress.lines = Math.max(progress.lines, batch.to);
  progress.updatedAt = now;
  return progress;
}

// ----- reading it -------------------------------------------------------------------

/** The plan item Claude is on, else the next one to do. */
export function currentPlanItem(progress: RunnerProgress): PlanItem | undefined {
  return progress.plan.find((item) => item.status === "in_progress");
}

/** The share of Claude's plan completed, 0 to 100; none when it keeps no plan. */
export function planPercent(progress: Pick<RunnerProgress, "plan"> | undefined): number | undefined {
  const plan = progress?.plan ?? [];
  return plan.length ? Math.round((plan.filter((item) => item.status === "completed").length / plan.length) * 100) : undefined;
}

/** What Claude is doing right now: its call still running, else its latest one. */
export function latestAction(progress: RunnerProgress): ProgressAction | undefined {
  const main = progress.recent.filter((action) => !action.sub);
  const running = (actions: ProgressAction[]) => actions.filter((action) => action.running).at(-1);
  return running(main) ?? running(progress.recent) ?? main.at(-1) ?? progress.recent.at(-1);
}
