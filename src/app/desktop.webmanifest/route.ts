import { desktopManifest } from "@/lib/desktop/manifest";

/** Serves the desktop web app manifest; the authenticated shell links it. */
export const dynamic = "force-static";

export function GET() {
  return Response.json(desktopManifest(), { headers: { "Content-Type": "application/manifest+json" } });
}
