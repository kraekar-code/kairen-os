import type { ReactNode } from "react";
import { separateAccounts } from "@/lib/accounts";
import * as slot from "./slot";
import { SLOTS } from "./slots-enabled";

/** `slot.tsx` with the extensions of this build: what the core's pages use. Reaches server code, unlike `slot.tsx`. */

/** None with separate accounts, whose control plane starts no extension either. */
const enabled = () => (separateAccounts() ? [] : SLOTS);

/** What the enabled extensions show at `name`: nothing when none does. */
export function ExtensionSlot(props: slot.SlotUse): ReactNode {
  return <slot.SlotOf {...props} extensions={enabled()} />;
}

export const extensionIntegrationRows = (props: slot.ProjectSlotProps) => slot.extensionIntegrationRows(props, enabled());

export const opensIntegrations = (searchParams: slot.SearchParams) => slot.opensIntegrations(searchParams, enabled());
