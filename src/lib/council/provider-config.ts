import type { ConfiguredModel, ModelCapabilities, ProviderId } from "./providers";
import { errorMessage } from "@/lib/error-message";

/**
 * Provider configuration is environment-driven. Two shapes are supported:
 *
 * - `COUNCIL_MODELS_JSON`, a declared list of N models across the providers
 *   (the id of each entry is what a session selects);
 * - the historical one-model-per-provider pairs (`OPENAI_API_KEY` +
 *   `COUNCIL_OPENAI_MODEL`, `ANTHROPIC_API_KEY` + `COUNCIL_ANTHROPIC_MODEL`),
 *   used when the JSON list is absent so an existing deployment keeps running.
 *
 * In both shapes an entry is registered only when its provider's API key is
 * present; the keys live in their own variables and never in the JSON. A
 * single missing half silently removes a model, which surfaces much later as
 * `NO_MODELS_CONFIGURED` with nothing pointing at the cause. This module reads
 * those variables in one place and describes what it found, so the runtime can
 * report the configuration without ever exposing a secret, and so a malformed
 * entry is reported instead of taking the council down at startup.
 */

export type EnvValueState = "set" | "blank" | "missing";

export interface EnvVariableStatus {
  name: string;
  state: EnvValueState;
  /**
   * The effective value, echoed only for variables that are not secrets, so a
   * typo in a model ID is visible. Never populated for an API key.
   */
  value?: string;
  /** Non-fatal observations about the raw value (paste artefacts). */
  warnings: string[];
}

/** Where the registry's model list comes from. */
export type ModelSource = "models_json" | "env_pairs";

export interface ProviderConfigurationStatus {
  provider: ProviderId;
  /**
   * `complete`: at least one model of this provider is registered.
   * `incomplete`: models were declared (or a pair variable set) but a required
   * variable is missing, so none is registered.
   * `unused`: `COUNCIL_MODELS_JSON` declares no model for this provider.
   */
  status: "complete" | "incomplete" | "unused";
  source: ModelSource;
  apiKey: EnvVariableStatus;
  /** `COUNCIL_<PROVIDER>_MODEL` for the pairs, `COUNCIL_MODELS_JSON` for the list. */
  model: EnvVariableStatus;
  /** Registry ids declared for this provider in `COUNCIL_MODELS_JSON`, before the API key check. */
  declaredModelIds?: string[];
  /** Variable names that must be set for this provider to register. */
  missing: string[];
}

interface ProviderEnvNames {
  apiKey: string;
  model: string;
  label: string;
  family: string;
}

export const COUNCIL_PROVIDER_ENV: Record<ProviderId, ProviderEnvNames> = {
  openai: {
    apiKey: "OPENAI_API_KEY",
    model: "COUNCIL_OPENAI_MODEL",
    label: "COUNCIL_OPENAI_LABEL",
    family: "COUNCIL_OPENAI_FAMILY",
  },
  anthropic: {
    apiKey: "ANTHROPIC_API_KEY",
    model: "COUNCIL_ANTHROPIC_MODEL",
    label: "COUNCIL_ANTHROPIC_LABEL",
    family: "COUNCIL_ANTHROPIC_FAMILY",
  },
};

export const PROVIDER_IDS = Object.keys(COUNCIL_PROVIDER_ENV) as ProviderId[];

/** Variable holding the declared model list (a JSON array; see docs/model-configuration.md). */
export const COUNCIL_MODELS_JSON_ENV = "COUNCIL_MODELS_JSON";

const DEFAULT_CAPABILITIES: ModelCapabilities = { structuredOutput: true, reasoningEffort: true, temperature: true };

const QUOTE_PAIRS = ['""', "''"];

/**
 * Surrounding whitespace is never part of an API key or a model ID: a value
 * pasted into a dashboard field with a trailing newline is the same value.
 * Anything that trims to nothing counts as absent — an environment variable
 * created with an empty value must not look configured.
 */
export function readEnvValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const trimmed = env[name]?.trim();
  return trimmed ? trimmed : undefined;
}

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === "string" && (PROVIDER_IDS as string[]).includes(value);
}

function describeEnvVariable(env: NodeJS.ProcessEnv, name: string, secret: boolean): EnvVariableStatus {
  const raw = env[name];
  const value = readEnvValue(env, name);
  const warnings: string[] = [];

  if (raw !== undefined && value !== undefined && raw !== value) {
    warnings.push(`${name} had surrounding whitespace, which was ignored`);
  }
  if (value !== undefined && value.length > 1 && QUOTE_PAIRS.some((pair) => value.startsWith(pair[0]) && value.endsWith(pair[1]))) {
    // Kept verbatim: stripping quotes would guess at the intent, and a quoted
    // value is almost always a .env line copied one field too wide.
    warnings.push(`${name} is wrapped in quotes; the quotes are part of the value`);
  }

  const state: EnvValueState = value !== undefined ? "set" : raw !== undefined ? "blank" : "missing";
  return { name, state, ...(secret || value === undefined ? {} : { value }), warnings };
}

// ---------------------------------------------------------------------------
// COUNCIL_MODELS_JSON
// ---------------------------------------------------------------------------

