/**
 * Veqi Core's own data: the account, its profile (personality, instructions),
 * the applications it is connected to, what it remembers and its
 * conversations. Nothing here belongs to a host application: Kairen
 * appears only as a connector and a linked identity.
 *
 * Veqi Core imports nothing outside `src/veqi/core` (a test enforces it), so
 * it can move to its own package and service unchanged.
 */

export const VEQI_PERSONALITY_PRESETS = ["companion", "challenger", "visionary", "polite-punk"] as const;
export type VeqiPersonalityPreset = (typeof VEQI_PERSONALITY_PRESETS)[number];

export const VEQI_PERSONALITY_SLIDERS = ["warmth", "humor", "criticalThinking", "creativity", "energy"] as const;
export type VeqiPersonalitySlider = (typeof VEQI_PERSONALITY_SLIDERS)[number];

export const VEQI_CUSTOM_INSTRUCTIONS_MAX_CHARS = 4000;

/** How Veqi sounds: a preset, five sliders from 0 to 100 and the user's own words about style. */
export interface VeqiPersonality {
  preset: VeqiPersonalityPreset;
  sliders: Record<VeqiPersonalitySlider, number>;
  customInstructions?: string;
}

/**
 * Who speaks for Veqi out loud. `openai`: a GPT-Live session listens and
 * speaks. `elevenlabs`: Veqi's answers are read by the ElevenLabs voice
 * `elevenLabsVoiceId`, the owner being heard by live transcription.
 */
export const VEQI_VOICE_PROVIDERS = ["openai", "elevenlabs"] as const;
export type VeqiVoiceProvider = (typeof VEQI_VOICE_PROVIDERS)[number];

export interface VeqiVoiceSettings {
  provider: VeqiVoiceProvider;
  /** OpenAI's live model and voice; absent: the deployment's (`KAIREN_VEQI_VOICE_MODEL`, `KAIREN_VEQI_VOICE`), else Kairen's defaults. */
  openAiModel?: string;
  openAiVoice?: string;
  elevenLabsVoiceId?: string;
  /** The ElevenLabs agent created for Veqi on first use; never typed by the owner. */
  elevenLabsAgentId?: string;
}

/** The ElevenLabs voice Veqi speaks with when none is entered. */
export const DEFAULT_ELEVENLABS_VOICE_ID = "qFjcP4hHD9WIdODvuJOJ";

/** An OpenAI model or voice name, or a custom voice's ID. */
export const OPENAI_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

/** An ElevenLabs voice ID: letters and digits, 20 of them today. */
export const ELEVENLABS_VOICE_ID_PATTERN = /^[A-Za-z0-9]{10,64}$/;

/** An ElevenLabs agent ID, e.g. `agent_01…`. */
export const ELEVENLABS_AGENT_ID_PATTERN = /^[A-Za-z0-9_-]{6,96}$/;

/** The user's instructions about what Veqi does (not only how it sounds). */
export const VEQI_INSTRUCTIONS_MAX_CHARS = 4000;

/** An identity the account signs in with or is linked to: `{ provider: "kairen", subject: <Kairen owner id> }`. */
export interface LinkedIdentity {
  provider: string;
  subject: string;
  email?: string;
  linkedAt: string;
}

export interface VeqiAccount {
  id: string;
  displayName?: string;
  email?: string;
  createdAt: string;
  identities: LinkedIdentity[];
}

export interface VeqiProfile {
  accountId: string;
  personality?: VeqiPersonality;
  instructions?: string;
  /** Absent: the OpenAI voice. */
  voice?: VeqiVoiceSettings;
  /** Off: nothing is remembered and nothing remembered is used. */
  memoryEnabled: boolean;
  updatedAt: string;
}

/**
 * What Veqi may do in a connected application. `propose` shows a card the
 * user clicks (nothing changes before), `write` creates or changes content,
 * `execute` runs consequential operations (a merge, a release, spending).
 */
export const VEQI_ACCESS_LEVELS = ["read", "propose", "write", "execute"] as const;
export type VeqiAccessLevel = (typeof VEQI_ACCESS_LEVELS)[number];
export type VeqiGrants = Record<VeqiAccessLevel, boolean>;

export const ALL_GRANTS: VeqiGrants = { read: true, propose: true, write: true, execute: true };

/**
 * The account's connection to one application or service. `subject` is who
 * the account is in that application (a Kairen owner id): the connector acts
 * as that user, under that application's own permissions, never as anyone
 * the model names.
 */
export interface VeqiConnection {
  accountId: string;
  connector: string;
  subject: string;
  status: "active" | "revoked";
  grants: VeqiGrants;
  createdAt: string;
  updatedAt: string;
}

/**
 * Where a memory applies. `personal`: everywhere (preferences, how the user
 * works). `app`: only inside one application's workspace (a Kairen project),
 * so what Veqi learned in one project never leaks into another.
 */
export type MemoryScope = { kind: "personal" } | { kind: "app"; connector: string; workspace: string };

export const MEMORY_MAX_CHARS = 500;
export const MEMORY_MAX_ITEMS = 200;

