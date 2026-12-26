import { PlanPendingError } from "@/lib/control-plane/plan-tasks";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import type { ActionState } from "@/components/control/action-state";
import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { noteError, noteOwner, trackAction } from "@/lib/control-plane/action-journal";
import { AttachmentError } from "@/lib/control-plane/domain/attachments";
import type { UsageTarget } from "@/lib/control-plane/domain/types";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { NotFoundError, ValidationError } from "@/lib/control-plane/service";
import { RevisionConflictError } from "@/lib/control-plane/store/store";
import { errorMessage } from "@/lib/error-message";

/** What every server action needs, those of the control center and those of an extension. Not a "use server" file: none of this can be called from a browser. */

export async function ownerId(): Promise<string> {
  try {
    const { id } = await requireAuthenticatedIdentity();
    noteOwner(id);
    return id;
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) redirect("/login");
    throw error;
  }
}

export function failure(error: unknown): ActionState {
  // Not a failure: the owner's Claude plan is writing it, and it lands on the page by itself.
  if (error instanceof PlanPendingError) {
    refresh();
    return { ok: true, message: error.message };
  }
  noteError(error);
  if (error instanceof ValidationError) return { error: error.message, field: error.field };
  if (error instanceof NotFoundError) return { error: error.message };
  if (error instanceof AttachmentError) return { error: error.message, field: "attachments" };
  if (error instanceof RevisionConflictError && (error.entity === "team" || error.entity === "project" || error.entity === "agency")) return { error: `The ${error.entity === "agency" ? "agency profile" : error.entity} was changed elsewhere since this page was loaded: reload the page and save again`, conflict: true };
  const message = errorMessage(error);
  getControlPlane().logger.log("error", "control.action_failed", { message });
  return { error: `Something went wrong: ${message}` };
}

export function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

export function lines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter(Boolean);
}

/** Kairen's address as the browser that posted the action sees it: the OAuth callback must come back to it. */
export async function requestOrigin(): Promise<string> {
  const list = await headers();
  const origin = list.get("origin");
  if (origin && origin !== "null") return origin;
  const host = list.get("x-forwarded-host") ?? list.get("host") ?? "";
  const protocol = list.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  return `${protocol}://${host}`;
}

/** Runs an action inside the usage journal: one UsageEvent per call, written after the response when `after` is available. */
export function track<T>(action: string, target: UsageTarget, run: () => Promise<T>): Promise<T> {
  return trackAction(action, target, run, {
    record(ownerId, call) {
      const write = () => getControlPlane().service.recordUsageEvent(ownerId, call);
      try {
        after(write);
      } catch {
        // Outside a request, so nothing to defer to.
        return write();
      }
    },
    logFailure(action, error) {
      getControlPlane().logger.log("error", "control.usage_event_failed", { action, message: errorMessage(error) });
    },
  });
}
