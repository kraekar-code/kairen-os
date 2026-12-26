import { focusListResponse } from "@/lib/control-plane/veqi-focus-api";
import { kairenFocus } from "@/veqi/kairen/runtime";
import { focusIdentity } from "../_auth";

/** Veqi Focus's conversations (veqi-focus-api.ts). */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await focusIdentity();
  if (user instanceof Response) return user;
  return focusListResponse({ focus: kairenFocus(user) });
}
