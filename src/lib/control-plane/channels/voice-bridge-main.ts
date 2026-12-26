import { deploymentEnvironment } from "@/lib/accounts";
import type { Server } from "node:http";
import { veqiMultiChannelEnabled } from "@/lib/feature-flags";
import { providerKey } from "@/lib/ai-providers";
import { LIVE_VOICE_INSTRUCTIONS, readLiveVoiceConfiguration } from "@/lib/speech/live-voice";
import { getVeqi, kairenChat } from "@/veqi/kairen/runtime";
import { KAIREN_IDENTITY_PROVIDER } from "@/veqi/kairen/connector";
import { veqiVoiceInstructions } from "../agents/veqi-personality";
import { aiEnvironment, getControlPlane } from "../runtime";
import { ChannelConversationService } from "./conversation-service";
import { VoiceCallBridge } from "./voice-bridge";
import { connectLiveSocket, createVoiceBridgeServer } from "./voice-bridge-server";
import { twilioVoiceConfig } from "./voice";
import { errorMessage } from "@/lib/error-message";

/** The path Twilio's Media Streams connect to: TWILIO_VOICE_STREAM_URL ends with it. */
export const VOICE_STREAM_PATH = "/twilio/stream";

/**
 * Starts the voice bridge on KAIREN_VOICE_BRIDGE_PORT (else PORT, else
 * 8787), wired to the same control plane and Veqi as the app: Veqi answers
 * on the project's thread, with its own personality. Undefined, and nothing listens, while the
 * `ren-multi-channel` flag is off or calls are not configured.
 */
export async function startVoiceBridge(env: NodeJS.ProcessEnv = deploymentEnvironment()): Promise<Server | undefined> {
  const config = twilioVoiceConfig(env);
  if (!veqiMultiChannelEnabled(env) || !config) return undefined;
  // This process's own key, else the one entered in Settings, read for each call: a key changed there needs no restart.
  const openaiKey = async () => providerKey(env, "openai") ?? providerKey(await aiEnvironment(undefined), "openai");
  if (!(await openaiKey())) return undefined;
  const { service, store, logger } = getControlPlane();
  const live = readLiveVoiceConfiguration(env);
  const conversations = () => new ChannelConversationService({ service, chat: kairenChat() });
  // Veqi's personality shapes how the call sounds; an owner Veqi does not know yet, or an unreadable profile, speaks as before.
  const instructions = async (ownerId: string) => {
    const { accounts } = getVeqi();
    const personality = await accounts
      .find(KAIREN_IDENTITY_PROVIDER, ownerId)
      .then(async (account) => (account ? (await accounts.profile(account.id)).personality : undefined))
      .catch(() => undefined);
    return veqiVoiceInstructions(LIVE_VOICE_INSTRUCTIONS, personality);
  };
  const server = createVoiceBridgeServer({
    path: VOICE_STREAM_PATH,
    logger,
    onStream: (telephony) => {
      const bridge: VoiceCallBridge = new VoiceCallBridge({
        telephony,
        secret: config.authToken,
        store,
        conversations,
        instructions,
        logger,
        connectLive: async (text) => {
          const apiKey = await openaiKey();
          if (!apiKey) throw new Error("No OpenAI key: set OPENAI_API_KEY, or add the key in Settings, AI connection");
          return connectLiveSocket({ apiKey, config: live, instructions: text, onEvent: (payload) => bridge.handleLive(payload), onClose: () => bridge.end() });
        },
      });
      return {
        onMessage: (text) => {
          bridge.handleTelephony(text).catch((error: unknown) => logger.log("error", "channels.voice_bridge_failed", { message: errorMessage(error) }));
        },
        onClose: () => bridge.end(),
      };
    },
  });
  const port = Number.parseInt(env.KAIREN_VOICE_BRIDGE_PORT ?? env.PORT ?? "", 10) || 8787;
  server.listen(port, () => logger.log("info", "channels.voice_bridge_listening", { port }));
  return server;
}
