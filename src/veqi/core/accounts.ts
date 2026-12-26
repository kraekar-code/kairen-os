import { createHash, randomBytes } from "node:crypto";
import { validateVeqiPersonality, VeqiPersonalityError } from "./personality";
import type { VeqiStore } from "./store";
import {
  ALL_GRANTS,
  IdentityTakenError,
  VEQI_ACCESS_LEVELS,
  DEFAULT_ELEVENLABS_VOICE_ID,
  ELEVENLABS_AGENT_ID_PATTERN,
  ELEVENLABS_VOICE_ID_PATTERN,
  VEQI_INSTRUCTIONS_MAX_CHARS,
  VEQI_VOICE_PROVIDERS,
  VeqiConflictError,
  VeqiNotFoundError,
  VeqiValidationError,
  type VeqiAccessToken,
  type VeqiAccount,
  type VeqiConnection,
  type VeqiGrants,
  type VeqiProfile,
  OPENAI_NAME_PATTERN,
  type VeqiVoiceSettings,
} from "./types";

/**
 * Accounts: one Veqi account per person, found through any identity linked to
 * it. The first sign-in through an application (Kairen) creates the account,
 * links that identity and connects that application. The profile
 * (personality, instructions, memory) is Veqi's alone: only Veqi's settings
 * change it.
 */

/** An identity proven by the caller (a session it verified): never taken from a request body. */
export interface VerifiedIdentity {
  provider: string;
  subject: string;
  email?: string;
  displayName?: string;
  /**
   * Other identities the caller vouches are the same person: a Google account
   * and the Kairen owner `google_<same id>`. Each is linked to the account, so
   * signing in either way reaches the same account.
   */
  aliases?: ReadonlyArray<{ provider: string; subject: string }>;
}

/** A device token's lifetime. */
export const TOKEN_TTL_DAYS = 90;
const TOKEN_PREFIX = "veqi_";
/** `lastUsedAt` is written at most this often, not on every request. */
const TOKEN_TOUCH_MS = 60 * 60 * 1000;
const TOKEN_LABEL_CHARS = 80;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface AccountServiceOptions {
  store: VeqiStore;
  /** Which connector an identity provider's users are connected to on account creation: `{ kairen: "kairen" }`. */
  connectorForProvider?: Readonly<Record<string, string>>;
  now?: () => string;
  newId?: () => string;
}

export class AccountService {
  private readonly store: VeqiStore;
  private readonly now: () => string;
  private readonly newId: () => string;

  constructor(private readonly options: AccountServiceOptions) {
    this.store = options.store;
    this.now = options.now ?? (() => new Date().toISOString());
    this.newId = options.newId ?? (() => crypto.randomUUID());
  }

  /**
   * The account of a verified identity (or of one of its aliases), created
   * with its connections and an empty profile on first sight. Identities not
   * yet linked to it are linked, and connect their application; one linked to
   * another account stays there: accounts are never merged implicitly.
   */
  async resolve(identity: VerifiedIdentity): Promise<VeqiAccount> {
    const identities = [{ provider: identity.provider, subject: identity.subject }, ...(identity.aliases ?? [])];
    for (const candidate of identities) {
      const existing = await this.store.findAccountByIdentity(candidate.provider, candidate.subject);
      if (existing) return this.link(existing, identities, identity.email);
    }
    const at = this.now();
    const account: VeqiAccount = {
      id: this.newId(),
      ...(identity.displayName ? { displayName: identity.displayName } : {}),
      ...(identity.email ? { email: identity.email } : {}),
      createdAt: at,
      identities: identities.map((candidate) => ({ ...candidate, ...(identity.email ? { email: identity.email } : {}), linkedAt: at })),
    };
    try {
      await this.store.createAccount(account);
    } catch (error) {
      // Another request created it first: that account is the one.
      if (!(error instanceof IdentityTakenError)) throw error;
      for (const candidate of identities) {
        const winner = await this.store.findAccountByIdentity(candidate.provider, candidate.subject);
        if (winner) return this.link(winner, identities, identity.email);
      }
      throw error;
    }
    await this.connect(account.id, identities, at);
    await this.store.saveProfile({ accountId: account.id, memoryEnabled: true, updatedAt: at });
    return account;
  }

