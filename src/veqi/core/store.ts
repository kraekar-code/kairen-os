import { IdentityTakenError, type MemoryItem, type LinkedIdentity, type VeqiAccessToken, type VeqiAccount, type VeqiConnection, type VeqiConversation, type VeqiMessage, type VeqiProfile } from "./types";

/**
 * Where Veqi keeps its own data. Every read and write is scoped by
 * `accountId`: an id of another account reads as nothing, so one account can
 * never reach another's conversations, memory or connections.
 *
 * `MemoryVeqiStore` serves tests and local development; `PostgresVeqiStore`
 * (postgres-store.ts) serves deployments.
 */
export interface VeqiStore {
  createAccount(account: VeqiAccount): Promise<void>;
  getAccount(accountId: string): Promise<VeqiAccount | undefined>;
  /** The account an identity is linked to. */
  findAccountByIdentity(provider: string, subject: string): Promise<VeqiAccount | undefined>;
  /** Links one more identity to an account; a no-op when it is linked to that account already, `IdentityTakenError` when to another. */
  linkIdentity(accountId: string, identity: LinkedIdentity): Promise<void>;

  getProfile(accountId: string): Promise<VeqiProfile | undefined>;
  saveProfile(profile: VeqiProfile): Promise<void>;

  listConnections(accountId: string): Promise<VeqiConnection[]>;
  getConnection(accountId: string, connector: string): Promise<VeqiConnection | undefined>;
  saveConnection(connection: VeqiConnection): Promise<void>;

  listMemory(accountId: string): Promise<MemoryItem[]>;
  saveMemory(item: MemoryItem): Promise<void>;
  /** False when the account has no such item. */
  deleteMemory(accountId: string, id: string): Promise<boolean>;

  getConversation(accountId: string, id: string): Promise<VeqiConversation | undefined>;
  /** Most recently updated first. */
  listConversations(accountId: string, limit: number): Promise<VeqiConversation[]>;
  saveConversation(conversation: VeqiConversation): Promise<void>;
  /** Removes the conversation and its messages; false when the account has no such conversation. */
  deleteConversation(accountId: string, id: string): Promise<boolean>;
  /** The last `limit` messages, oldest first. */
  listMessages(accountId: string, conversationId: string, limit: number): Promise<VeqiMessage[]>;
  /** Appends at the next `seq` of the conversation and returns the stored message. */
  appendMessage(accountId: string, message: Omit<VeqiMessage, "seq">): Promise<VeqiMessage>;

  saveToken(token: VeqiAccessToken): Promise<void>;
  findTokenByHash(hash: string): Promise<VeqiAccessToken | undefined>;
  listTokens(accountId: string): Promise<VeqiAccessToken[]>;
}

const copy = <T>(value: T): T => structuredClone(value);

export class MemoryVeqiStore implements VeqiStore {
  private readonly accounts = new Map<string, VeqiAccount>();
  private readonly profiles = new Map<string, VeqiProfile>();
  private readonly connections = new Map<string, VeqiConnection>();
  private readonly memory = new Map<string, MemoryItem>();
  private readonly conversations = new Map<string, VeqiConversation>();
  private readonly messages = new Map<string, VeqiMessage[]>();
  private readonly tokens = new Map<string, VeqiAccessToken>();

  async createAccount(account: VeqiAccount): Promise<void> {
    for (const identity of account.identities) {
      if (await this.findAccountByIdentity(identity.provider, identity.subject)) throw new IdentityTakenError(identity.provider, identity.subject);
    }
    this.accounts.set(account.id, copy(account));
  }

  async linkIdentity(accountId: string, identity: LinkedIdentity): Promise<void> {
    const owner = await this.findAccountByIdentity(identity.provider, identity.subject);
    if (owner && owner.id !== accountId) throw new IdentityTakenError(identity.provider, identity.subject);
    const account = this.accounts.get(accountId);
    if (!account || owner) return;
    account.identities.push(copy(identity));
  }

  async getAccount(accountId: string): Promise<VeqiAccount | undefined> {
    const account = this.accounts.get(accountId);
    return account && copy(account);
  }

  async findAccountByIdentity(provider: string, subject: string): Promise<VeqiAccount | undefined> {
    for (const account of this.accounts.values()) {
      if (account.identities.some((identity) => identity.provider === provider && identity.subject === subject)) return copy(account);
    }
    return undefined;
  }

  async getProfile(accountId: string): Promise<VeqiProfile | undefined> {
    const profile = this.profiles.get(accountId);
    return profile && copy(profile);
  }

  async saveProfile(profile: VeqiProfile): Promise<void> {
    this.profiles.set(profile.accountId, copy(profile));
  }

  async listConnections(accountId: string): Promise<VeqiConnection[]> {
    return [...this.connections.values()].filter((connection) => connection.accountId === accountId).map(copy);
  }

  async getConnection(accountId: string, connector: string): Promise<VeqiConnection | undefined> {
    const connection = this.connections.get(`${accountId}\n${connector}`);
    return connection && copy(connection);
  }

  async saveConnection(connection: VeqiConnection): Promise<void> {
    this.connections.set(`${connection.accountId}\n${connection.connector}`, copy(connection));
  }

  async listMemory(accountId: string): Promise<MemoryItem[]> {
    return [...this.memory.values()].filter((item) => item.accountId === accountId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(copy);
  }

  async saveMemory(item: MemoryItem): Promise<void> {
    this.memory.set(item.id, copy(item));
  }

  async deleteMemory(accountId: string, id: string): Promise<boolean> {
    const item = this.memory.get(id);
    if (!item || item.accountId !== accountId) return false;
    return this.memory.delete(id);
  }

  async getConversation(accountId: string, id: string): Promise<VeqiConversation | undefined> {
    const conversation = this.conversations.get(`${accountId}\n${id}`);
    return conversation && copy(conversation);
  }

  async listConversations(accountId: string, limit: number): Promise<VeqiConversation[]> {
    return [...this.conversations.values()]
      .filter((conversation) => conversation.accountId === accountId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
      .map(copy);
  }

  async saveConversation(conversation: VeqiConversation): Promise<void> {
    this.conversations.set(`${conversation.accountId}\n${conversation.id}`, copy(conversation));
  }

  async deleteConversation(accountId: string, id: string): Promise<boolean> {
    const key = `${accountId}\n${id}`;
    this.messages.delete(key);
    return this.conversations.delete(key);
  }

  async listMessages(accountId: string, conversationId: string, limit: number): Promise<VeqiMessage[]> {
    return (this.messages.get(`${accountId}\n${conversationId}`) ?? []).slice(-limit).map(copy);
  }

  async appendMessage(accountId: string, message: Omit<VeqiMessage, "seq">): Promise<VeqiMessage> {
    const key = `${accountId}\n${message.conversationId}`;
    const thread = this.messages.get(key) ?? [];
    const stored: VeqiMessage = { ...copy(message), seq: thread.length + 1 };
    thread.push(stored);
    this.messages.set(key, thread);
    return copy(stored);
  }

  async saveToken(token: VeqiAccessToken): Promise<void> {
    this.tokens.set(token.id, copy(token));
  }

  async findTokenByHash(hash: string): Promise<VeqiAccessToken | undefined> {
    for (const token of this.tokens.values()) if (token.hash === hash) return copy(token);
    return undefined;
  }

  async listTokens(accountId: string): Promise<VeqiAccessToken[]> {
    return [...this.tokens.values()].filter((token) => token.accountId === accountId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(copy);
  }
}
