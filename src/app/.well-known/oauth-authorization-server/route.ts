import type { NextRequest } from "next/server";
import { authorizationServerMetadata } from "@/lib/connector/oauth";

export const dynamic = "force-dynamic";

/** How an app signs a person in to their Kairen account (RFC 8414). */
export async function GET(request: NextRequest) {
  return Response.json(authorizationServerMetadata(request.nextUrl.origin));
}
