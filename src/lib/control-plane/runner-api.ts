import { errorMessage } from "@/lib/error-message";
import { getControlPlane } from "./runtime";

/**
 * What the routes Kairen's runner calls (`src/app/api/runner/`) share: they are not behind the
 * sign-in, so each run proves its dispatch with the token Kairen made for it.
 */

/** The HTTP status of each outcome a runner's call can have. */
export const RUNNER_STATUS = { accepted: 202, invalid: 400, unauthorized: 401, gone: 410 } as const;

/** The dispatch's token, from the Authorization header. */
export function runnerToken(request: Request): string | undefined {
  return /^Bearer ([A-Za-z0-9_-]{16,200})$/.exec(request.headers.get("authorization") ?? "")?.[1];
}

/** The JSON a runner posted, or the refusal of a body too large or unreadable. */
export async function readRunnerBody(request: Request, maxChars: number): Promise<{ body?: unknown; refusal?: Response }> {
  const text = await request.text();
  if (text.length > maxChars) return { refusal: Response.json({ error: "Too large" }, { status: 413 }) };
  try {
    return { body: JSON.parse(text) };
  } catch {
    return { refusal: Response.json({ error: "Expected JSON" }, { status: 400 }) };
  }
}

/** Logs a call that failed on Kairen's side and answers it. */
export function runnerFailure(event: string, error: unknown, answer: string): Response {
  getControlPlane().logger.log("error", event, { message: errorMessage(error) });
  return Response.json({ error: answer }, { status: 500 });
}
