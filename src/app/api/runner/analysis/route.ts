import { after } from "next/server";
import { readRunnerBody, RUNNER_STATUS, runnerFailure, runnerToken } from "@/lib/control-plane/runner-api";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * An exploration's deep analysis, for Kairen's runner (.github/workflows/kairen-analysis.yml):
 * the task it fetches before Claude Code starts (GET), and the report, or why there is none, it
 * posts when the run ends (POST). Not behind the sign-in: the runner proves the dispatch with the
 * token Kairen made for it, in the Authorization header.
 */

/** A report is at most 400,000 characters (an extension's, with its JSON): anything much larger is not the runner's. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export const maxDuration = 60;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const { service } = getControlPlane();
  try {
    const task = await service.runnerAnalysisTask(runnerToken(request), url.searchParams.get("exploration") ?? "", url.searchParams.get("dispatch") ?? "");
    if (task.outcome === "ok") return Response.json({ brief: task.brief }, { headers: { "Cache-Control": "no-store" } });
    return Response.json({ outcome: task.outcome }, { status: RUNNER_STATUS[task.outcome] });
  } catch (error) {
    return runnerFailure("runner.analysis_task", error, "Could not read the analysis");
  }
}

export async function POST(request: Request) {
  const token = runnerToken(request);
  const { body, refusal } = await readRunnerBody(request, MAX_BODY_BYTES);
  if (refusal) return refusal;
  const { service } = getControlPlane();
  try {
    // What an extension does with its analysis follows once the runner has its answer.
    const outcome = await service.recordAnalysisReport(token, body, { defer: (task) => after(task) });
    return Response.json({ outcome }, { status: RUNNER_STATUS[outcome] });
  } catch (error) {
    return runnerFailure("runner.analysis_report", error, "Could not record the report");
  }
}
