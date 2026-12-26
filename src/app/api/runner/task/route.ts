import { after } from "next/server";
import { readRunnerBody, RUNNER_STATUS, runnerFailure, runnerToken } from "@/lib/control-plane/runner-api";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * The missions' model calls on the owner's Claude plan, for Kairen's runner
 * (.github/workflows/kairen-answer.yml, scripts/runner/answer.sh): the call it answers next (GET;
 * 204 while there is none yet, `leaving` when the run is about to end) and its answer, or why there
 * is none (POST). Not behind the sign-in: the runner proves the dispatch with the token Kairen made
 * for it, in the Authorization header (plan-tasks.ts).
 */

const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** The step runs again after the answer, as in the scheduled advance. */
export const maxDuration = 300;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const control = getControlPlane();
  try {
    await control.connections.refresh();
    const next = await control.plan.next(runnerToken(request), searchParams.get("task") ?? "", searchParams.get("leaving") === "1");
    if (next.outcome === "ok") return Response.json({ key: next.key, request: next.request }, { headers: { "Cache-Control": "no-store" } });
    if (next.outcome === "wait") return new Response(null, { status: 204 });
    return Response.json({ outcome: next.outcome }, { status: RUNNER_STATUS[next.outcome] });
  } catch (error) {
    return runnerFailure("runner.plan_call", error, "Could not read the call");
  }
}

export async function POST(request: Request) {
  const { body, refusal } = await readRunnerBody(request, MAX_BODY_BYTES);
  if (refusal) return refusal;
  const control = getControlPlane();
  try {
    await control.connections.refresh();
    const { outcome, resume } = await control.plan.answer(runnerToken(request), body);
    // The step runs again once the runner has its reply.
    if (resume) after(resume);
    return Response.json({ outcome }, { status: RUNNER_STATUS[outcome] });
  } catch (error) {
    return runnerFailure("runner.plan_answer", error, "Could not record the answer");
  }
}