  /** The account an identity is linked to, without creating one: a caller that cannot prove more than the subject (a messaging channel) uses it. */
  async find(provider: string, subject: string): Promise<VeqiAccount | undefined> {
    return this.store.findAccountByIdentity(provider, subject);
  }

  /** Links the identities the account does not have yet, and connects their applications. */
  private async link(account: VeqiAccount, identities: ReadonlyArray<{ provider: string; subject: string }>, email: string | undefined): Promise<VeqiAccount> {
    const at = this.now();
    const linked: typeof identities[number][] = [];
    for (const candidate of identities) {
      if (account.identities.some((known) => known.provider === candidate.provider && known.subject === candidate.subject)) continue;
      try {
        await this.store.linkIdentity(account.id, { ...candidate, ...(email ? { email } : {}), linkedAt: at });
        linked.push(candidate);
      } catch (error) {
        if (!(error instanceof IdentityTakenError)) throw error;
      }
    }
    if (linked.length === 0) return account;
    await this.connect(account.id, linked, at);
    return (await this.store.getAccount(account.id)) ?? account;
  }

  /** The connections an identity's application gets: active, every level granted; an existing one (revoked included) is kept as the user left it. */
  private async connect(accountId: string, identities: ReadonlyArray<{ provider: string; subject: string }>, at: string): Promise<VeqiConnection[]> {
    const connections: VeqiConnection[] = [];
    for (const candidate of identities) {
      const connector = this.options.connectorForProvider?.[candidate.provider];
      if (!connector || (await this.store.getConnection(accountId, connector))) continue;
      const connection: VeqiConnection = { accountId, connector, subject: candidate.subject, status: "active", grants: { ...ALL_GRANTS }, createdAt: at, updatedAt: at };
      await this.store.saveConnection(connection);
      connections.push(connection);
    }
    return connections;
  }

  async account(accountId: string): Promise<VeqiAccount> {
    const account = await this.store.getAccount(accountId);
    if (!account) throw new VeqiNotFoundError("Account not found");
    return account;
  }

  /** The profile; an account with none saved yet has the default one (no personality, no instructions, memory on). */
  async profile(accountId: string): Promise<VeqiProfile> {
    const stored = await this.store.getProfile(accountId);
    if (!stored) return { accountId, memoryEnabled: true, updatedAt: this.now() };
    const { personality, instructions, voice, memoryEnabled, updatedAt } = stored;
    return { accountId, ...(personality ? { personality } : {}), ...(instructions ? { instructions } : {}), ...(voice ? { voice } : {}), memoryEnabled, updatedAt };
  }

