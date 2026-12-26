import type { KnownProvider } from "@/lib/ai-providers";
import type { AgentRole, ISODateTime } from "./types";

/**
 * Who pays for the missions. `api`: the providers entered in Settings, by their keys. `plan`: the
 * owner's Claude plan, on Kairen's runner, never a key.
 */
export type AiMode = "api" | "plan";

/** A key entered in Kairen, sealed (`secret-box.ts`). `hint` is its last four characters: the key itself is never shown again. */
export interface StoredKey {
  sealed: string;
  hint: string;
  updatedAt: ISODateTime;
}

/** How this deployment reaches its models: one record, shared by everyone who signs in. */
export interface AiConnectionRecord {
  mode: AiMode;
  keys: Partial<Record<KnownProvider, StoredKey>>;
  /** Another service that speaks OpenAI's API, entered in Settings: its address, its models, and its key when it asks for one. */
  compatible?: { url: string; models: string[]; key?: StoredKey };
  updatedAt: ISODateTime;
}

/** What runs a step again once its answer is there: an operation of `PlanDesk.on`, and what it takes. */
export interface PlanResume {
  operation: "mission" | "description" | "project" | "documentation" | "backlog" | "exploration" | "command";
  args: (string | number | null)[];
}

/** One model call, as Kairen's runner gives it to Claude Code. */
export interface PlanCallRequest {
  model: string;
  effort?: string;
  system: string;
  prompt: string;
  /** The JSON the answer must match; absent: free text. */
  schema?: unknown;
  /** The most web searches; absent: no web. */
  webSearches?: number;
  /** Images the runner downloads for Claude Code to look at. */
  images?: string[];
  /** The answer's ceiling, in tokens. */
  maxOutputTokens?: number;
  timeoutSeconds: number;
}

export interface PlanCall {
  /** `<purpose>#<n>`: the same call each time the step runs again. */
  key: string;
  request: PlanCallRequest;
  askedAt: ISODateTime;
  answer?: { text: string; usage?: unknown; sources?: { url: string; title?: string }[]; at: ISODateTime };
  failure?: string;
}

/**
 * A step of the missions' work that waits for the owner's Claude plan: its
 * model calls, answered one by one by Kairen's runner. The step runs again
 * from its start after each answer, and the calls already answered are given
 * back to it (`plan-tasks.ts`).
 */
export interface PlanTask {
  id: string;
  /** What the step is, e.g. `mission:<id>:product_owner`: one open task for each, so that a step never runs twice at once. */
  scope: string;
  ownerId: string;
  projectId: string;
  role?: AgentRole;
  /** The agent run the step records, the same each time it runs again. */
  runId: string;
  resume: PlanResume;
  calls: PlanCall[];
  /** The GitHub run answering the calls; absent: none, and one is started when a call waits. */
  runner?: { dispatchId: string; tokenHash: string; seenAt: ISODateTime; /** It asked for a call: GitHub no longer queues it. */ started?: true; runUrl?: string };
  /** The plan's usage limit: no run starts before this. */
  limitedUntil?: ISODateTime;
  /** Runs that went silent on the call that waits: another is started once, then the call fails. */
  lostRuns?: number;
  /** A pass is running the answered step: the others leave it alone meanwhile. */
  claimedAt?: ISODateTime;
  /** Times the scheduled pass ran the answered step again without it finishing. */
  resumes?: number;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  revision: number;
}
