import { deploymentEnvironment } from "@/lib/accounts";
import { telegramBots } from "@/lib/control-plane/channels/telegram";
import { handleTelegramMe } from "@/lib/control-plane/channels/telegram-webhook";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * The Kairen owner a Telegram Mini App's user is linked to, proven by its
 * signed init data (`Authorization: tma <initData>`); 401 otherwise. Not
 * behind a feature flag.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { store } = getControlPlane();
  return handleTelegramMe(request, { bots: telegramBots(deploymentEnvironment()), store });
}
