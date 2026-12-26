import { readRunnerBody, RUNNER_STATUS, runnerFailure, runnerToken } from "@/lib/control-plane/runner-api";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * Claude Code's progress, posted by Kairen's runner while it works
 * (scripts/runner/run-claude.sh). Not behind the sign-in: the runner proves
 * the hand-over with the token Kairen made for it, in the Authorization header.
 */

/** A batch is a few hundred small events: anything larger is not the runner's. */
const MAX_BODY_BYTES = 512 * 1024;

export async function POST(request: Request) {
  const token = runnerToken(request);
  const { body, refusal } = await readRunnerBody(request, MAX_BODY_BYTES);
  if (refusal) return refusal;
  const { service } = getControlPlane();
  try {
    const outcome = await service.recordRunnerProgress(token, body);
    return Response.json({ outcome }, { status: RUNNER_STATUS[outcome] });
  } catch (error) {
    return runnerFailure("runner.progress", error, "Could not record the progress");
  }
}
