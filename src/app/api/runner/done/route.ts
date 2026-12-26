import { after } from "next/server";
import { readRunnerBody, RUNNER_STATUS, runnerFailure, runnerToken } from "@/lib/control-plane/runner-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { errorMessage } from "@/lib/error-message";

/**
 * Kairen's runner says a hand-over's run is over (scripts/runner/notify.sh):
 * the mission's project is synced and advanced right after the answer, so a
 * delivered pull request goes to validation, and a failure is seen, without
 * anyone opening the project. Not behind the sign-in: the runner proves the
 * hand-over with the token Kairen made for it, as for its progress reports.
 */

export const maxDuration = 300;

export async function POST(request: Request) {
  const token = runnerToken(request);
  const { body, refusal } = await readRunnerBody(request, 4096);
  if (refusal) return refusal;
  const { service, logger } = getControlPlane();
  try {
    const { outcome, projectId } = await service.recordRunnerDone(token, body);
    if (projectId) {
      after(async () => {
        try {
          await service.advance(projectId, { forceSync: true });
        } catch (error) {
          logger.log("error", "control.advance_failed", { projectId, message: errorMessage(error) });
        }
      });
    }
    return Response.json({ outcome }, { status: RUNNER_STATUS[outcome] });
  } catch (error) {
    return runnerFailure("runner.done", error, "Could not record the end of the run");
  }
}
