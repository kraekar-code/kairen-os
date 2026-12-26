import { NextResponse, type NextRequest } from "next/server";
import { updateFor, type MacAppUpdate } from "@/lib/desktop/mac-app";
import { macAppReleasesFromEnv } from "@/lib/desktop/mac-app-runtime";

export const dynamic = "force-dynamic";

/**
 * What the installed Mac app asks (`desktop/src-tauri/src/updates.rs`):
 * `?target=darwin&arch=…&current_version=x.y.z`. 204 when it is up to date,
 * else Tauri's dynamic update answer: the newest build, its download through
 * Kairen and the package's signature, which the app checks against the
 * updater key compiled into it. No session needed: it only ever tells about
 * the newest build of the app itself; the download it points to is behind the
 * sign-in, and the updater sends the web view's session cookie to get it.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const current = params.get("current_version") ?? "";
  if (params.get("target") !== "darwin") return new NextResponse(null, { status: 204 });
  const releases = macAppReleasesFromEnv();
  if (!releases) return new NextResponse(null, { status: 204 });
  try {
    const build = updateFor(await releases.status(), current);
    if (!build) return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    const update: MacAppUpdate = {
      version: build.version,
      notes: `Kairen for macOS ${build.version}`,
      pub_date: new Date(build.publishedAt).toISOString(),
      url: new URL(`/api/desktop/update/download?version=${build.version}`, request.nextUrl.origin).toString(),
      signature: await releases.signature(build),
    };
    return NextResponse.json(update, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("desktop.update_check", error);
    return new NextResponse("GitHub did not answer; the app will ask again later.", { status: 502 });
  }
}
