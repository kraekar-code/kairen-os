import { aiEnvironment } from "@/lib/control-plane/runtime";
import { readElevenLabsConfiguration } from "@/lib/speech/elevenlabs";
import { recordServiceCall } from "@/lib/control-plane/service-calls";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { veqiVoiceInstructions } from "@/lib/control-plane/agents/veqi-personality";
import { createElevenLabsAgent, ELEVENLABS_AGENT_INSTRUCTIONS, elevenLabsConversationToken, readElevenLabsAgentId } from "@/lib/speech/elevenlabs-agent";
import { toSpeechHttpError } from "@/lib/speech/http";
import { DEFAULT_ELEVENLABS_VOICE_ID } from "@/veqi/core/types";
import { veqiAccountProfile } from "../_profile";
import { errorMessage } from "@/lib/error-message";

/**
 * Opens one conversation with Veqi's ElevenLabs agent: a WebRTC token, and
 * the overrides that give it the owner's voice and Veqi's personality. The
 * agent is created on the ElevenLabs account the first time (unless
 * `ELEVENLABS_AGENT_ID` names one) and its ID is kept on Veqi's profile; one
 * that no longer exists there is created again.
 */

export const maxDuration = 30;

export async function POST(request: Request) {
  try {
    const identity = await requireAuthenticatedIdentity();
    const { accounts, accountId, profile } = await veqiAccountProfile(identity);
    const config = readElevenLabsConfiguration(await aiEnvironment(identity.id));
    const voiceId = profile.voice?.elevenLabsVoiceId ?? DEFAULT_ELEVENLABS_VOICE_ID;
    const pinned = readElevenLabsAgentId();
    const create = async () => {
      const created = await createElevenLabsAgent({ config, voiceId, signal: request.signal });
      await accounts.updateProfile(accountId, { voice: { ...profile.voice, provider: profile.voice?.provider ?? "elevenlabs", elevenLabsVoiceId: voiceId, elevenLabsAgentId: created } });
      return created;
    };

    let agentId = pinned ?? profile.voice?.elevenLabsAgentId ?? (await create());
    let token: string;
    try {
      token = await elevenLabsConversationToken({ config, agentId, signal: request.signal });
    } catch (error) {
      // A stored agent deleted on ElevenLabs: make a new one. A pinned agent is the deployment's to fix.
      if (pinned || request.signal.aborted) throw error;
      agentId = await create();
      token = await elevenLabsConversationToken({ config, agentId, signal: request.signal });
    }

    // The conversation is billed by ElevenLabs per minute as it runs: the journal counts the sessions opened.
    await recordServiceCall({ provider: "elevenlabs", model: "conversational_ai", purpose: "elevenlabs_voice_session", agent: "veqi", ownerId: identity.id, outcome: "succeeded", latencyMs: 0, units: { kind: "sessions", count: 1 } });
    const prompt = veqiVoiceInstructions(ELEVENLABS_AGENT_INSTRUCTIONS, profile.personality);
    return Response.json({ conversationToken: token, overrides: { agent: { prompt: { prompt } }, tts: { voiceId } } }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const { status, body } = toSpeechHttpError(error);
    if (status !== 401) {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: "error",
          component: "speech",
          event: "elevenlabs_session_failed",
          code: body.error.code,
          message: errorMessage(error),
        }),
      );
    }
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
  }
}
