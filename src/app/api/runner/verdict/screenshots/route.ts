import { attachmentsEnabled, storeScreenshot } from "@/lib/attachments/blob";
import { RUNNER_STATUS, runnerFailure, runnerToken } from "@/lib/control-plane/runner-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { MAX_SCREENSHOT_BYTES } from "@/lib/control-plane/verdict-screenshots";

/**
 * A screenshot QA took of the application, posted by Kairen's runner before its verdict
 * (scripts/runner/report.sh). The body is the image; the dispatch's token proves the run, as on
 * `/api/runner/verdict`. Nothing is stored before the token and the image are checked.
 */

export const maxDuration = 60;

export async function POST(request: Request) {
  if (!attachmentsEnabled()) return Response.json({ error: "This Kairen stores no files" }, { status: 503 });
  if (Number(request.headers.get("content-length") ?? "0") > MAX_SCREENSHOT_BYTES) return Response.json({ error: "Too large" }, { status: 413 });
  const url = new URL(request.url);
  const bytes = new Uint8Array(await request.arrayBuffer());
  const { service } = getControlPlane();
  try {
    const outcome = await service.recordVerdictScreenshot(
      runnerToken(request),
      { missionId: url.searchParams.get("exploration") ?? "", dispatchId: url.searchParams.get("dispatch") ?? "", name: url.searchParams.get("name") ?? "", bytes },
      storeScreenshot,
    );
    return Response.json({ outcome }, { status: RUNNER_STATUS[outcome] });
  } catch (error) {
    return runnerFailure("runner.verdict_screenshot", error, "Could not keep the screenshot");
  }
}
