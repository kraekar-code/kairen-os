import { deriveKey, openSecret, sealSecret } from "@/lib/secret-box";
import { AI_PROVIDERS, COMPATIBLE_MODELS_VARIABLE, COMPATIBLE_URL_VARIABLE, compatibleEndpoint, isKnownProvider, keyVariable, providerKey, providerLabel, type AiProvider, type CompatibleEndpoint, type KnownProvider } from "@/lib/ai-providers";
import { readEnvValue } from "@/lib/env";
import type { AiConnectionRecord, AiMode, StoredKey } from "./domain/ai";

/**
 * How this deployment reaches its models (Settings, AI connection): who pays
 * for the missions, and the API keys entered in Kairen. An environment
 * variable always wins over a key entered here, which is kept sealed under
 * AUTH_SECRET and never leaves the server again.
 *
 * With no stored record nothing changes from a deployment configured by its
 * environment alone. The Claude plan's own token is never asked for or
 * stored: it lives in the runner repository's Actions secrets.
 */

/** Where a provider's key comes from; `unreadable`: stored under another AUTH_SECRET, to be entered again. */
export type AiKeySource = "environment" | "stored" | "unreadable" | "none";

const KEY_INFO = "ai-connection-keys-v1";
/** Another instance's change is seen within this long. */
const FRESH_MS = 10_000;

export interface AiConnectionStore {
  getAiConnection(): Promise<AiConnectionRecord | undefined>;
  saveAiConnection(record: AiConnectionRecord): Promise<void>;
}

export class AiConnectionError extends Error {}

export const NO_PLAN_FOR_ACCOUNTS = "The missions run on your own API key here: Anthropic does not allow an application to run its users' requests on a Claude plan";

export class AiConnection {
  private record: AiConnectionRecord | undefined;
  private opened: Partial<Record<AiProvider, string>> = {};
  private effective: NodeJS.ProcessEnv;
  private readAt = Number.NEGATIVE_INFINITY;
  /** How many changes this instance saved. */
  saves = 0;
  private reading: Promise<void> | undefined;
  private readonly listeners: Array<() => void> = [];

  constructor(
    private readonly store: AiConnectionStore,
    private readonly base: NodeJS.ProcessEnv,
    private readonly clock: () => Date = () => new Date(),
    /** The account it belongs to, when each has its own (accounts.ts). Its keys open for this account only. */
    readonly ownerId?: string,
  ) {
    this.effective = base;
  }

  get mode(): AiMode {
    if (this.ownerId) return "api";
    return this.record?.mode ?? "api";
  }

  /** The environment, with the keys entered in Kairen where it sets none. */
  env(): NodeJS.ProcessEnv {
    return this.effective;
  }

  source(provider: KnownProvider): AiKeySource {
    if (providerKey(this.base, provider)) return "environment";
    if (!this.record?.keys[provider]) return "none";
    return this.opened[provider] ? "stored" : "unreadable";
  }

  hint(provider: KnownProvider): string | undefined {
    return this.source(provider) === "stored" ? this.record?.keys[provider]?.hint : undefined;
  }

  /**
   * The OpenAI-compatible service. An address in the environment wins as a
   * whole, its key and models with it: a key never goes to the address of the
   * other place. `unreadable`: its stored key can no longer be opened.
   */
  compatible(): { source: AiKeySource; url?: string; models: string[]; keyed: boolean; hint?: string } {
    if (readEnvValue(this.base, COMPATIBLE_URL_VARIABLE)) {
      const endpoint = compatibleEndpoint(this.base);
      return { source: "environment", ...(endpoint ? { url: endpoint.url } : {}), models: endpoint?.models ?? [], keyed: Boolean(endpoint?.apiKey) };
    }
    const stored = this.record?.compatible;
    if (!stored) return { source: "none", models: [], keyed: false };
    return { source: stored.key && !this.opened.compatible ? "unreadable" : "stored", url: stored.url, models: stored.models, keyed: Boolean(stored.key), ...(stored.key ? { hint: stored.key.hint } : {}) };
  }

  /** The stored key of the OpenAI-compatible service, for a new version of the same service only: it must not follow a change of address. */
  compatibleKey(url: string): string | undefined {
    const stored = this.record?.compatible;
    return stored && new URL(stored.url).origin === new URL(url).origin ? this.opened.compatible : undefined;
  }

  /** Whether a key can be entered: it needs AUTH_SECRET to be sealed. */
  get canStore(): boolean {
    return Boolean(this.base.AUTH_SECRET?.trim());
  }

  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  /** Reads the record again when it was last read more than a few seconds ago. */
  async refresh(force = false): Promise<void> {
    if (!force && this.clock().getTime() - this.readAt < FRESH_MS) return;
    this.reading ??= this.store
      .getAiConnection()
      .then((record) => this.load(record))
      .finally(() => {
        this.reading = undefined;
      });
    await this.reading;
  }

  /** Takes the record read from the store, unless a change was saved since `saves` was noted, before that read. */
  load(record: AiConnectionRecord | undefined, saves = this.saves): void {
    if (saves !== this.saves) return;
    this.readAt = this.clock().getTime();
    if (record?.updatedAt !== this.record?.updatedAt) this.apply(record);
  }

  async setMode(mode: AiMode): Promise<void> {
    if (this.ownerId && mode !== "api") throw new AiConnectionError(NO_PLAN_FOR_ACCOUNTS);
    await this.save((record) => ({ ...record, mode }));
  }

