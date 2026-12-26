import { ModelCallError, type ModelRegistry } from "@/lib/council/providers";

/**
 * Seats run on the lightest current model (Claude Haiku 5.5, GPT-6 Luna).
 * When one of them answers with something unusable (it does not match the
 * schema, or the parser rejects it), the call is asked once more on the same
 * provider's everyday model, rather than failing the step: the cheap model
 * does the bulk of the work, and the strong one only the cases it misses.
 * The escalated call is recorded with `escalatedFrom`, so the Costs page
 * shows how often each purpose needs it.
 */
const LIGHT_MODELS = new Set(["claude-haiku-5-5", "claude-haiku-4-5", "gpt-6-luna"]);
const STRONGER: Record<string, readonly string[]> = {
  anthropic: ["claude-sonnet-5-5", "claude-sonnet-5"],
  openai: ["gpt-6-sol"],
};

/** The configured model an unusable answer from `modelId` is asked again on, or undefined when `modelId` is not a light model or nothing stronger is registered. */
export function escalationModel(registry: ModelRegistry, modelId: string): string | undefined {
  const configured = registry.get(modelId);
  if (!configured || !LIGHT_MODELS.has(configured.model)) return undefined;
  const models = registry.list();
  for (const wanted of STRONGER[configured.provider] ?? []) {
    const match = models.find((candidate) => candidate.provider === configured.provider && candidate.model === wanted);
    if (match) return match.id;
  }
  return undefined;
}

/** Whether a call failed because the model's answer was unusable, rather than on the way to it. */
export function isUnusableAnswer(error: unknown): boolean {
  return error instanceof ModelCallError && error.code === "structured_output_invalid";
}
