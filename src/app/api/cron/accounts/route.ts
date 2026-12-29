import { separateAccounts } from "@/lib/accounts";
import { deletionSweepResponse } from "@/lib/control-plane/account-deletion";
import { accountDeletion } from "@/lib/control-plane/account-deletion-runtime";
import { getControlPlane } from "@/lib/control-plane/runtime";

/** The scheduled end of account deletions (account-deletion.ts). Callers send CRON_SECRET; with shared accounts there is nothing to do. */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function handle(request: Request) {
  return deletionSweepResponse(separateAccounts() ? accountDeletion : undefined, process.env.CRON_SECRET?.trim() || undefined, request.headers.get("authorization"), getControlPlane().logger);
}

export const GET = handle;
export const POST = handle;
