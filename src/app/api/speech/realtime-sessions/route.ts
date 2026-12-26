import { aiEnvironment } from "@/lib/control-plane/runtime";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { readSpeechConfiguration } from "@/lib/speech/config";
import { SpeechError } from "@/lib/speech/errors";
import { toSpeechHttpError } from "@/lib/speech/http";
import { createRealtimeSessionService } from "@/lib/speech/realtime-session";
import { errorMessage } from "@/lib/error-message";

/**
 * Live dictation's one server call (#109): mint a credential good for a single
 * transcription session and hand it to the signed-in browser, which then
 * streams its own audio to the provider and watches the words arrive.
 *
 * No audio passes through here, so nothing is buffered, stored or logged — the
 * privacy posture of #106 holds by construction rather than by discipline. What
 * this route protects is the deployment's own API key: it is read in this
 * process, used to ask the provider for a short-lived session credential, and
 * never included in what goes back.
 *
 * A deployment with no key, or with `KAIREN_SPEECH_LIVE` turned off, answers
 * `503 NOT_CONFIGURED`, which the browser reads as "record and transcribe on
 * stop instead". The microphone keeps working either way.
 */

/** Only a credential handshake; the long-lived socket is the browser's. */
export const maxDuration = 20;

export async function POST(request: Request) {
  try {
    const identity = await requireAuthenticatedIdentity();
    const config = readSpeechConfiguration(await aiEnvironment(identity.id));
    const service = createRealtimeSessionService(config);
    if (!service) {
      throw new SpeechError("Live transcription is not configured", { code: "not_configured" });
    }

    const session = await service.create({ signal: request.signal });
    // A single-session credential must never be reused by a second browser, a
    // shared cache or a back button.
    return Response.json(session, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const { status, body } = toSpeechHttpError(error);
    if (status >= 500) {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: "error",
          component: "speech",
          event: "realtime_session_failed",
          code: body.error.code,
          message: errorMessage(error),
        }),
      );
    }
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
  }
}
