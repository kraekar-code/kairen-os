import { aiEnvironment } from "@/lib/control-plane/runtime";
import { recordServiceCall } from "@/lib/control-plane/service-calls";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { veqiVoiceInstructions } from "@/lib/control-plane/agents/veqi-personality";
import { readSpeechConfiguration } from "@/lib/speech/config";
import { readElevenLabsConfiguration } from "@/lib/speech/elevenlabs";
import { SpeechError } from "@/lib/speech/errors";
import { toSpeechHttpError } from "@/lib/speech/http";
import { createLiveSession, LIVE_VOICE_INSTRUCTIONS, readLiveVoiceConfiguration } from "@/lib/speech/live-voice";
import { veqiProfile } from "./_profile";
import { errorMessage } from "@/lib/error-message";

/**
 * Talking with Veqi: the signed-in browser posts its WebRTC offer, this route
 * starts a GPT-Live session with the deployment's own key and returns the
 * provider's answer. Audio then flows browser ↔ provider directly; nothing of
 * it passes through here, and the key never goes back.
 */

export const maxDuration = 20;

/** An SDP offer is a few kilobytes; anything far larger is not one. */
const MAX_SDP_CHARS = 64_000;

/** Which voice speaks for Veqi, from Veqi's settings, and whether its key is there: the browser reads it before starting a conversation. */
export async function GET() {
  try {
    const identity = await requireAuthenticatedIdentity();
    const voice = (await veqiProfile(identity).catch(() => undefined))?.voice;
    const provider = voice?.provider === "elevenlabs" ? "elevenlabs" : "openai";
    const env = await aiEnvironment(identity.id);
    const ready = Boolean((provider === "elevenlabs" ? readElevenLabsConfiguration(env) : readSpeechConfiguration(env)).apiKey);
    return Response.json({ provider, ready }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const { status, body } = toSpeechHttpError(error);
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
  }
}

export async function POST(request: Request) {
  try {
    const identity = await requireAuthenticatedIdentity();
    const env = await aiEnvironment(identity.id);
    const { apiKey } = readSpeechConfiguration(env);
    if (!apiKey) throw new SpeechError("No voice provider is configured", { code: "not_configured" });

    let sdp: unknown;
    try {
      sdp = ((await request.json()) as { sdp?: unknown } | null)?.sdp;
    } catch (error) {
      throw new SpeechError("Expected a JSON body", { code: "invalid_request", cause: error });
    }
    if (typeof sdp !== "string" || !sdp.trim() || sdp.length > MAX_SDP_CHARS) {
      throw new SpeechError("Expected an SDP offer", { code: "invalid_request" });
    }

    // Veqi's personality, model and voice apply from this session on. An unreadable profile never blocks the voice: it speaks with the defaults.
    const profile = await veqiProfile(identity).catch(() => undefined);
    const instructions = veqiVoiceInstructions(LIVE_VOICE_INSTRUCTIONS, profile?.personality);
    const config = readLiveVoiceConfiguration(env, profile?.voice);
    const startedAt = Date.now();
    const answer = await createLiveSession({ apiKey, config, sdp, instructions, signal: request.signal });
    // The session's audio is billed by OpenAI as it runs in the browser: the journal counts the sessions opened (the Spend page has the invoice).
    await recordServiceCall({ provider: "openai", model: config.model, purpose: "live_voice_session", agent: "veqi", ownerId: identity.id, outcome: "succeeded", latencyMs: Date.now() - startedAt, units: { kind: "sessions", count: 1 } });
    return Response.json({ sdp: answer }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const { status, body } = toSpeechHttpError(error);
    // A refused session (an unknown voice or model) is a deployment mistake, not the owner's.
    if (status !== 401) {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: "error",
          component: "speech",
          event: "voice_session_failed",
          code: body.error.code,
          message: errorMessage(error),
        }),
      );
    }
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
  }
}
