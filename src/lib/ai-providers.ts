import { readEnvValue } from "./env";

/**
 * The services Kairen holds an API key for: the one list of their names and
 * of the variable each key is set in. `models`: whether Kairen's agents can
 * run on it (the others only speak). What a provider needs beyond that
 * lives with the code that calls it.
 *
 * `compatible` is any other service that speaks OpenAI's chat completions
 * (OpenRouter, Mistral, Groq, DeepSeek, Ollama…): the deployment names its
 * address and its models too, and its key is optional (`compatibleEndpoint`).
 */
const PROVIDERS = {
  anthropic: { label: "Anthropic", keyVariable: "ANTHROPIC_API_KEY", models: true },
  openai: { label: "OpenAI", keyVariable: "OPENAI_API_KEY", models: true },
  elevenlabs: { label: "ElevenLabs", keyVariable: "ELEVENLABS_API_KEY", models: false },
  compatible: { label: "OpenAI-compatible", keyVariable: "KAIREN_COMPATIBLE_API_KEY", models: true },
} as const;

export type AiProvider = keyof typeof PROVIDERS;
/** A provider Kairen knows the address of: its key is all it needs. */
export type KnownProvider = Exclude<AiProvider, "compatible">;
/** A provider whose models Kairen's agents can run on. */
export type ModelProviderId = { [Id in AiProvider]: (typeof PROVIDERS)[Id]["models"] extends true ? Id : never }[AiProvider];

export const AI_PROVIDERS = Object.keys(PROVIDERS) as AiProvider[];
export const MODEL_PROVIDERS = AI_PROVIDERS.filter((id): id is ModelProviderId => PROVIDERS[id].models);

export function isAiProvider(value: unknown): value is AiProvider {
  return typeof value === "string" && (AI_PROVIDERS as string[]).includes(value);
}

export function isKnownProvider(value: unknown): value is KnownProvider {
  return isAiProvider(value) && value !== "compatible";
}

export function isModelProvider(value: unknown): value is ModelProviderId {
  return typeof value === "string" && (MODEL_PROVIDERS as string[]).includes(value);
}

export function providerLabel(provider: AiProvider): string {
  return PROVIDERS[provider].label;
}

/** The environment variable that holds a provider's key. */
export function keyVariable(provider: AiProvider): string {
  return PROVIDERS[provider].keyVariable;
}

/**
 * A provider's key in `env`. On the server, pass the environment of the AI
 * connection (`aiEnvironment()`), not `process.env`: only the first holds
 * the keys entered in Settings.
 */
export function providerKey(env: Readonly<Record<string, string | undefined>>, provider: AiProvider): string | undefined {
  return readEnvValue(env, PROVIDERS[provider].keyVariable);
}

/** An OpenAI-compatible service: where it answers, its key when it asks for one, and the models to offer. */
export interface CompatibleEndpoint {
  /** Without a trailing slash; the calls go to `<url>/chat/completions`. */
  url: string;
  apiKey?: string;
  models: string[];
}

export const COMPATIBLE_URL_VARIABLE = "KAIREN_COMPATIBLE_URL";
export const COMPATIBLE_MODELS_VARIABLE = "KAIREN_COMPATIBLE_MODELS";
export const MAX_COMPATIBLE_MODELS = 10;

/** A machine on the owner's own network, the only place a key may travel to unencrypted. */
function isLocalHost(host: string): boolean {
  return host === "localhost" || host === "[::1]" || host.endsWith(".local") || /^(?:127|10)\.\d+\.\d+\.\d+$/.test(host) || /^192\.168\.\d+\.\d+$/.test(host) || /^172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host) || /^[a-z0-9-]*[a-z-][a-z0-9-]*$/.test(host);
}

/** The base address of an OpenAI-compatible service as it was typed, or why it cannot be used. */
export function parseCompatibleUrl(value: string): { url: string } | { problem: string } {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return { problem: "Enter the service's full address, such as https://openrouter.ai/api/v1" };
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocalHost(url.hostname))) return { problem: "The address must start with https:// (http:// only for a machine on your own network)" };
  if (url.username || url.password || url.search || url.hash) return { problem: "Enter the address alone, without a key or parameters in it" };
  // The full endpoint is what some services' pages show: the base address is meant.
  return { url: `${url.origin}${url.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/, "")}` };
}

/** The model names in a list separated by commas or new lines, each once. */
export function parseModelNames(value: string | undefined): string[] {
  return [...new Set((value ?? "").split(/[\n,]/).map((name) => name.trim()).filter(Boolean))];
}

/** The OpenAI-compatible service of `env`, or undefined when it names none or an address that cannot be used. */
export function compatibleEndpoint(env: Readonly<Record<string, string | undefined>>): CompatibleEndpoint | undefined {
  const address = readEnvValue(env, COMPATIBLE_URL_VARIABLE);
  const parsed = address ? parseCompatibleUrl(address) : undefined;
  if (!parsed || !("url" in parsed)) return undefined;
  const apiKey = providerKey(env, "compatible");
  return { url: parsed.url, models: parseModelNames(env[COMPATIBLE_MODELS_VARIABLE]), ...(apiKey ? { apiKey } : {}) };
}

/** Whether `env` holds what a provider's calls need: its key, or for an OpenAI-compatible service its address. */
export function providerReady(env: Readonly<Record<string, string | undefined>>, provider: AiProvider): boolean {
  return provider === "compatible" ? compatibleEndpoint(env) !== undefined : providerKey(env, provider) !== undefined;
}

/** The variable without which a provider cannot be called. */
export function requiredVariable(provider: AiProvider): string {
  return provider === "compatible" ? COMPATIBLE_URL_VARIABLE : keyVariable(provider);
}
