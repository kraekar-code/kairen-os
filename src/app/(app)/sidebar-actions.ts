"use server";

import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser } from "./data";

/** Saves which project is open in the sidebar (null: none), so it survives navigation and reloads. Not in the usage journal: a view preference. */
export async function saveSidebarExpandedAction(slug: string | null): Promise<void> {
  const user = await currentUser();
  await getControlPlane().service.saveSidebarExpanded(user.id, typeof slug === "string" ? slug : null);
}

/** Reports that the owner is using Kairen in a visible, focused tab, so their notifications stay on the web and are not copied to Telegram. */
export async function reportOwnerActivityAction(): Promise<void> {
  const user = await currentUser();
  await getControlPlane().service.recordOwnerActivity(user.id);
}
