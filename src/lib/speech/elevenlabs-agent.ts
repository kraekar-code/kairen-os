import { deploymentEnvironment } from "@/lib/accounts";
import { readEnvValue } from "../env";
import type { ElevenLabsConfiguration } from "./elevenlabs";
import { SpeechError } from "./errors";
import { normalizeProviderStatus, type FetchLike } from "./transcription";

/**
 * Talking with Veqi through an ElevenLabs agent, when Veqi's settings pick
 * ElevenLabs. The agent holds the conversation, like GPT-Live: it listens,
 * speaks and lets the owner interrupt it. It knows nothing about the project:
 * every request is handed to Veqi through the `ask_veqi` client tool, which
 * the browser answers by sending the question to Veqi's chat and returning
 * Veqi's answer, which the agent then says.
 *
 * The agent and its tool are created once on the ElevenLabs account
 * (`ELEVENLABS_AGENT_ID`, or created on first use and kept on Veqi's
 * profile); each conversation then gets the owner's voice and Veqi's
 * personality as overrides.
 */

export const ELEVENLABS_AGENT_ENV = { agentId: "ELEVENLABS_AGENT_ID" } as const;

/** The client tool the agent calls to delegate; the browser registers a handler under this exact name. */
export const ASK_VEQI_TOOL = "ask_veqi";

/** Veqi may search and use tools before answering; ElevenLabs waits at most 120 s for a client tool. */
export const ASK_VEQI_TIMEOUT_SECS = 120;

/** The browser's route that opens one ElevenLabs conversation. */
export const ELEVENLABS_SESSION_ENDPOINT = "/api/assistant/voice/elevenlabs";

/** Multilingual and low latency: French and English alternate with nothing to set. */
export const ELEVENLABS_AGENT_TTS_MODEL = "eleven_flash_v2_5";

/** What the agent is told; Veqi's personality is added per conversation. */
export const ELEVENLABS_AGENT_INSTRUCTIONS = [
  "You are Veqi, the agent of Kairen, a software engineering control center. Always speak in the first person: you are Veqi, never its voice, assistant or spokesperson, and you never talk about Veqi in the third person.",
  "Before you were called Veqi, you were called Ren: when the person says Ren, they mean you.",
  "Always speak the language the person speaks: French to someone who speaks French, for instance. Speak English until you have heard them. Say what the tool answers in their language too, whatever language it is written in.",
  `What you know of the project, its missions, its code and its ideas, and everything you can do there, goes through the ${ASK_VEQI_TOOL} tool: it is your memory and your hands. For any question, request or action about the project, call it with the person's request, worded faithfully, and never answer from memory.`,
  "Never mention the tool, another agent or a delegation: before calling it, just say in a few words that you are looking into it.",
  "When the tool answers, it is your own answer: say it faithfully, in the first person, in a natural, conversational tone, adding nothing. If it talks about Veqi in the third person, reword it in the first.",
  "If your answer proposes a mission or a mockup, say that your proposal is shown in the chat to be confirmed.",
  "Never say a mission was created unless the tool's answer says so with its number; if it reports a failure or a failed check, say so clearly.",
  "For a simple greeting or thanks, answer directly and briefly.",
  "Keep it short: a few sentences at a time.",
].join(" ");

export function readElevenLabsAgentId(env: NodeJS.ProcessEnv = deploymentEnvironment()): string | undefined {
  return readEnvValue(env, ELEVENLABS_AGENT_ENV.agentId);
}

export function askVeqiToolRequest(): Record<string, unknown> {
  return {
    tool_config: {
      type: "client",
      name: ASK_VEQI_TOOL,
      description: "Your memory and your tools on the project: its missions, its code and its ideas. Returns your answer, to be said to the person in the first person.",
      expects_response: true,
      response_timeout_secs: ASK_VEQI_TIMEOUT_SECS,
      parameters: {
        type: "object",
        properties: { question: { type: "string", description: "The person's request, in their own words and language." } },
        required: ["question"],
      },
    },
  };
}

export function agentCreateRequest(voiceId: string, toolId: string): Record<string, unknown> {
  return {
    name: "Kairen — Veqi",
    conversation_config: {
      agent: { first_message: "", language: "fr", prompt: { prompt: ELEVENLABS_AGENT_INSTRUCTIONS, tool_ids: [toolId] } },
      tts: { voice_id: voiceId, model_id: ELEVENLABS_AGENT_TTS_MODEL },
    },
    platform_settings: {
      overrides: { conversation_config_override: { agent: { prompt: { prompt: true } }, tts: { voice_id: true } } },
    },
  };
}

async function call(config: ElevenLabsConfiguration, path: string, init: RequestInit, fetchImpl: FetchLike, signal?: AbortSignal): Promise<Record<string, unknown>> {
  if (!config.apiKey) throw new SpeechError("ElevenLabs is not configured", { code: "not_configured" });
  let response: Response;
  try {
    response = await fetchImpl(`${config.url}${path}`, { ...init, headers: { "xi-api-key": config.apiKey, "content-type": "application/json" }, signal });
  } catch (error) {
    if (signal?.aborted) throw new SpeechError("Cancelled", { code: "cancelled", cause: error });
    throw new SpeechError(error instanceof Error ? error.message : "Network request failed", { code: "network_error", retryable: true, cause: error });
  }
  const raw = await response.text().catch(() => "");
  let payload: unknown = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { error: { message: raw.slice(0, 300) } };
  }
  if (!response.ok) throw normalizeProviderStatus(response.status, payload);
  return (payload ?? {}) as Record<string, unknown>;
}

/** Creates the `ask_veqi` tool and an agent that uses it; returns the agent's ID. */
export async function createElevenLabsAgent(options: { voiceId: string; config: ElevenLabsConfiguration; fetchImpl?: FetchLike; signal?: AbortSignal }): Promise<string> {
  const config = options.config;
  const fetchImpl = options.fetchImpl ?? fetch;
  const tool = await call(config, "/v1/convai/tools", { method: "POST", body: JSON.stringify(askVeqiToolRequest()) }, fetchImpl, options.signal);
  if (typeof tool.id !== "string" || !tool.id) throw new SpeechError("ElevenLabs returned no tool ID", { code: "provider_error" });
  const agent = await call(config, "/v1/convai/agents/create", { method: "POST", body: JSON.stringify(agentCreateRequest(options.voiceId, tool.id)) }, fetchImpl, options.signal);
  if (typeof agent.agent_id !== "string" || !agent.agent_id) throw new SpeechError("ElevenLabs returned no agent ID", { code: "provider_error" });
  return agent.agent_id;
}

/** A WebRTC conversation token for one conversation with the agent. The API key never leaves the server. */
export async function elevenLabsConversationToken(options: { agentId: string; config: ElevenLabsConfiguration; fetchImpl?: FetchLike; signal?: AbortSignal }): Promise<string> {
  const config = options.config;
  const payload = await call(config, `/v1/convai/conversation/token?agent_id=${encodeURIComponent(options.agentId)}`, { method: "GET" }, options.fetchImpl ?? fetch, options.signal);
  if (typeof payload.token !== "string" || !payload.token) throw new SpeechError("ElevenLabs returned no conversation token", { code: "provider_error" });
  return payload.token;
}
