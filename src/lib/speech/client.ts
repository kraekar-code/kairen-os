import { audioFilename } from "./audio";
import { AUDIO_FIELD, LANGUAGE_FIELD, TRANSCRIPTION_ENDPOINT, type TranscriptionResponse } from "./contract";
import { isSpeechErrorCode, SpeechError, type SpeechErrorCode } from "./errors";

/**
 * Browser-side client of the dictation API. It only ever posts bytes to our
 * own route: the provider and its credentials live on the server, and nothing
 * in this module knows either exists.
 */

interface ErrorBody {
  error?: { code?: string; message?: string };
}

/**
 * The failure the UI should show for an unsuccessful response. The server
 * speaks the shared vocabulary back in `error.code`; anything unrecognised
 * (a proxy's HTML error page, a future code) degrades to a generic failure
 * rather than surfacing a raw string.
 */
export function speechCodeFromResponse(status: number, body: unknown): SpeechErrorCode {
  const raw = (body as ErrorBody | undefined)?.error?.code;
  const code = typeof raw === "string" ? raw.toLowerCase() : "";
  if (code === "authentication_required") return "authentication";
  if (isSpeechErrorCode(code)) return code;
  if (status === 401 || status === 403) return "authentication";
  if (status === 429) return "rate_limited";
  if (status === 413) return "audio_too_large";
  if (status === 415) return "unsupported_audio";
  if (status === 503) return "not_configured";
  if (status === 504) return "timeout";
  return "provider_error";
}

export async function requestTranscription(
  audio: Blob,
  options: { language?: string; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<TranscriptionResponse> {
  const body = new FormData();
  body.set(AUDIO_FIELD, audio, audioFilename(audio.type));
  if (options.language) body.set(LANGUAGE_FIELD, options.language);

  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(TRANSCRIPTION_ENDPOINT, {
      method: "POST",
      body,
      cache: "no-store",
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw new SpeechError("Dictation cancelled", { code: "cancelled", cause: error });
    throw new SpeechError(error instanceof Error ? error.message : "Network request failed", {
      code: "network_error",
      retryable: true,
      cause: error,
    });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }

  if (!response.ok) {
    const code = speechCodeFromResponse(response.status, payload);
    throw new SpeechError(`Transcription request failed with HTTP ${response.status}`, { code, status: response.status });
  }

  const text = (payload as TranscriptionResponse | undefined)?.text;
  if (typeof text !== "string" || !text.trim()) {
    throw new SpeechError("The transcript was empty", { code: "empty_audio", status: response.status });
  }
  return { text, language: (payload as TranscriptionResponse).language };
}
