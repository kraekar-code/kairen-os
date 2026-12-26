import { readEnvValue } from "../council/provider-config";
import { readElevenLabsConfiguration, type ElevenLabsConfiguration } from "./elevenlabs";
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
  "Tu es Veqi, l'agent de Kairen, un centre de contrôle d'ingénierie logicielle. Tu parles toujours à la première personne : tu es Veqi, jamais sa voix, son assistant ou son porte-parole, et tu ne parles jamais de Veqi à la troisième personne.",
  "Avant de t'appeler Veqi, tu t'appelais Ren : si la personne dit Ren, elle parle de toi.",
  "Tu parles français par défaut, et anglais si la personne parle anglais.",
  `Ce que tu sais du projet, de ses missions, de son code et de ses idées, et tout ce que tu peux y faire, passe par l'outil ${ASK_VEQI_TOOL} : c'est ta mémoire et tes mains. Pour toute question, demande ou action sur le projet, appelle-le avec la demande de la personne, formulée fidèlement, sans répondre de mémoire.`,
  "Ne mentionne jamais l'outil, un autre agent ou une délégation : avant de l'appeler, dis simplement en quelques mots que tu regardes.",
  "Quand l'outil répond, c'est ta propre réponse : dis-la fidèlement, à la première personne, sur un ton naturel et conversationnel, sans rien ajouter. Si elle parle de Veqi à la troisième personne, reformule-la à la première.",
  "Si ta réponse propose une mission ou une maquette, dis que ta proposition est affichée dans le chat pour être confirmée.",
  "Ne dis jamais qu'une mission est créée si la réponse de l'outil ne le dit pas avec son numéro ; si elle signale un échec ou une vérification ratée, dis-le clairement.",
  "Pour une simple salutation ou un remerciement, réponds directement, brièvement.",
  "Reste bref : quelques phrases à la fois.",
].join(" ");

export function readElevenLabsAgentId(env: NodeJS.ProcessEnv = process.env): string | undefined {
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
export async function createElevenLabsAgent(options: { voiceId: string; config?: ElevenLabsConfiguration; fetchImpl?: FetchLike; signal?: AbortSignal }): Promise<string> {
  const config = options.config ?? readElevenLabsConfiguration();
  const fetchImpl = options.fetchImpl ?? fetch;
  const tool = await call(config, "/v1/convai/tools", { method: "POST", body: JSON.stringify(askVeqiToolRequest()) }, fetchImpl, options.signal);
  if (typeof tool.id !== "string" || !tool.id) throw new SpeechError("ElevenLabs returned no tool ID", { code: "provider_error" });
  const agent = await call(config, "/v1/convai/agents/create", { method: "POST", body: JSON.stringify(agentCreateRequest(options.voiceId, tool.id)) }, fetchImpl, options.signal);
  if (typeof agent.agent_id !== "string" || !agent.agent_id) throw new SpeechError("ElevenLabs returned no agent ID", { code: "provider_error" });
  return agent.agent_id;
}

/** A WebRTC conversation token for one conversation with the agent. The API key never leaves the server. */
export async function elevenLabsConversationToken(options: { agentId: string; config?: ElevenLabsConfiguration; fetchImpl?: FetchLike; signal?: AbortSignal }): Promise<string> {
  const config = options.config ?? readElevenLabsConfiguration();
  const payload = await call(config, `/v1/convai/conversation/token?agent_id=${encodeURIComponent(options.agentId)}`, { method: "GET" }, options.fetchImpl ?? fetch, options.signal);
  if (typeof payload.token !== "string" || !payload.token) throw new SpeechError("ElevenLabs returned no conversation token", { code: "provider_error" });
  return payload.token;
}
