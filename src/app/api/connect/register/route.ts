import { registerResponse } from "@/lib/connector/http";

export const dynamic = "force-dynamic";

/** An app introduces itself before its first sign-in (RFC 7591). Open to anyone, and nothing is stored. */
export async function POST(request: Request) {
  return registerResponse(request, process.env.AUTH_SECRET);
}
