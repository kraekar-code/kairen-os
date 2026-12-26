import type { ReactNode } from "react";
import * as slot from "./slot";
import { SLOTS } from "./slots-enabled";

/** `slot.tsx` with the extensions of this build: what the core's pages use. Reaches server code, unlike `slot.tsx`. */

/** What the enabled extensions show at `name`: nothing when none does. */
export function ExtensionSlot(props: slot.SlotUse): ReactNode {
  return <slot.SlotOf {...props} extensions={SLOTS} />;
}

export const extensionIntegrationRows = (props: slot.ProjectSlotProps) => slot.extensionIntegrationRows(props, SLOTS);

export const opensIntegrations = (searchParams: slot.SearchParams) => slot.opensIntegrations(searchParams, SLOTS);
