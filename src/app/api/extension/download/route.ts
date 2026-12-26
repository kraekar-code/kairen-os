import { NextResponse } from "next/server";
import { getAuthenticatedIdentity } from "@/lib/auth/server";
import { extensionDownloadResponse } from "@/lib/extension/package";

export const dynamic = "force-dynamic";

/** The Kairen browser extension for Chrome and Edge, zipped from this deploy's build (the /extension page's button). */
export async function GET() {
  if (!(await getAuthenticatedIdentity())) return new NextResponse("Sign in to Kairen first.", { status: 401 });
  return extensionDownloadResponse();
}
