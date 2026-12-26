import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedIdentity } from "@/lib/auth/server";
import { macAppBuildPlan } from "@/lib/desktop/mac-app";
import { macAppReleasesFromEnv } from "@/lib/desktop/mac-app-runtime";

export const dynamic = "force-dynamic";

function back(request: NextRequest, build: string): NextResponse {
  return new NextResponse(null, { status: 303, headers: { Location: new URL(`/mac-app?build=${build}`, request.nextUrl.origin).toString(), "Cache-Control": "no-store" } });
}

/** The newest .dmg: a redirect to the short-lived URL GitHub serves it from (the repository is private). */
export async function GET() {
  if (!(await getAuthenticatedIdentity())) return new NextResponse("Sign in to Kairen first.", { status: 401 });
  const releases = macAppReleasesFromEnv();
  if (!releases) return new NextResponse("Kairen is not connected to the repository that builds the Mac app.", { status: 503 });
  try {
    const { latest } = await releases.status();
    if (!latest) return new NextResponse("No build of the Mac app yet: start one from the Mac app page.", { status: 404 });
    return new NextResponse(null, { status: 302, headers: { Location: await releases.downloadUrl(latest), "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("desktop.mac_app_download", error);
    return new NextResponse("GitHub did not hand over the Mac app. Try again in a minute.", { status: 502 });
  }
}

/**
 * The Mac app page's "Build" button: starts the Desktop workflow for the
 * current Kairen release, unless a build runs or that version exists. Only a
 * same-origin form post of a signed-in owner starts one (the session cookie
 * is SameSite=Lax and the Origin header is checked).
 */
export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin) return new NextResponse("Forbidden", { status: 403 });
  if (!(await getAuthenticatedIdentity())) return new NextResponse("Sign in to Kairen first.", { status: 401 });
  const releases = macAppReleasesFromEnv();
  if (!releases) return back(request, "unavailable");
  try {
    const plan = macAppBuildPlan(await releases.status());
    if (plan.kind !== "build") return back(request, plan.kind);
    await releases.startBuild(plan.version);
    return back(request, "started");
  } catch (error) {
    console.error("desktop.mac_app_build", error);
    return back(request, "failed");
  }
}
