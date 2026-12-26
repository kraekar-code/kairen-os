"use server";

import type { BranchMapData } from "@/lib/control-plane/branch-map";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser } from "./data";

/**
 * The branch map's refresh, polled by the map while it is on screen: a read,
 * so not in the usage journal of `actions.ts`.
 */
export async function branchMapAction(slug?: string): Promise<BranchMapData> {
  const user = await currentUser();
  return getControlPlane().service.branchMap(user.id, slug);
}
