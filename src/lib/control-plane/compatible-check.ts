import type { CompatibleEndpoint } from "@/lib/ai-providers";
import { CompatibleAdapter, ModelCallError, type StreamMessage, type StreamToolDefinition } from "@/lib/council/providers";

/**
 * What a model of an OpenAI-compatible service must show before an agent can
 * be seated on it: an answer in the JSON asked for, which every mission step
 * needs, then a tool called and its result used, which Veqi needs. Two or
 * three short calls, on the owner's key.
 */

const TIMEOUT_MS = 45_000;

const CITY_TOOL: StreamToolDefinition = {
  name: "get_temperature",
  description: "The temperature in a city right now, in degrees Celsius.",
  parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"], additionalProperties: false },
};

function why(error: unknown, host: string): string {
  if (!(error instanceof ModelCallError)) return "the test failed";
  if (error.code === "authentication") return `${host} refused the key`;
  if (error.code === "network_error") return `Kairen could not reach ${host}`;
  if (error.code === "timeout") return "it did not answer in time";
  if (error.code === "structured_output_invalid") return "it did not answer in the JSON it was asked for, which the missions need";
  return error.message;
}

/** Why the model cannot be offered to the agents, or undefined when it passes. */
export async function checkCompatibleModel(endpoint: Pick<CompatibleEndpoint, "url" | "apiKey">, model: string, fetchImpl: typeof fetch = fetch): Promise<string | undefined> {
  const adapter = new CompatibleAdapter(endpoint, fetchImpl);
  // One deadline for all the calls: the person is waiting in front of the form.
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    await adapter.invoke({
      model,
      system: "You extract facts.",
      user: "Paris is the capital of France. It has 20 districts.",
      response: {
        name: "city",
        schema: { type: "object", properties: { capital: { type: "string" }, districts: { type: "integer" } }, required: ["capital", "districts"], additionalProperties: false },
        validate: (value) => {
          const { capital, districts } = (value ?? {}) as { capital?: unknown; districts?: unknown };
          if (typeof capital !== "string" || typeof districts !== "number") throw new Error("capital or districts is missing");
          return value;
        },
      },
      signal,
    });
    const messages: StreamMessage[] = [{ role: "user", content: "What is the temperature in Paris right now? Use the tool." }];
    const turn = async () => {
      let text = "";
      const toolCalls: { id: string; name: string; arguments: unknown }[] = [];
      for await (const event of adapter.stream({ model, system: "You answer in one short sentence.", messages, tools: [CITY_TOOL], signal })) {
        if (event.type === "text_delta") text += event.text;
        if (event.type === "tool_call") toolCalls.push({ id: event.id, name: event.name, arguments: event.arguments });
      }
      return { text, toolCalls };
    };
    const { text, toolCalls } = await turn();
    if (toolCalls[0]?.name !== CITY_TOOL.name) return "it did not call the tool it was given, which Veqi needs";
    messages.push({ role: "assistant", text, toolCalls }, ...toolCalls.map((call) => ({ role: "tool" as const, toolCallId: call.id, content: "21" })));
    if (!(await turn()).text.trim()) return "it said nothing once it had the tool's result";
    return undefined;
  } catch (error) {
    if (signal.aborted) return "it did not answer in time";
    return why(error, new URL(endpoint.url).host);
  }
}
