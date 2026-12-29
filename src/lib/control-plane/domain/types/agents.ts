import type { ModelProviderId } from "@/lib/ai-providers";
import type { ISODateTime } from "./common";
import type { TokenUsage } from "./runs";

/** The agents' roles, the team and how the owner is reached. */

export const AGENT_ROLES = [
  "coordinator",
  "product_owner",
  "product_design",
  "developer",
  "qa",
  "code_review",
  "merge",
  "release_manager",
  "explorer",
  // Optional: a team saved before it existed has no seat for it and stays valid.
  "business_coach",
  // Optional, like the Business Coach.
  "assistant",
  // Optional auditors: read-only, on demand, their findings go to the backlog.
  "ciso",
  "dpo",
  // Optional: runs an extension's code analyses (`AnalysisExtension.role`); offered only when an extension declares it.
  "architect",
] as const;

export type AgentRole = (typeof AGENT_ROLES)[number];

/** Which system executes a role. A role never names a provider or a model. */
export type AgentProviderId = ModelProviderId | "claude_code" | "codex" | "kairen" | "simulation";

export const AGENT_EFFORTS = ["low", "medium", "high"] as const;

/** How hard the model thinks: more effort costs more tokens and time for better answers on hard problems. */
export type AgentEffort = (typeof AGENT_EFFORTS)[number];

/** One seat on a project's AI team: a role filled by an agent, optionally on a chosen model and effort. */
export interface TeamAssignment {
  role: AgentRole;
  agentId: string;
  /** Registry id for language-model agents, a model ID for coding agents; absent means the agent's default. */
  model?: string;
  /** Absent means the model's own default. Ignored by models that take no effort level. */
  effort?: AgentEffort;
  /**
   * The owner's own guidance for this seat, at most `SEAT_INSTRUCTIONS_MAX_CHARS`
   * characters: added after the role's system prompt, below Kairen's rules and
   * schemas. Never applied to the Merge seat or to the rules-mode Coordinator.
   */
  instructions?: string;
  /** The skills and knowledge given to this role, filled in by the stores when they read a project (`teamWithLibrary`): never saved on the seat. */
  articles?: SeatArticle[];
  /** How Veqi reaches the owner outside Kairen (`agents/communication-preferences.ts`); only ever on the `assistant` seat, absent: the defaults (every channel off). */
  communication?: CommunicationPreferences;
}

/** The channels Veqi can reach the owner on outside Kairen, each enabled on its own. */
export const COMMUNICATION_CHANNELS = ["whatsapp", "sms"] as const;

export type CommunicationChannel = (typeof COMMUNICATION_CHANNELS)[number];

/** A notification's priority, from the most to the least urgent. */
export const NOTIFICATION_PRIORITIES = ["critical", "important", "normal"] as const;

export type NotificationPriority = (typeof NOTIFICATION_PRIORITIES)[number];

/** Where one priority goes: an enabled channel, or the Kairen app, always available. */
export type PreferredChannel = CommunicationChannel | "app";

/** The owner's Communication settings: where and when Veqi reaches them outside Kairen. Settings only: nothing here sends a message. */
export interface CommunicationPreferences {
  /** The connected number, E.164 (`+33612345678`); absent: none connected. */
  number?: string;
  channels: Record<CommunicationChannel, boolean>;
  priorityChannels: Record<NotificationPriority, PreferredChannel>;
  /** `HH:MM` 24-hour times in an IANA timezone. */
  workingHours: { start: string; end: string; timezone: string };
  /** Veqi stays quiet outside the working hours. */
  doNotDisturb: boolean;
  /**
   * Which notification types go to the owner's linked Telegram accounts
   * (`channels/telegram-notifications.ts`); a type absent here takes its
   * default (`defaultTelegramNotifications`): the high-signal ones on.
   */
  telegramNotifications?: Partial<Record<TelegramNotificationType, boolean>>;
}

/**
 * The notification types the owner routes to Telegram one by one: the
 * high-signal ones first (on by default), then the low-signal ones (off by
 * default): a pull request sent back once or twice, and everything else.
 */
export const TELEGRAM_NOTIFICATION_TYPES = ["mission_blocked", "correction_limit", "agent_failure", "pull_request_closed", "cost_limit", "release_ready", "knowledge_update", "review_send_back", "other"] as const;