  async setKey(provider: KnownProvider, value: string): Promise<void> {
    const sealed = this.seal(provider, value);
    await this.save((record) => ({ ...record, keys: { ...record.keys, [provider]: sealed } }));
  }

  async setCompatible({ url, models, apiKey }: CompatibleEndpoint): Promise<void> {
    // Kairen's server calls that address: only the person who runs the server may choose it.
    if (this.ownerId) throw new AiConnectionError("Another service cannot be added here: use an Anthropic or an OpenAI key");
    const key = apiKey ? this.seal("compatible", apiKey) : undefined;
    await this.save((record) => ({ ...record, compatible: { url, models, ...(key ? { key } : {}) } }));
  }

  async removeCompatible(): Promise<void> {
    await this.save(({ compatible: _removed, ...record }) => record);
  }

  async removeKey(provider: KnownProvider): Promise<void> {
    await this.save((record) => {
      const { [provider]: _removed, ...keys } = record.keys;
      return { ...record, keys };
    });
  }

  private async save(change: (record: AiConnectionRecord) => AiConnectionRecord): Promise<void> {
    await this.refresh(true);
    // Later than the record it replaces, whatever the clock: other instances compare it.
    const at = new Date(Math.max(this.clock().getTime(), Date.parse(this.record?.updatedAt ?? "") + 1 || 0)).toISOString();
    const next = { ...change(this.record ?? { mode: "api", keys: {}, updatedAt: at }), updatedAt: at };
    await this.store.saveAiConnection(next);
    this.saves += 1;
    this.apply(next);
    this.readAt = this.clock().getTime();
  }

  private seal(provider: AiProvider, value: string): StoredKey {
    const key = this.sealingKey();
    if (!key) throw new AiConnectionError("Kairen cannot keep a key without AUTH_SECRET: set it, or set the key as an environment variable");
    const plain = value.trim();
    return { sealed: sealSecret(plain, key, this.context(provider)), hint: plain.slice(-4), updatedAt: this.clock().toISOString() };
  }

  /** What a sealed key is bound to: one copied to another account's record does not open there. */
  private context(provider: AiProvider): string {
    return this.ownerId ? `${this.ownerId}:${provider}` : provider;
  }

  private sealingKey(): Buffer | undefined {
    const secret = this.base.AUTH_SECRET?.trim();
    return secret ? deriveKey(secret, KEY_INFO) : undefined;
  }

  private apply(record: AiConnectionRecord | undefined): void {
    this.record = record;
    this.opened = {};
    const key = this.sealingKey();
    const env = { ...this.base };
    for (const provider of AI_PROVIDERS) {
      const stored = provider === "compatible" ? record?.compatible?.key : record?.keys[provider];
      if (!stored || !key) continue;
      try {
        this.opened[provider] = openSecret(stored.sealed, key, this.context(provider));
      } catch {
        // Sealed under another AUTH_SECRET: `source` says so, and the key is entered again.
        continue;
      }
      if (isKnownProvider(provider) && !providerKey(env, provider)) env[keyVariable(provider)] = this.opened[provider];
    }
    if (!this.ownerId && record?.compatible && !readEnvValue(env, COMPATIBLE_URL_VARIABLE)) {
      env[COMPATIBLE_URL_VARIABLE] = record.compatible.url;
      env[COMPATIBLE_MODELS_VARIABLE] = record.compatible.models.join(",");
      env[keyVariable("compatible")] = this.opened.compatible;
    }
    this.effective = record ? env : this.base;
    for (const listener of this.listeners) listener();
  }
}

/** The request that costs nothing and says whether a key is accepted. */
const KEY_CHECKS: Record<KnownProvider, (key: string) => { url: string; headers: Record<string, string> }> = {
  anthropic: (key) => ({ url: "https://api.anthropic.com/v1/models?limit=1", headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } }),
  openai: (key) => ({ url: "https://api.openai.com/v1/models", headers: { Authorization: `Bearer ${key}` } }),
  elevenlabs: (key) => ({ url: "https://api.elevenlabs.io/v1/voices?page_size=1", headers: { "xi-api-key": key } }),
};

/** Why the key cannot be used, or undefined when its provider accepts it. */
export async function checkAiKey(provider: KnownProvider, value: string, fetchImpl: typeof fetch = fetch): Promise<string | undefined> {
  const key = value.trim();
  const label = providerLabel(provider);
  if (!key) return `Paste your ${label} API key`;
  if (!/^[\x21-\x7e]{8,400}$/.test(key)) return `This does not look like an ${label} API key`;
  // `claude setup-token` makes one of these: it belongs in GitHub's secrets, and Kairen must not hold it.
  if (key.startsWith("sk-ant-oat")) return "This is a Claude plan token, not an API key. Kairen must never receive it: add it to your runner repository's Actions secrets as CLAUDE_CODE_OAUTH_TOKEN";
  const { url, headers } = KEY_CHECKS[provider](key);
  try {
    const response = await fetchImpl(url, { headers, cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (response.ok) return undefined;
    if (response.status === 401 || response.status === 403) return `${label} refused this key (HTTP ${response.status}): check that it is complete and active`;
    return `${label} could not check this key (HTTP ${response.status}): try again in a moment`;
  } catch {
    return `Kairen could not reach ${label} to check this key: try again in a moment`;
  }
}
