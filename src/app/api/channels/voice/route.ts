import { deploymentEnvironment } from "@/lib/accounts";
import { twilioVoiceConfig, handleVoiceWebhook } from "@/lib/control-plane/channels/voice";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { veqiMultiChannelEnabled } from "@/lib/feature-flags";

/**
 * Twilio's voice webhook (lib/control-plane/channels/voice.ts), behind the
 * `ren-multi-channel` flag: a call from the owner's verified number is
 * answered with TwiML that connects it to the voice bridge's Media Stream,
 * where Veqi talks through GPT-Live. Not behind the sign-in: Twilio signs the
 * call with TWILIO_AUTH_TOKEN.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!veqiMultiChannelEnabled()) return Response.json({ error: "Not found" }, { status: 404 });
  const { service, store, logger } = getControlPlane();
  return handleVoiceWebhook(request, {
    enabled: true,
    config: twilioVoiceConfig(deploymentEnvironment()),
    store,
    communication: async (ownerId) => (await service.communicationSettings(ownerId)).preferences,
    logger,
  });
}
