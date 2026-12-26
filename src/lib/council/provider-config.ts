import { AI_PROVIDERS, COMPATIBLE_URL_VARIABLE, isModelProvider, keyVariable, MODEL_PROVIDERS, parseCompatibleUrl, type ModelProviderId } from "@/lib/ai-providers";
import { nameInUse, readEnvValue, readRenamed } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import type { ConfiguredModel, ModelCapabilities } from "./providers";

/**
 * The models a deployment declares, on top of the built-in ones: a JSON list
 * in `KAIREN_MODELS_JSON` (docs/model-configuration.md). Without it, the older
 * one-model-per-provider variables are still read (`LEGACY_MODEL_VARIABLES`).
 *
 * An entry is registered only when its provider can be called (its API key, or
 * the address of an OpenAI-compatible service); the keys
 * live in their own variables and never in the JSON. Nothing here throws: an
 * entry that cannot be used is dropped, with a note that says why and never
 * quotes a key.
 */

const DEFAULT_CAPABILITIES: ModelCapabilities = { structuredOutput: true, reasoningEffort: true, temperature: true };

/** One model per provider, as deployments declared it before the list: read only when there is no list, and not to be extended. */
const LEGACY_MODEL_VARIABLES: readonly { provider: ModelProviderId; id: string; defaultLabel: string; model: string; label: string; family: string }[] = [
  { provider: "openai", id: "openai.primary", defaultLabel: "OpenAI primary", model: "COUNCIL_OPENAI_MODEL", label: "COUNCIL_OPENAI_LABEL", family: "COUNCIL_OPENAI_FAMILY" },
  { provider: "anthropic", id: "anthropic.primary", defaultLabel: "Anthropic primary", model: "COUNCIL_ANTHROPIC_MODEL", label: "COUNCIL_ANTHROPIC_LABEL", family: "COUNCIL_ANTHROPIC_FAMILY" },
];

export interface DeclaredModels {
  /** The well-formed entries, in declaration order, before the API key check. */
  models: ConfiguredModel[];
  /** One note per problem in the declaration. */
  notes: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** Quotes are kept: removing them would guess at the intent, and a quoted value is almost always a .env line copied one field too wide. */
function quoteNotes(env: NodeJS.ProcessEnv, names: readonly string[]): string[] {
  return names.flatMap((name) => {
    const value = readEnvValue(env, name);
    return value && value.length > 1 && /^(".*"|'.*')$/.test(value) ? [`${name} is wrapped in quotes; the quotes are part of the value`] : [];
  });
}

/** The entries of the JSON list held by the variable `name`. */
function parseModelList(name: string, raw: string): DeclaredModels {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { models: [], notes: [`${name} is not valid JSON (${errorMessage(error)}); no model was registered from it`] };
  }
  if (!Array.isArray(parsed)) return { models: [], notes: [`${name} must be a JSON array of model entries; no model was registered from it`] };

  const notes: string[] = [];
  const models = new Map<string, ConfiguredModel>();
  parsed.forEach((item: unknown, index: number) => {
    const where = `${name}[${index}]`;
    if (!isRecord(item)) return void notes.push(`${where}: ignored, an entry must be an object`);
    const id = trimmedString(item.id);
    if (!id) return void notes.push(`${where}: ignored, "id" must be a non-empty string`);
    const provider = trimmedString(item.provider);
    if (!isModelProvider(provider)) return void notes.push(`${where} (${id}): ignored, unknown provider '${provider ?? ""}' (expected ${MODEL_PROVIDERS.join(" or ")})`);
    const model = trimmedString(item.model);
    if (!model) return void notes.push(`${where} (${id}): ignored, "model" must be a non-empty string`);
    if (models.has(id)) return void notes.push(`${where}: ignored, duplicate id '${id}' (the first entry wins)`);
    // Two entries pointing at the same underlying model declare the same family, to avoid looking distinct.
    models.set(id, { id, label: trimmedString(item.label) ?? id, provider, model, family: trimmedString(item.family) ?? `${provider}:${model}`, capabilities: DEFAULT_CAPABILITIES });
  });
  return { models: [...models.values()], notes };
}

function legacyModels(env: NodeJS.ProcessEnv): ConfiguredModel[] {
  return LEGACY_MODEL_VARIABLES.flatMap((names) => {
    const model = readEnvValue(env, names.model);
    if (!model) return [];
    return [{ id: names.id, label: readEnvValue(env, names.label) ?? names.defaultLabel, provider: names.provider, model, family: readEnvValue(env, names.family) ?? `${names.provider}:${model}`, capabilities: DEFAULT_CAPABILITIES }];
  });
}

export function readDeclaredModels(env: NodeJS.ProcessEnv = process.env): DeclaredModels {
  const list = nameInUse(env, "KAIREN_MODELS_JSON");
  const legacyNames = LEGACY_MODEL_VARIABLES.map((names) => names.model);
  const declared = list ? parseModelList(list, readRenamed(env, "KAIREN_MODELS_JSON")!) : { models: legacyModels(env), notes: [] };
  const notes = [...quoteNotes(env, [...AI_PROVIDERS.map(keyVariable), ...(list ? [] : legacyNames)]), ...declared.notes];
  const address = readEnvValue(env, COMPATIBLE_URL_VARIABLE);
  const parsed = address ? parseCompatibleUrl(address) : undefined;
  if (parsed && "problem" in parsed) notes.push(`${COMPATIBLE_URL_VARIABLE} is ignored: ${parsed.problem}`);
  if (list) for (const name of legacyNames) if (readEnvValue(env, name)) notes.push(`${name} is ignored because ${list} is set`);
  return { models: declared.models, notes };
}
