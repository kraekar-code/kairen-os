import { aiEnvironment } from "@/lib/control-plane/runtime";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { audioFilename } from "@/lib/speech/audio";
import { readSpeechConfiguration } from "@/lib/speech/config";
import type { TranscriptionResponse } from "@/lib/speech/contract";
import { SpeechError } from "@/lib/speech/errors";
import { parseTranscriptionForm, toSpeechHttpError } from "@/lib/speech/http";
import { createTranscriptionService } from "@/lib/speech/transcription";
import { recordServiceCall } from "@/lib/control-plane/service-calls";
import { errorMessage } from "@/lib/error-message";

/**
 * Dictation endpoint (#106): the browser posts the recording it just made,
 * the server transcribes it with the configured provider and returns editable
 * text. The provider credential never leaves this process, and the audio is
 * only ever held in memory for the duration of the call — nothing is written
 * to a store, a log or a session.
 */

/** A long dictation plus provider latency. */
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const identity = await requireAuthenticatedIdentity();
    const config = readSpeechConfiguration(await aiEnvironment(identity.id));
    const service = createTranscriptionService(config, undefined, recordServiceCall);
    if (!service) {
      throw new SpeechError("No transcription provider is configured", { code: "not_configured" });
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch (error) {
      throw new SpeechError("Expected a multipart form body", { code: "invalid_request", cause: error });
    }

    const { audio, language } = parseTranscriptionForm(form, { maxAudioBytes: config.maxAudioBytes });
    const result = await service.transcribe({
      audio,
      filename: audioFilename(audio.type),
      language,
      signal: request.signal,
      trace: { ownerId: identity.id, purpose: "dictation" },
    });

    const body: TranscriptionResponse = { text: result.text, language: result.language };
    return Response.json(body);
  } catch (error) {
    const { status, body } = toSpeechHttpError(error);
    if (status >= 500) {
      // The provider's own message can name a model or an organisation, so it
      // stays here and never reaches the browser.
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: "error",
          component: "speech",
          event: "transcription_failed",
          code: body.error.code,
          message: errorMessage(error),
        }),
      );
    }
    return Response.json(body, { status });
  }
}
