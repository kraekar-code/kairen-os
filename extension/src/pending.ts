// The element picked in a tab, with its screenshot, waiting for the owner to
// write the remark in the popup. Kept in chrome.storage.session: it does not
// outlive the browser session, and one pick per tab at most.
import type { PickedElement } from "./kairen.js";

export const PENDING_KEY = "kairenPending";

type Area = {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};

async function all(area: Area): Promise<Record<string, PickedElement>> {
  const stored = (await area.get(PENDING_KEY))[PENDING_KEY];
  return stored && typeof stored === "object" ? (stored as Record<string, PickedElement>) : {};
}

export async function savePending(area: Area, picked: PickedElement): Promise<void> {
  await area.set({ [PENDING_KEY]: { ...(await all(area)), [picked.tabId]: picked } });
}

export async function loadPending(area: Area, tabId: number): Promise<PickedElement | undefined> {
  return (await all(area))[tabId];
}

export async function clearPending(area: Area, tabId: number): Promise<void> {
  const rest = await all(area);
  delete rest[tabId];
  await area.set({ [PENDING_KEY]: rest });
}
