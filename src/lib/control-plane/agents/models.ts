import { compatibleEndpoint, MODEL_PROVIDERS, providerReady } from "@/lib/ai-providers";
import { modelRegistryFromEnv, ModelRegistry, type ConfiguredModel } from "@/lib/council/providers";
import { BUILT_IN_MODELS, type ModelOption } from "./catalog";

/**
 * The models Kairen's agents may run on: every model the deployment declares
 * (KAIREN_MODELS_JSON), then the built-in Claude
 * models when ANTHROPIC_API_KEY is set and the built-in OpenAI models when
 * OPENAI_API_KEY is set, so a seat can change models without a redeploy and
 * the API keys are all a deployment needs, then the models named with an
 * OpenAI-compatible service's address. When the missions run on the
 * owner's Claude plan (`plan`), the Claude models need no key.
 */

/**
 * Whether a model takes an effort level. Claude takes one from the 4.6
 * generation on, except Haiku; sending one to another model is a 400. The
 * models of an OpenAI-compatible service each have their own levels, or none:
 * they run at their default. Model
 * IDs this cannot read keep what their declaration says.
 */
export function supportsEffort(model: Pick<ConfiguredModel, "provider" | "model" | "capabilities">): boolean {
  if (!model.capabilities.reasoningEffort) return false;
  if (model.provider === "compatible") return false;
  if (model.provider !== "anthropic") return true;
  if (/haiku/i.test(model.model)) return false;
  const version = /claude-(?:opus|sonnet)-(\d+)(?:-(\d+))?/i.exec(model.model) ?? /claude-(\d+)(?:-(\d+))?-(?:opus|sonnet)/i.exec(model.model);
  if (!version) return true;
  const major = Number(version[1]);
  // A dated snapshot (claude-opus-4-20250514) has no minor version.
  const minor = version[2] && version[2].length <= 2 ? Number(version[2]) : 0;
  return major > 4 || (major === 4 && minor >= 6);
}

/** The labels modelRegistryFromEnv gives a declared model when none is set. */
const DEFAULT_DECLARED_LABELS = new Set(["Anthropic primary", "OpenAI primary"]);

/**
 * A declared model that is a built-in, under a default label, takes the
 * built-in's name ("Claude Sonnet 5.5", not "Anthropic primary"); its id
 * stays, so the seats saved on it keep it.
 */
function declaredLabel(model: ConfiguredModel): string {
  if (!DEFAULT_DECLARED_LABELS.has(model.label)) return model.label;
  return BUILT_IN_MODELS.find((preset) => preset.provider === model.provider && preset.model === model.model)?.label ?? model.label;
}

export function agentModelRegistry(env: NodeJS.ProcessEnv = process.env, plan = false): ModelRegistry {
  const declared = modelRegistryFromEnv(env);
  const models: ConfiguredModel[] = declared.list().map((model) => ({ ...model, label: declaredLabel(model), capabilities: { ...model.capabilities, reasoningEffort: supportsEffort(model) } }));
  for (const provider of MODEL_PROVIDERS) {
    if (!providerReady(env, provider) && !(plan && provider === "anthropic")) continue;
    for (const preset of BUILT_IN_MODELS.filter((model) => model.provider === provider)) {
      if (models.some((model) => model.id === preset.id || (model.provider === provider && model.model === preset.model))) continue;
      models.push({
        id: preset.id,
        label: preset.label,
        provider,
        model: preset.model,
        family: `${provider}:${preset.model}`,
        capabilities: { structuredOutput: true, reasoningEffort: preset.effort, temperature: true },
      });
    }
  }
  for (const model of compatibleEndpoint(env)?.models ?? []) {
    const id = `compatible.${model}`;
    if (models.some((known) => known.id === id || (known.provider === "compatible" && known.model === model))) continue;
    models.push({ id, label: model, provider: "compatible", model, family: `compatible:${model}`, capabilities: { structuredOutput: true, reasoningEffort: false, temperature: true } });
  }
  return new ModelRegistry(models, declared.configurationNotes);
}

export function modelOptions(registry: ModelRegistry): ModelOption[] {
  return registry.list().map(({ id, label, provider, model, capabilities }) => ({ id, label, provider, model, effort: capabilities.reasoningEffort }));
}
