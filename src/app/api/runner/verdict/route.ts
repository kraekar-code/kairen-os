import { after } from "next/server";
import { readRunnerBody, RUNNER_STATUS, runnerFailure, runnerToken } from "@/lib/control-plane/runner-api";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * QA or Code Review on Claude Code, for Kairen's runner (.github/workflows/kairen-analysis.yml,
 * dispatched with this URL as its analysis_url): the task it fetches before Claude Code starts
 * (GET), and the verdict, or why there is none, it posts when the run ends (POST). Not behind the
 * sign-in: the runner proves the dispatch with the token Kairen made for it, in the Authorization
 * header. `exploration` / `exploration_id` carry the mission's id (remote-verdict.ts).
 */

const MAX_BODY_BYTES = 2 * 1024 * 1024;

export const maxDuration = 60;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const { service } = getControlPlane();
  try {
    const task = await service.runnerVerdictTask(runnerToken(request), url.searchParams.get("exploration") ?? "", url.searchParams.get("dispatch") ?? "");
    if (task.outcome === "ok") return Response.json({ brief: task.brief }, { headers: { "Cache-Control": "no-store" } });
    return Response.json({ outcome: task.outcome }, { status: RUNNER_STATUS[task.outcome] });
  } catch (error) {
    return runnerFailure("runner.verdict_task", error, "Could not read the verdict's task");
  }
}

export async function POST(request: Request) {
  const token = runnerToken(request);
  const { body, refusal } = await readRunnerBody(request, MAX_BODY_BYTES);
  if (refusal) return refusal;
  const { service } = getControlPlane();
  try {
    // The mission's next pass applies the verdict, after the runner has its answer.
    const outcome = await service.recordVerdictReport(token, body, { defer: (task) => after(task) });
    return Response.json({ outcome }, { status: RUNNER_STATUS[outcome] });
  } catch (error) {
    return runnerFailure("runner.verdict_report", error, "Could not record the verdict");
  }
}
