import { deploymentEnvironment } from "@/lib/accounts";
import { after } from "next/server";
import { ChannelConversationService } from "@/lib/control-plane/channels/conversation-service";
import { twilioConfig, TwilioWhatsAppProvider } from "@/lib/control-plane/channels/twilio";
import { handleChannelWebhook } from "@/lib/control-plane/channels/webhook";
import { aiEnvironment, getControlPlane } from "@/lib/control-plane/runtime";
import { veqiMultiChannelEnabled } from "@/lib/feature-flags";
import { transcriptionServiceFromEnv } from "@/lib/speech/transcription";
import { recordServiceCall } from "@/lib/control-plane/service-calls";
import { kairenChat } from "@/veqi/kairen/runtime";

/**
 * Twilio's WhatsApp webhook (lib/control-plane/channels/webhook.ts), behind
 * the `ren-multi-channel` flag. Not behind the sign-in: Twilio signs the call
 * with TWILIO_AUTH_TOKEN, and only numbers verified as an owner's are read.
 * Veqi answers after Twilio is acknowledged, so the route takes the platform's
 * whole ceiling.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
  if (!veqiMultiChannelEnabled()) return Response.json({ error: "Not found" }, { status: 404 });
  const config = twilioConfig(deploymentEnvironment());
  const { service, store, logger } = getControlPlane();
  return handleChannelWebhook(request, {
    enabled: true,
    provider: config ? new TwilioWhatsAppProvider(config) : undefined,
    store,
    conversations: () => new ChannelConversationService({ service, chat: kairenChat() }),
    defer: (task) => after(task),
    transcriber: transcriptionServiceFromEnv(await aiEnvironment(undefined), undefined, recordServiceCall),
    logger,
  });
}