  /**
   * Changes the profile from Veqi's settings. With `basedOn`, the profile's
   * `updatedAt` the caller read: a profile saved since is a conflict, and
   * nothing is saved.
   */
  async updateProfile(accountId: string, patch: unknown, options: { basedOn?: string } = {}): Promise<VeqiProfile> {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new VeqiValidationError("Expected a profile object");
    const { personality, instructions, voice, memoryEnabled } = patch as { personality?: unknown; instructions?: unknown; voice?: unknown; memoryEnabled?: unknown };
    const current = await this.profile(accountId);
    if (options.basedOn !== undefined && options.basedOn !== current.updatedAt) throw new VeqiConflictError("Veqi's profile was changed since it was read: nothing was saved");
    const next: VeqiProfile = { ...current, updatedAt: this.now() };
    if (personality !== undefined) {
      if (personality === null) delete next.personality;
      else {
        try {
          next.personality = validateVeqiPersonality(personality);
        } catch (error) {
          if (error instanceof VeqiPersonalityError) throw new VeqiValidationError(error.message, error.field);
          throw error;
        }
      }
    }
    if (instructions !== undefined) {
      if (instructions !== null && typeof instructions !== "string") throw new VeqiValidationError("Instructions must be text", "instructions");
      const text = (instructions ?? "").trim();
      if (text.length > VEQI_INSTRUCTIONS_MAX_CHARS) throw new VeqiValidationError(`Instructions must be at most ${VEQI_INSTRUCTIONS_MAX_CHARS} characters`, "instructions");
      if (text) next.instructions = text;
      else delete next.instructions;
    }
    if (voice !== undefined) {
      if (voice === null) delete next.voice;
      else {
        const validated = validateVoice(voice);
        // The settings form never sends the agent ID: a save keeps the one created earlier.
        const agentId = validated.elevenLabsAgentId ?? current.voice?.elevenLabsAgentId;
        next.voice = { ...validated, ...(agentId ? { elevenLabsAgentId: agentId } : {}) };
      }
    }
    if (memoryEnabled !== undefined) {
      if (typeof memoryEnabled !== "boolean") throw new VeqiValidationError("memoryEnabled must be true or false", "memoryEnabled");
      next.memoryEnabled = memoryEnabled;
    }
    await this.store.saveProfile(next);
    return next;
  }

  // ----- connections ---------------------------------------------------------------------

  connections(accountId: string): Promise<VeqiConnection[]> {
    return this.store.listConnections(accountId);
  }

  async connection(accountId: string, connector: string): Promise<VeqiConnection> {
    const connection = await this.store.getConnection(accountId, connector);
    if (!connection) throw new VeqiNotFoundError(`No connection to '${connector}'`);
    return connection;
  }

  /** Changes what Veqi may do in the application, or revokes (`status: "revoked"`) or restores the connection. */
  async updateConnection(accountId: string, connector: string, patch: unknown): Promise<VeqiConnection> {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new VeqiValidationError("Expected { grants?, status? }");
    const { grants, status } = patch as { grants?: unknown; status?: unknown };
    const current = await this.connection(accountId, connector);
    const next: VeqiConnection = { ...current, grants: { ...current.grants }, updatedAt: this.now() };
    if (grants !== undefined) {
      if (!grants || typeof grants !== "object" || Array.isArray(grants)) throw new VeqiValidationError("grants must be an object", "grants");
      for (const [level, value] of Object.entries(grants)) {
        if (!(VEQI_ACCESS_LEVELS as readonly string[]).includes(level)) throw new VeqiValidationError(`Unknown access level '${level}'`, "grants");
        if (typeof value !== "boolean") throw new VeqiValidationError(`grants.${level} must be true or false`, "grants");
        next.grants[level as keyof VeqiGrants] = value;
      }
    }
    if (status !== undefined) {
      if (status !== "active" && status !== "revoked") throw new VeqiValidationError("status must be 'active' or 'revoked'", "status");
      next.status = status;
    }
    await this.store.saveConnection(next);
    return next;
  }

  // ----- device tokens ------------------------------------------------------------------

  /** A new token for a device; the secret is returned once and only its hash is kept. */
  async issueToken(accountId: string, label: string): Promise<{ token: string; record: VeqiAccessToken }> {
    await this.account(accountId);
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const created = this.now();
    const record: VeqiAccessToken = {
      id: this.newId(),
      accountId,
      label: label.trim().slice(0, TOKEN_LABEL_CHARS) || "Device",
      hash: hashToken(token),
      createdAt: created,
      expiresAt: new Date(Date.parse(created) + TOKEN_TTL_DAYS * 86_400_000).toISOString(),
    };
    await this.store.saveToken(record);
    return { token, record };
  }

