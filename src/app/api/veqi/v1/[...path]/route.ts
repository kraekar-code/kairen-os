import { getAuthenticatedIdentity } from "@/lib/auth/server";
import { handleVeqiRequest, type VeqiHttpDeps } from "@/veqi/core/api";
import { kairenIdentity } from "@/veqi/kairen/connector";
import { getVeqi } from "@/veqi/kairen/runtime";

/**
 * Veqi's API (src/veqi/core/api.ts), hosted by Kairen. A chat turn can run
 * long, so the route takes the platform's whole ceiling.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Context = { params: Promise<{ path: string[] }> };

async function handle(request: Request, { params }: Context): Promise<Response> {
  const deps: VeqiHttpDeps = {
    veqi: getVeqi(),
    session: async () => {
      const user = await getAuthenticatedIdentity();
      return user ? kairenIdentity(user) : null;
    },
  };
  return handleVeqiRequest(deps, request, (await params).path);
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
