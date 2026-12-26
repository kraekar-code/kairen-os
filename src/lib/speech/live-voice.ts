import { readEnvValue } from "../council/provider-config";
import { SpeechError } from "./errors";
import { normalizeProviderStatus, type FetchLike } from "./transcription";

/**
 * Talking with Veqi out loud.
 *
 * A GPT-Live session holds the conversation itself: it listens and speaks at
 * once, so the owner can interrupt. It thinks nothing on its own about the
 * project. Every request that needs Veqi is delegated to the client (`client`
 * delegation), and the browser sends it to Veqi's ordinary chat, so the answer
 * comes from the same agent, with the same memory and tools, and lands in the
 * same thread as a typed question. What Veqi wrote then goes back to the voice
 * as text to say.
 *
 * Everything here is pure: the session the server asks for, the events the
 * browser reacts to, and the text the voice is given.
 */

export const LIVE_VOICE_ENV = {
  model: "KAIREN_VEQI_VOICE_MODEL",
  voice: "KAIREN_VEQI_VOICE",
  url: "KAIREN_VEQI_VOICE_URL",
} as const;

/** The names these settings had while the assistant was called Ren, still read when the new one is unset. */
export const LEGACY_LIVE_VOICE_ENV = {
  model: "KAIREN_REN_VOICE_MODEL",
  voice: "KAIREN_REN_VOICE",
  url: "KAIREN_REN_VOICE_URL",
} as const;

export const DEFAULT_LIVE_MODEL = "gpt-live-1";
/** The owner's pick in the console; a name the provider does not know fails the session. */
export const DEFAULT_LIVE_VOICE = "brise";

/** The GPT-Live models offered in Veqi's settings; any other name can be typed. */
export const LIVE_MODELS = ["gpt-live-1.2", "gpt-live-1.1", "gpt-live-1"] as const;

/** OpenAI's built-in GPT-Live voices (developers.openai.com/api/docs/guides/live-conversations); a custom voice's ID can be typed too. */
export const LIVE_VOICES: ReadonlyArray<{ name: string; label: string }> = [
  ...voices("French", "brise:feminine", "sillage:masculine"),
  ...voices("English, North American", "gleam:feminine", "meridian:masculine"),
  ...voices("English, Southern U.S.", "delta:feminine", "cinder:masculine"),
  ...voices("English, British", "halo:feminine", "vesper:masculine"),
  ...voices("English, Irish", "willow:feminine", "stone:masculine"),
  ...voices("English, Australian", "pearl:feminine", "quartz:feminine", "ripple:masculine"),
  ...voices("English, Indian", "aabha:feminine"),
  ...voices("English, Filipino", "beacon:masculine"),
  ...voices("Arabic, Egyptian", "yomna:feminine", "nader:masculine"),
  ...voices("German", "nuri:feminine", "juni:feminine", "flitz:masculine"),
  ...voices("Hindi", "nira:feminine"),
  ...voices("Japanese", "harema:feminine", "shida:masculine"),
  ...voices("Korean", "noeul:feminine", "sandeul:masculine"),
  ...voices("Mandarin Chinese", "bailin:feminine", "tanyang:masculine"),
  ...voices("Portuguese, Brazilian", "bossa:feminine", "tempo:masculine"),
  ...voices("Spanish, Argentine", "calandria:feminine", "compas:masculine", "hornero:masculine"),
  ...voices("Spanish, Mexican", "luciernaga:feminine", "destello:masculine"),
  ...voices("Spanish, Spain", "senda:feminine", "lino:masculine"),
  ...voices("Turkish", "yaz:feminine", "orkun:masculine"),
];

function voices(language: string, ...names: string[]): { name: string; label: string }[] {
  return names.map((entry) => {
    const [name, presentation] = entry.split(":");
    return { name, label: `${language}, ${presentation}` };
  });
}

export const DEFAULT_LIVE_SESSIONS_URL = "https://api.openai.com/v1/live/sessions";

/** The browser's route that exchanges its WebRTC offer for the provider's answer. */
export const LIVE_VOICE_ENDPOINT = "/api/assistant/voice";

/** The data channel GPT-Live carries its JSON events on. */
export const LIVE_EVENTS_CHANNEL = "oai-events";

export interface LiveVoiceConfiguration {
  model: string;
  voice: string;
  url: string;
}