export interface DeclaredModels {
  /** True when `COUNCIL_MODELS_JSON` is set, even if nothing usable came out of it. */
  declared: boolean;
  /** Every well-formed entry, in declaration order, before the API key check. */
  entries: ConfiguredModel[];
  /** One note per rejected entry or per structural problem; never a thrown error. */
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

/**
 * Parses the declared model list. A malformed variable, a duplicate id or an
 * unknown provider drops the offending entry (or the whole list when it is not
 * even an array) and explains why in `notes`; nothing here throws, so a bad
 * entry never prevents the rest of the council from starting.
 */
export function readDeclaredModels(env: NodeJS.ProcessEnv = process.env): DeclaredModels {
  const raw = readEnvValue(env, COUNCIL_MODELS_JSON_ENV);
  if (raw === undefined) return { declared: false, entries: [], notes: [] };

  const notes: string[] = [];
  for (const provider of PROVIDER_IDS) {
    const name = COUNCIL_PROVIDER_ENV[provider].model;
    if (readEnvValue(env, name) !== undefined) notes.push(`${name} is ignored because ${COUNCIL_MODELS_JSON_ENV} is set`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const reason = errorMessage(error);
    notes.push(`${COUNCIL_MODELS_JSON_ENV} is not valid JSON (${reason}); no model was registered from it`);
    return { declared: true, entries: [], notes };
  }
  if (!Array.isArray(parsed)) {
    notes.push(`${COUNCIL_MODELS_JSON_ENV} must be a JSON array of model entries; no model was registered from it`);
    return { declared: true, entries: [], notes };
  }

  const entries: ConfiguredModel[] = [];
  const seen = new Set<string>();
  parsed.forEach((item: unknown, index: number) => {
    const where = `${COUNCIL_MODELS_JSON_ENV}[${index}]`;
    if (!isRecord(item)) {
      notes.push(`${where}: ignored, an entry must be an object`);
      return;
    }
    const id = trimmedString(item.id);
    if (!id) {
      notes.push(`${where}: ignored, "id" must be a non-empty string`);
      return;
    }
    const provider = trimmedString(item.provider);
    if (!isProviderId(provider)) {
      notes.push(`${where} (${id}): ignored, unknown provider '${provider ?? ""}' (expected ${PROVIDER_IDS.join(" or ")})`);
      return;
    }
    const model = trimmedString(item.model);
    if (!model) {
      notes.push(`${where} (${id}): ignored, "model" must be a non-empty string`);
      return;
    }
    if (seen.has(id)) {
      notes.push(`${where}: ignored, duplicate id '${id}' (the first entry wins)`);
      return;
    }
    seen.add(id);
    entries.push({
      id,
      label: trimmedString(item.label) ?? id,
      provider,
      model,
      // What the diversity policy counts: two entries pointing at the same
      // underlying model must declare the same family to avoid looking distinct.
      family: trimmedString(item.family) ?? `${provider}:${model}`,
      capabilities: DEFAULT_CAPABILITIES,
    });
  });
  return { declared: true, entries, notes };
}

// ---------------------------------------------------------------------------
// Per-provider status
// ---------------------------------------------------------------------------

export function describeProviderConfiguration(
  env: NodeJS.ProcessEnv = process.env,
  declared: DeclaredModels = readDeclaredModels(env),
): ProviderConfigurationStatus[] {
  return PROVIDER_IDS.map((provider) => {
    const names = COUNCIL_PROVIDER_ENV[provider];
    const apiKey = describeEnvVariable(env, names.apiKey, true);

    if (declared.declared) {
      const declaredModelIds = declared.entries.filter((entry) => entry.provider === provider).map((entry) => entry.id);
      const model: EnvVariableStatus = { name: COUNCIL_MODELS_JSON_ENV, state: "set", warnings: [] };
      const missing = declaredModelIds.length > 0 && apiKey.state !== "set" ? [apiKey.name] : [];
      const status: ProviderConfigurationStatus["status"] =
        declaredModelIds.length === 0 ? "unused" : missing.length === 0 ? "complete" : "incomplete";
      return { provider, status, source: "models_json", apiKey, model, declaredModelIds, missing };
    }

    const model = describeEnvVariable(env, names.model, false);
    const missing = [apiKey, model].filter((variable) => variable.state !== "set").map((variable) => variable.name);
    return {
      provider,
      status: missing.length === 0 ? "complete" : "incomplete",
      source: "env_pairs",
      apiKey,
      model,
      missing,
    };
  });
}

/**
 * Human-readable notes explaining why providers or models are missing from
 * the registry. Names variables and states, never values, so the text is safe
 * to return to an authenticated caller and to write to a persisted council
 * artifact.
 */
export function configurationNotes(statuses: ProviderConfigurationStatus[]): string[] {
  const notes: string[] = [];
  for (const status of statuses) {
    for (const variable of [status.apiKey, status.model]) notes.push(...variable.warnings);

    if (status.source === "models_json") {
      const ids = status.declaredModelIds ?? [];
      if (status.status === "incomplete") {
        notes.push(
          `${status.provider}: ${ids.length} ${COUNCIL_MODELS_JSON_ENV} ${ids.length === 1 ? "entry" : "entries"} (${ids.join(", ")}) ignored because ${status.apiKey.name} is ${status.apiKey.state}`,
        );
      } else if (status.status === "unused" && status.apiKey.state === "set") {
        notes.push(`${status.provider}: ${status.apiKey.name} is set but ${COUNCIL_MODELS_JSON_ENV} declares no ${status.provider} model`);
      }
      continue;
    }

    if (status.status === "complete") continue;
    if (status.missing.length === 2) {
      notes.push(`${status.provider}: not configured (${status.missing.join(" and ")} are unset)`);
      continue;
    }
    const [present] = [status.apiKey, status.model].filter((variable) => variable.state === "set");
    const [absent] = [status.apiKey, status.model].filter((variable) => variable.state !== "set");
    notes.push(
      `${status.provider}: ignored because ${absent.name} is ${absent.state} while ${present.name} is set — both are required`,
    );
  }
  return notes;
}
