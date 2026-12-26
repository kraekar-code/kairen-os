import { deriveKey, openSecret, sealSecret } from "@/lib/secret-box";
import { AI_PROVIDERS, type AiConnectionRecord, type AiMode, type AiProvider } from "./domain/ai";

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

export const AI_KEY_VARIABLES: Record<AiProvider, string> = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", elevenlabs: "ELEVENLABS_API_KEY" };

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

export class AiConnection {
  private record: AiConnectionRecord | undefined;
  private opened: Partial<Record<AiProvider, string>> = {};
  private effective: NodeJS.ProcessEnv;
  private readAt = Number.NEGATIVE_INFINITY;
  private reading: Promise<void> | undefined;
  private readonly listeners: Array<() => void> = [];

  constructor(
    private readonly store: AiConnectionStore,
    private readonly base: NodeJS.ProcessEnv,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.effective = base;
  }

  get mode(): AiMode {
    return this.record?.mode ?? "api";
  }

  /** The environment, with the keys entered in Kairen where it sets none. */
  env(): NodeJS.ProcessEnv {
    return this.effective;
  }

  source(provider: AiProvider): AiKeySource {
    if (this.base[AI_KEY_VARIABLES[provider]]?.trim()) return "environment";
    if (!this.record?.keys[provider]) return "none";
    return this.opened[provider] ? "stored" : "unreadable";
  }

  hint(provider: AiProvider): string | undefined {
    return this.source(provider) === "stored" ? this.record?.keys[provider]?.hint : undefined;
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
      .then((record) => {
        this.readAt = this.clock().getTime();
        if (record?.updatedAt !== this.record?.updatedAt) this.apply(record);
      })
      .finally(() => {
        this.reading = undefined;
      });
    await this.reading;
  }

  async setMode(mode: AiMode): Promise<void> {
    await this.save((record) => ({ ...record, mode }));
  }

  async setKey(provider: AiProvider, value: string): Promise<void> {
    const key = this.sealingKey();
    if (!key) throw new AiConnectionError("Kairen cannot keep a key without AUTH_SECRET: set it, or set the key as an environment variable");
    const plain = value.trim();
    await this.save((record) => ({ ...record, keys: { ...record.keys, [provider]: { sealed: sealSecret(plain, key, provider), hint: plain.slice(-4), updatedAt: this.clock().toISOString() } } }));
  }

  async removeKey(provider: AiProvider): Promise<void> {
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
    this.apply(next);
    this.readAt = this.clock().getTime();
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
      const stored = record?.keys[provider];
      if (!stored || !key) continue;
      try {
        this.opened[provider] = openSecret(stored.sealed, key, provider);
      } catch {
        // Sealed under another AUTH_SECRET: `source` says so, and the key is entered again.
        continue;
      }
      if (!env[AI_KEY_VARIABLES[provider]]?.trim()) env[AI_KEY_VARIABLES[provider]] = this.opened[provider];
    }
    this.effective = record ? env : this.base;
    for (const listener of this.listeners) listener();
  }
}

/** The request that costs nothing and says whether a key is accepted. */
const KEY_CHECKS: Record<AiProvider, (key: string) => { url: string; headers: Record<string, string> }> = {
  anthropic: (key) => ({ url: "https://api.anthropic.com/v1/models?limit=1", headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } }),
  openai: (key) => ({ url: "https://api.openai.com/v1/models", headers: { Authorization: `Bearer ${key}` } }),
  elevenlabs: (key) => ({ url: "https://api.elevenlabs.io/v1/voices?page_size=1", headers: { "xi-api-key": key } }),
};

export const AI_PROVIDER_LABELS: Record<AiProvider, string> = { anthropic: "Anthropic", openai: "OpenAI", elevenlabs: "ElevenLabs" };

/** Why the key cannot be used, or undefined when its provider accepts it. */
export async function checkAiKey(provider: AiProvider, value: string, fetchImpl: typeof fetch = fetch): Promise<string | undefined> {
  const key = value.trim();
  const label = AI_PROVIDER_LABELS[provider];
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
