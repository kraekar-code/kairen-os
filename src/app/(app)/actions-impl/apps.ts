import { refresh } from "next/cache";
import type { ActionState } from "@/components/control/action-state";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { failure, ownerId } from "../action-helpers";

/** Disconnects an app from the signed-in person's account, from /settings/apps: its tokens stop working at once. */
export async function disconnectAppAction(id: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    if (!(await getControlPlane().store.deleteAppConnection(owner, String(id)))) return { error: "This app is not connected any more: reload the page" };
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Disconnected" };
}
