import { after } from "next/server";
import { focusChatResponse } from "@/lib/control-plane/veqi-focus-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { kairenFocus } from "@/veqi/kairen/runtime";
import { focusIdentity } from "../_auth";

/**
 * A Veqi Focus turn (veqi-focus-api.ts). A Complex answer can investigate
 * for minutes, and it goes on after the owner leaves (`after`), so the route
 * takes the platform's whole ceiling.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
  const user = await focusIdentity();
  if (user instanceof Response) return user;
  const { service, logger } = getControlPlane();
  return focusChatResponse({ focus: kairenFocus(user), service, logger, schedule: (task) => after(() => task) }, user.id, request);
}