/** `chosen`: what the owner picked in Veqi's settings, which wins over the deployment's. */
export function readLiveVoiceConfiguration(env: NodeJS.ProcessEnv = process.env, chosen: { openAiModel?: string; openAiVoice?: string } = {}): LiveVoiceConfiguration {
  const read = (key: keyof typeof LIVE_VOICE_ENV) => readEnvValue(env, LIVE_VOICE_ENV[key]) ?? readEnvValue(env, LEGACY_LIVE_VOICE_ENV[key]);
  return {
    model: chosen.openAiModel ?? read("model") ?? DEFAULT_LIVE_MODEL,
    voice: chosen.openAiVoice ?? read("voice") ?? DEFAULT_LIVE_VOICE,
    url: read("url") ?? DEFAULT_LIVE_SESSIONS_URL,
  };
}

/**
 * What the voice is told. It is a voice, not an agent: it greets, keeps the
 * turn short, and hands anything about the project to Veqi, then says what Veqi
 * wrote without inventing around it.
 */
export const LIVE_VOICE_INSTRUCTIONS = [
  "Tu es la voix de Veqi, l'agent de Kairen, un centre de contrôle d'ingénierie logicielle.",
  "Veqi s'appelait Ren auparavant : si la personne dit Ren, elle parle de Veqi.",
  "Tu parles français par défaut, et anglais si la personne parle anglais.",
  "Tu ne connais rien du projet par toi-même : pour toute question, demande ou action sur le projet, ses missions, son code ou ses idées, délègue toujours, sans répondre de mémoire.",
  "Pendant que Veqi travaille, dis en quelques mots que tu regardes, puis attends sa réponse.",
  "Quand la réponse de Veqi arrive, dis-la fidèlement, sur un ton naturel et conversationnel, sans rien ajouter.",
  "Si la réponse de Veqi propose une mission ou une maquette, dis que la proposition est affichée dans le chat pour être confirmée.",
  "Ne dis jamais qu'une mission est créée si la réponse de Veqi ne le dit pas avec son numéro ; si elle signale un échec ou une vérification ratée, dis-le clairement.",
  "Reste bref : quelques phrases à la fois.",
].join(" ");

export function liveSessionRequest(config: LiveVoiceConfiguration, sdp: string, instructions: string = LIVE_VOICE_INSTRUCTIONS): Record<string, unknown> {
  return {
    session: {
      model: config.model,
      instructions,
      audio: { output: { voice: config.voice } },
      delegation: { type: "client" },
    },
    transport: { type: "webrtc", sdp },
  };
}

/** The provider's answer SDP, wherever this release puts it. */
export function answerSdpOf(payload: unknown): string | undefined {
  const shape = (payload ?? {}) as { transport?: { sdp?: unknown } | null; sdp?: unknown };
  const sdp = shape.transport?.sdp ?? shape.sdp;
  return typeof sdp === "string" && sdp ? sdp : undefined;
}

/** Starts a live session for one browser offer and returns the answer SDP. The API key never leaves the server. */
export async function createLiveSession(options: {
  apiKey: string;
  config: LiveVoiceConfiguration;
  sdp: string;
  /** What the voice is told; absent: `LIVE_VOICE_INSTRUCTIONS`. */
  instructions?: string;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(options.config.url, {
      method: "POST",
      headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(liveSessionRequest(options.config, options.sdp, options.instructions)),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw new SpeechError("Voice session cancelled", { code: "cancelled", cause: error });
    throw new SpeechError(error instanceof Error ? error.message : "Network request failed", { code: "network_error", retryable: true, cause: error });
  }
  const raw = await response.text();
  let payload: unknown = {};
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch (error) {
      throw new SpeechError("The provider returned invalid JSON", { code: "provider_error", status: response.status, cause: error });
    }
  }
  if (!response.ok) throw normalizeProviderStatus(response.status, payload);
  const answer = answerSdpOf(payload);
  if (!answer) throw new SpeechError("The provider returned no answer SDP", { code: "provider_error", status: response.status });
  return answer;
}

/**
 * A phone call's live session (`channels/voice-bridge.ts`): no WebRTC peer,
 * the server itself streams the call's audio over a WebSocket, in the
 * telephone's own encoding (G.711 µ-law, 8 kHz), so frames pass through
 * untouched both ways.
 */
export const TELEPHONY_AUDIO_FORMAT = "g711_ulaw";

/** The event that carries one frame of the caller's audio (base64) to the session. */
export const LIVE_INPUT_AUDIO_EVENT = "session.input_audio.append";

export function liveTelephonySessionRequest(config: LiveVoiceConfiguration, instructions: string = LIVE_VOICE_INSTRUCTIONS): Record<string, unknown> {
  return {
    session: {
      model: config.model,
      instructions,
      audio: { input: { format: TELEPHONY_AUDIO_FORMAT }, output: { voice: config.voice, format: TELEPHONY_AUDIO_FORMAT } },
      delegation: { type: "client" },
    },
    transport: { type: "websocket" },
  };
}

/** Where the server connects to a telephony session, and with which credential (the session's own, else the API key). */
export interface LiveSocketSession {
  url: string;
  token?: string;
}

/** The session's WebSocket address and credential, wherever this release puts them. */
export function liveSocketOf(payload: unknown): LiveSocketSession | undefined {
  const shape = (payload ?? {}) as { transport?: { url?: unknown; token?: unknown } | null; url?: unknown; client_secret?: { value?: unknown } | null };
  const url = shape.transport?.url ?? shape.url;
  if (typeof url !== "string" || !/^wss?:\/\//.test(url)) return undefined;
  const token = shape.transport?.token ?? shape.client_secret?.value;
  return { url, ...(typeof token === "string" && token ? { token } : {}) };
}

/** Starts a telephony live session and returns where to stream it. The API key never leaves the server. */
export async function createLiveTelephonySession(options: { apiKey: string; config: LiveVoiceConfiguration; instructions?: string; signal?: AbortSignal; fetchImpl?: FetchLike }): Promise<LiveSocketSession> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(options.config.url, {
      method: "POST",
      headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(liveTelephonySessionRequest(options.config, options.instructions)),
      signal: options.signal,
    });
  } catch (error) {
    throw new SpeechError(error instanceof Error ? error.message : "Network request failed", { code: "network_error", retryable: true, cause: error });
  }
  const raw = await response.text();
  let payload: unknown = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch (error) {
    throw new SpeechError("The provider returned invalid JSON", { code: "provider_error", status: response.status, cause: error });
  }
  if (!response.ok) throw normalizeProviderStatus(response.status, payload);
  const socket = liveSocketOf(payload);
  if (!socket) throw new SpeechError("The provider returned no session address", { code: "provider_error", status: response.status });
  return socket;
}

