import { NextResponse } from "next/server";
import { getAuthenticatedIdentity } from "@/lib/auth/server";
import { macAppReleasesFromEnv } from "@/lib/desktop/mac-app-runtime";

export const dynamic = "force-dynamic";

/**
 * The update package of the newest build, for the app's updater: a redirect
 * to the short-lived URL GitHub serves it from (the repository is private).
 * The app verifies the package's signature before installing it. Behind the
 * sign-in like the .dmg: the updater sends the session cookie of the app's
 * web view (`desktop/src-tauri/src/updates.rs`).
 */
export async function GET() {
  if (!(await getAuthenticatedIdentity())) return new NextResponse("Sign in to Kairen first.", { status: 401 });
  const releases = macAppReleasesFromEnv();
  if (!releases) return new NextResponse("Kairen is not connected to the repository that builds the Mac app.", { status: 503 });
  try {
    const update = (await releases.status()).latest?.update;
    if (!update) return new NextResponse("No update package yet.", { status: 404 });
    return new NextResponse(null, { status: 302, headers: { Location: await releases.downloadUrl(update), "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("desktop.update_download", error);
    return new NextResponse("GitHub did not hand over the update. Try again in a minute.", { status: 502 });
  }
}