export interface MemoryItem {
  id: string;
  accountId: string;
  scope: MemoryScope;
  content: string;
  /** Who wrote it: the user from their settings, or Veqi during a conversation (and where). */
  source: { kind: "user" } | { kind: "conversation"; conversationId: string };
  createdAt: string;
}

/**
 * How hard Veqi works on a turn, as the user chose it: a quick answer, a
 * considered one, or a deep one that reads more, writes longer and runs on a
 * stronger model. The host maps each level to a model; the engine to limits.
 */
export const VEQI_EFFORTS = ["simple", "balanced", "complex"] as const;
export type VeqiEffort = (typeof VEQI_EFFORTS)[number];

export function parseEffort(value: unknown): VeqiEffort | undefined {
  return typeof value === "string" && (VEQI_EFFORTS as readonly string[]).includes(value) ? (value as VeqiEffort) : undefined;
}

/** Where a conversation happens: the Kairen web app, the browser extension, a messaging channel, the API. */
export type VeqiSurface = "kairen-web" | "extension" | "api" | "voice" | (string & {});

export interface VeqiConversation {
  id: string;
  accountId: string;
  surface: VeqiSurface;
  title: string;
  /** The application context it was opened in, when one: `{ connector: "kairen", workspace: "filmlab" }`. */
  app?: { connector: string; workspace?: string; /** The workspaces the user brought into the conversation, when several. */ workspaces?: string[] };
  /** Kept at the top of the user's list. */
  pinned?: boolean;
  /** A turn is running: set when it starts, cleared when it ends; past `until` it ended without saying so. */
  answering?: { since: string; until: string };
  /** The last turn's outcome, for a list to show without reading the messages: `cards` counts the decisions it holds (not the records). */
  lastAnswer?: { at: string; preview: string; cards: number; seq?: number; failed?: boolean };
  /** The cards the user already acted on, by `<message seq>:<card index>`, with what came of it. */
  handled?: Record<string, VeqiHandledCard>;
  /** When the user last read the conversation; an answer after it is unread. */
  readAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** A card a connector showed in the conversation, opaque to Veqi Core: the surface that knows the connector renders it. */
export interface VeqiCard {
  connector: string;
  type: string;
  payload: unknown;
  /** Kept with the answer to be shown again (a drawn screen), not a decision waiting for the user. */
  record?: boolean;
}

/**
 * A file the user attached to a conversation, as the host stored it: its URL,
 * the user's name for it, its type and size. Kept on the message as a record
 * card the host names; Veqi Core keeps the reference only, never the bytes.
 */
export interface VeqiAttachment {
  url: string;
  name: string;
  contentType: string;
  size: number;
  /** A document's content as read when it was attached (PDF, Word, Excel, PowerPoint): shown to the user, given to the model. */
  extract?: VeqiDocumentExtract;
}

/** The kinds of document whose content is extracted when attached. */
export type VeqiDocumentFormat = "pdf" | "word" | "excel" | "powerpoint";

/**
 * A document's content as readable, structured text: one section per page
 * range, heading run, sheet or slide. A sheet also keeps its cells as rows.
 */
export interface VeqiDocumentExtract {
  format: VeqiDocumentFormat;
  sections: Array<{ title: string; text: string; rows?: string[][] }>;
  /** True when the content was cut to fit. */
  truncated?: boolean;
}

/** What came of a card the user acted on: the surface's message, and the page it points to. */
export interface VeqiHandledCard {
  message: string;
  href?: string;
  at: string;
}

export interface VeqiMessage {
  conversationId: string;
  seq: number;
  role: "user" | "assistant";
  content: string;
  cards?: VeqiCard[];
  createdAt: string;
}

/** A token a device (the browser extension) or an application holds for the account. Only its SHA-256 is stored. */
export interface VeqiAccessToken {
  id: string;
  accountId: string;
  label: string;
  hash: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
}

export class VeqiNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VeqiNotFoundError";
  }
}

export class VeqiValidationError extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "VeqiValidationError";
  }
}

/**
 * What one answer consumed, reported once the answer ends, whatever the
 * surface (a chat, Focus, a voice call) and whether it succeeded or failed:
 * the host prices it and keeps it. `inputTokens` and `outputTokens` add up
 * every call of the answer: its streamed steps and its web searches.
 */
export interface VeqiResponseUsage {
  accountId: string;
  conversationId: string;
  /** Where the turn came from (`kairen-web`, `voice`, Focus's surface…), as the turn's context names it. */
  surface: string;
  /** The registry id of the model that answered. */
  modelId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  calls: ReadonlyArray<{ provider: string; model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; webSearches?: number }>;
  /** Why the answer failed; absent when it succeeded. */
  error?: string;
}

/** Receives every answer's usage; a recorder that fails never fails the answer. */
export interface VeqiUsageRecorder {
  record(usage: VeqiResponseUsage): void | Promise<void>;
}

/** Raised when what is saved changed since the caller read it: nothing was saved. */
export class VeqiConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VeqiConflictError";
  }
}

/** Raised when an identity is linked already; the caller reads the account that won. */
export class IdentityTakenError extends Error {
  constructor(provider: string, subject: string) {
    super(`Identity ${provider}:${subject} is already linked`);
    this.name = "IdentityTakenError";
  }
}