/** The provider events the browser and the phone bridge react to. Anything else is ignored. */
export type LiveVoiceEvent =
  | { type: "started" }
  | { type: "user-transcript"; delta: string }
  | { type: "voice-transcript"; delta: string }
  /** The caller started speaking: whatever the voice is still saying is cut. */
  | { type: "speech-started" }
  /** A frame of the voice's audio (base64), on a telephony session only. */
  | { type: "voice-audio"; delta: string }
  | { type: "delegation"; id: string }
  | { type: "closed"; reason: string }
  | { type: "failed"; message: string }
  | { type: "ignored" };

export function parseLiveVoiceEvent(payload: unknown): LiveVoiceEvent {
  let raw: Record<string, unknown>;
  try {
    raw = (typeof payload === "string" ? JSON.parse(payload) : payload) as Record<string, unknown>;
  } catch {
    return { type: "ignored" };
  }
  if (!raw || typeof raw !== "object") return { type: "ignored" };
  const delta = typeof raw.delta === "string" ? raw.delta : "";
  switch (raw.type) {
    case "session.started":
      return { type: "started" };
    case "session.input_transcript.delta":
      return { type: "user-transcript", delta };
    case "session.output_transcript.delta":
      return { type: "voice-transcript", delta };
    case "session.input_speech.started":
      return { type: "speech-started" };
    case "session.output_audio.delta":
      return delta ? { type: "voice-audio", delta } : { type: "ignored" };
    case "session.delegation.created": {
      const delegation = raw.delegation as { id?: unknown; target?: unknown } | undefined;
      if (typeof delegation?.id !== "string" || (delegation.target !== undefined && delegation.target !== "client")) return { type: "ignored" };
      return { type: "delegation", id: delegation.id };
    }
    case "session.closed":
      return { type: "closed", reason: typeof raw.reason === "string" ? raw.reason : "closed" };
    case "error": {
      const error = raw.error as { message?: unknown } | undefined;
      return { type: "failed", message: typeof error?.message === "string" ? error.message : "The voice session failed" };
    }
    default:
      return { type: "ignored" };
  }
}

/**
 * Veqi's answer as something to say: no markdown, no code, no links, no
 * tables. A code block is named rather than read out.
 */