  /** The account a bearer token stands for, or undefined when it is unknown, revoked or expired. */
  async authenticate(token: string): Promise<{ account: VeqiAccount; token: VeqiAccessToken } | undefined> {
    if (!token.startsWith(TOKEN_PREFIX)) return undefined;
    const record = await this.store.findTokenByHash(hashToken(token));
    const now = this.now();
    if (!record || record.revokedAt || record.expiresAt <= now) return undefined;
    const account = await this.store.getAccount(record.accountId);
    if (!account) return undefined;
    if (!record.lastUsedAt || Date.parse(now) - Date.parse(record.lastUsedAt) > TOKEN_TOUCH_MS) {
      record.lastUsedAt = now;
      await this.store.saveToken(record);
    }
    return { account, token: record };
  }

  tokens(accountId: string): Promise<VeqiAccessToken[]> {
    return this.store.listTokens(accountId);
  }

  async revokeToken(accountId: string, tokenId: string): Promise<VeqiAccessToken> {
    const record = (await this.store.listTokens(accountId)).find((token) => token.id === tokenId);
    if (!record) throw new VeqiNotFoundError("Token not found");
    if (record.revokedAt) return record;
    const revoked = { ...record, revokedAt: this.now() };
    await this.store.saveToken(revoked);
    return revoked;
  }
}

/** The voice settings as saved: an empty voice ID is the default voice, OpenAI keeps the last one typed so switching back and forth loses nothing. */
function validateVoice(voice: unknown): VeqiVoiceSettings {
  if (!voice || typeof voice !== "object" || Array.isArray(voice)) throw new VeqiValidationError("Expected voice settings", "voice");
  const { provider, openAiModel, openAiVoice, elevenLabsVoiceId, elevenLabsAgentId } = voice as { provider?: unknown; openAiModel?: unknown; openAiVoice?: unknown; elevenLabsVoiceId?: unknown; elevenLabsAgentId?: unknown };
  if (elevenLabsAgentId !== undefined && (typeof elevenLabsAgentId !== "string" || !ELEVENLABS_AGENT_ID_PATTERN.test(elevenLabsAgentId))) throw new VeqiValidationError("This is not an ElevenLabs agent ID", "elevenLabsAgentId");
  if (!VEQI_VOICE_PROVIDERS.includes(provider as never)) throw new VeqiValidationError(`The voice provider must be one of ${VEQI_VOICE_PROVIDERS.join(", ")}`, "provider");
  const named = (value: unknown, field: string, label: string) => {
    if (value === undefined || value === "") return undefined;
    const name = typeof value === "string" ? value.trim() : "";
    if (!OPENAI_NAME_PATTERN.test(name)) throw new VeqiValidationError(`This is not an OpenAI ${label}`, field);
    return name;
  };
  const liveModel = named(openAiModel, "openAiModel", "model name, such as gpt-live-1.1");
  const liveVoice = named(openAiVoice, "openAiVoice", "voice name, such as brise");
  const id = typeof elevenLabsVoiceId === "string" ? elevenLabsVoiceId.trim() : "";
  if (elevenLabsVoiceId !== undefined && typeof elevenLabsVoiceId !== "string") throw new VeqiValidationError("The ElevenLabs voice ID must be text", "elevenLabsVoiceId");
  if (id && !ELEVENLABS_VOICE_ID_PATTERN.test(id)) throw new VeqiValidationError("This is not an ElevenLabs voice ID: copy the ID shown under the voice in ElevenLabs (letters and digits only)", "elevenLabsVoiceId");
  return {
    provider: provider as VeqiVoiceSettings["provider"],
    ...(liveModel ? { openAiModel: liveModel } : {}),
    ...(liveVoice ? { openAiVoice: liveVoice } : {}),
    elevenLabsVoiceId: id || DEFAULT_ELEVENLABS_VOICE_ID,
    ...(typeof elevenLabsAgentId === "string" ? { elevenLabsAgentId } : {}),
  };
}