export type TelegramNotificationType = (typeof TELEGRAM_NOTIFICATION_TYPES)[number];

/** The longest a seat's instructions may be. */
export const SEAT_INSTRUCTIONS_MAX_CHARS = 4000;

/** A `skill` is a way of working to follow; `knowledge` is facts to rely on. */
export const AGENT_ARTICLE_KINDS = ["skill", "knowledge"] as const;

export type AgentArticleKind = (typeof AGENT_ARTICLE_KINDS)[number];

/** A skill or a knowledge article of the owner's library, and the roles it is given to. */
export interface AgentArticle {
  id: string;
  kind: AgentArticleKind;
  title: string;
  content: string;
  roles: AgentRole[];
  /** When its text last changed: the version a run records. Giving it to another role leaves it. */
  updatedAt: ISODateTime;
}

/** An article as a seat carries it into its prompts; its id and version are what the seat's runs record. */
export type SeatArticle = Pick<AgentArticle, "kind" | "title" | "content"> & Partial<Pick<AgentArticle, "id" | "updatedAt">>;

/** A mission sent back for the defect a suggested skill is about. */
export interface SkillEvidence {
  projectSlug: string;
  projectName: string;
  missionNumber: number;
  missionTitle: string;
}

/** A skill Kairen wrote for the Developer from defects QA or Code Review kept sending back; nothing uses it until the owner adds it. */
export interface SkillSuggestion {
  id: string;
  title: string;
  content: string;
  /** The repeated defect, in a sentence or two. */
  reason: string;
  evidence: SkillEvidence[];
  createdAt: ISODateTime;
}

/** What Kairen drew from the send-backs so far (`skill-learning.ts`). */
export interface SkillLearning {
  suggestions: SkillSuggestion[];
  /** Titles of the suggestions the owner dismissed, so that they are not made again. */
  dismissed: string[];
  /** The last time the send-backs were read. */
  reviewedAt?: ISODateTime;
}

/**
 * The owner's one AI team, shared by every project they own: the stores fill
 * each project's `team` from it when they read the project.
 */
export interface OwnerTeam {
  ownerId: string;
  team: TeamAssignment[];
  /** The skills and knowledge articles the owner wrote for their agents (`agents/library.ts`). Absent: none yet. */
  library?: AgentArticle[];
  /** The skills Kairen suggests for the Developer. Absent: never looked for. */
  learning?: SkillLearning;
  updatedAt: ISODateTime;
  /** Optimistic concurrency: incremented by every save; 0 until the first one. */
  revision: number;
}

/**
 * The owner's record: what applies to them across every project. Their theme
 * is a mode (`light`, `dark`, `system`) and a palette per scheme, ids of
 * `src/lib/themes.ts` that may name a preset deleted since (readers fall back
 * to the built-in one). `themeId` is the single theme that stands for it to a
 * reader that knows no modes; a record saved before modes existed has only
 * `themeId`, read as that theme in its scheme's fixed mode.
 */
export interface OwnerSettings {
  ownerId: string;
  themeId: string;
  themeMode?: string;
  lightThemeId?: string;
  darkThemeId?: string;
  updatedAt: ISODateTime;
}

/** When the owner last viewed a project's Overview: what "changes since your last visit" counts from. */
export interface ProjectVisit {
  ownerId: string;
  projectId: string;
  lastViewedAt: ISODateTime;
}

/**
 * One stored notice per Needs your attention item, for its owner. Keyed on the
 * item's stable identity (`itemKey`, e.g. `decision:<id>`): an owner has at
 * most one notification per key, however often the sync sees the item.
 */
export interface Notification {
  id: string;
  ownerId: string;
  /** The attention item's `key`. */
  itemKey: string;
  title: string;
  /** Where the item's full context is. */
  href: string;
  createdAt: ISODateTime;
  /** Absent while unread. */
  readAt?: ISODateTime;
}

/** What a Server Action call ended in: `validation` names the field the owner got wrong. */
export type UsageOutcome = { status: "ok" } | { status: "error"; kind: "validation"; field?: string } | { status: "error"; kind: "revision_conflict" | "other" };