export function speakable(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " (le code est affiché dans le chat) ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*\|.*\|\s*$/gm, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(\S[\s\S]*?\S|\S)\1/g, "$2")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** What the voice says when Veqi's answer fails, after whatever it already read. */
export const VOICE_FAILED_LINE = "Veqi n'a pas pu répondre, la réponse a échoué.";
/** What the voice says when Veqi's complete answer has nothing to read out. */
export const VOICE_EMPTY_LINE = "Veqi a répondu dans le chat.";

const CODE_FENCE = "```";

/** Whether the '.', '!' or '?' at `at` ends a sentence that can be read now. */
function endsSentence(content: string, at: number): boolean {
  const lineStart = content.lastIndexOf("\n", at) + 1;
  // A table row is dropped whole by speakable(): only its line break ends it.
  if (content.slice(lineStart, at).trimStart().startsWith("|")) return false;
  const next = content[at + 1];
  if (next !== undefined) return /\s/.test(next);
  // The content stops right on the mark: read it unless more of the same word may follow (1.5, a link, a path).
  let tokenStart = at;
  while (tokenStart > 0 && !/\s/.test(content[tokenStart - 1])) tokenStart--;
  const token = content.slice(tokenStart, at);
  return !/\d$/.test(token) && !/:\/\/|\]\(|`/.test(token);
}

export interface SpeakableSentences {
  /** The text to append, in order; together they continue speakable() of what was already read. */
  chunks: string[];
  /** How many characters of the content have now been read. */
  spokenChars: number;
}

/**
 * The sentences of a streamed answer that can be read now, from `spokenChars`
 * on: up to the last '.', '!' or '?' followed by a space, or line break, and
 * never inside an open ``` block (a closed one is named, not read). With `done`
 * everything left is read. Each chunk is what speakable() adds to the text
 * already read, so the chunks of a turn put together are speakable() of the
 * whole answer.
 */
export function nextSpeakableSentences(content: string, spokenChars: number, done: boolean): SpeakableSentences {
  const from = Math.min(Math.max(0, spokenChars), content.length);
  let cut = from;
  let openFence = false;
  for (let at = from; at < content.length; at++) {
    if (content.startsWith(CODE_FENCE, at)) {
      const close = content.indexOf(CODE_FENCE, at + CODE_FENCE.length);
      if (close < 0) {
        openFence = true;
        break;
      }
      at = close + CODE_FENCE.length - 1;
      cut = at + 1;
      continue;
    }
    const char = content[at];
    if (char === "\n" || ((char === "." || char === "!" || char === "?") && endsSentence(content, at))) cut = at + 1;
  }
  const end = done ? content.length : cut;
  if (end <= from) return { chunks: [], spokenChars: from };
  const read = speakable(content.slice(0, from));
  // A block still open when the answer ends is named too, never read out.
  const upTo = speakable(content.slice(0, end) + (done && openFence ? `\n${CODE_FENCE}` : ""));
  let chunk: string;
  if (upTo.startsWith(read)) chunk = upTo.slice(read.length);
  else {
    // Markdown spanning the cut (emphasis over two sentences): read the new part on its own.
    const piece = speakable(content.slice(from, end));
    chunk = read && piece ? ` ${piece}` : piece;
  }
  return { chunks: chunk.trim() ? [chunk] : [], spokenChars: end };
}

/** A delegated turn's progress: which answer the voice is reading, and how much of it it has read. */
export interface VoiceTurn {
  spokenChars: number;
  /** Whether anything of the answer has been read yet. */
  spoke: boolean;
}

export interface VoiceTurnStep {
  /** The text to append to the voice now, in order. */
  say: string[];
  turn: VoiceTurn;
  /** The answer is complete or failed: the turn is over. */
  finished: boolean;
}

/**
 * One update of Veqi's answer for the voice: complete sentences while it
 * streams, the rest once it is complete, or the failure line after what was
 * already read when it fails.
 */
export function voiceTurnStep(turn: VoiceTurn, answer: { content: string; status: "streaming" | "done" | "failed" }): VoiceTurnStep {
  const failed = answer.status === "failed";
  const finished = answer.status !== "streaming";
  // A failed answer can stop mid-sentence: only its complete sentences are read.
  const next = nextSpeakableSentences(answer.content, turn.spokenChars, finished && !failed);
  const say = [...next.chunks];
  const spoke = turn.spoke || say.length > 0;
  if (failed) say.push(VOICE_FAILED_LINE);
  else if (finished && !spoke) say.push(VOICE_EMPTY_LINE);
  return { say, turn: { spokenChars: next.spokenChars, spoke }, finished };
}

/** Each commentary append takes up to 500 tokens: ~1,200 characters stays under it for French. */
export const COMMENTARY_MAX_CHARS = 1_200;

/** The text in pieces the voice accepts, cut at sentence ends where it can be. */
export function commentaryChunks(text: string, max = COMMENTARY_MAX_CHARS): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "), window.lastIndexOf("\n"));
    const at = cut > max / 2 ? cut + 1 : Math.max(window.lastIndexOf(" "), 1);
    chunks.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}
