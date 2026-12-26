export const PENDING_KEY = "kairenPending";
async function all(area) {
    const stored = (await area.get(PENDING_KEY))[PENDING_KEY];
    return stored && typeof stored === "object" ? stored : {};
}
export async function savePending(area, picked) {
    await area.set({ [PENDING_KEY]: { ...(await all(area)), [picked.tabId]: picked } });
}
export async function loadPending(area, tabId) {
    return (await all(area))[tabId];
}
export async function clearPending(area, tabId) {
    const rest = await all(area);
    delete rest[tabId];
    await area.set({ [PENDING_KEY]: rest });
}