/** The numbers and ids that say what a Server Action call was about; never the text the owner typed. */
export interface UsageTarget {
  projectSlug?: string;
  /** A mission's, exploration's or idea's number. */
  number?: number;
  missionId?: string;
  ideaId?: string;
  decisionId?: string;
}

/**
 * One server-side journal entry per Server Action call, for its owner. Holds
 * identifiers, field names and error kinds only: no brief, knowledge, message
 * or request text. `projectId` is set when the call's project is known.
 */
export interface UsageEvent {
  id: string;
  ownerId: string;
  projectId?: string;
  action: string;
  target: UsageTarget;
  outcome: UsageOutcome;
  durationMs: number;
  createdAt: ISODateTime;
}

/** The `agent` tag of Veqi's model calls: Veqi answers from the Assistant's seat, so its role alone does not set it apart. */
export const VEQI_AGENT = "veqi";

/**
 * One attempt of one model call (the gateway's ModelCallRecord), with its
 * tokens counted as usage.ts counts them and its estimated cost. Kept when
 * its project is deleted: it is what the call cost.
 */
export interface ModelCall {
  id: string;
  createdAt: ISODateTime;
  ownerId?: string;
  projectId?: string;
  runId?: string;
  role?: string;
  /** Who made the call when it is not one of the team's agents: `VEQI_AGENT` for Veqi's answers, in any surface. */
  agent?: string;
  purpose: string;
  /** The configured model whose unusable answer this call asked again, on a stronger one (escalation.ts). */
  escalatedFrom?: string;
  provider: string;
  configuredModelId: string;
  model: string;
  reasoningEffort?: AgentEffort;
  maxOutputTokens?: number;
  webSearch: boolean;
  streamed: boolean;
  attempt: number;
  outcome: "succeeded" | "retried" | "failed";
  stopReason?: string;
  errorCode?: string;
  latencyMs: number;
  webSearches?: number;
  /** What a call billed by quantity consumed was billed on (service-calls.ts): seconds of audio, characters, sessions. */
  units?: { kind: "audio_seconds" | "characters" | "sessions"; count: number };
  usage: TokenUsage;
}

/** What happened to a branch of a project's repository, as GitHub's webhook reports it (github/webhook.ts). */
/** `lines`: the lines a merged pull request changed, read from GitHub for a merge stored before the webhook reported them. */
export type BranchEventKind = "created" | "commit" | "pr_opened" | "conflict" | "merged" | "closed" | "deleted" | "lines";

/** One change to a branch of a project's repository, for the branch map. */
export interface BranchEvent {
  /** `<GitHub delivery id>:<index>`: a redelivered webhook is stored once. */
  id: string;
  projectId: string;
  branch: string;
  kind: BranchEventKind;
  at: ISODateTime;
  sha?: string;
  /** The commit's first line, or the pull request's title. */
  message?: string;
  actor?: string;
  pullRequest?: { number: number; url: string };
  /** The lines a merged pull request added and deleted, as GitHub reported them. */
  lines?: { additions: number; deletions: number };
}

/** One browser's Web Push subscription for an owner, identified by its push-service endpoint. */
/** Where the owner talks to Veqi: the web Assistant or a messaging channel. */
export type VeqiChannel = "web" | "whatsapp" | "telegram";

/** The messaging channels a webhook serves (every channel but the web). */
export type MessagingChannel = Exclude<VeqiChannel, "web">;

/**
 * A phone number proven to be the owner's on a messaging channel: a channel
 * webhook serves only the senders it lists. `address` is E.164 (`+33612345678`)
 * on WhatsApp, and the Telegram user id (`123456789`) on Telegram: an owner
 * can link several Telegram accounts, each its own record.
 */
export interface ChannelNumber {
  channel: MessagingChannel;
  address: string;
  ownerId: string;
  verifiedAt: ISODateTime;
  /** The project the owner last talked about on this number, answered when a message names none. */
  lastProjectId?: string;
  /**
   * The owner's assistant conversation this number continues (Veqi keys it by owner and id, whatever the surface):
   * a project's thread or a Veqi Focus conversation, picked on the channel or last answered there. Absent, the
   * thread of the project a message is about.
   */
  conversationId?: string;
}

export interface PushSubscriptionRecord {
  id: string;
  ownerId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  createdAt: ISODateTime;
}
