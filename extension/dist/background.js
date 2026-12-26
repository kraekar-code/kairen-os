// Completes a pick: the content script reports the element, the background
// captures the visible tab (activeTab is granted by the popup that started
// the pick), keeps both for the popup and reopens it where the browser allows,
// else marks the toolbar icon so the owner opens it.
import { clearPending, savePending } from "./pending.js";
const PICKED_MESSAGE = "kairen:picked";
chrome.runtime.onInstalled.addListener(() => {
    // Nothing to set up: settings come from the options page.
});
chrome.runtime.onMessage.addListener((message, sender) => {
    const picked = message;
    const tab = sender.tab;
    if (picked?.type !== PICKED_MESSAGE || typeof picked.selector !== "string" || typeof picked.url !== "string" || tab?.id === undefined)
        return;
    const tabId = tab.id;
    void (async () => {
        let screenshot = "";
        try {
            screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 80 });
        }
        catch {
            // The popup says the capture failed and offers to pick again.
        }
        await savePending(chrome.storage.session, { tabId, url: picked.url, selector: picked.selector, screenshot });
        await chrome.action.setBadgeText({ tabId, text: "1" });
        try {
            await chrome.action.openPopup?.();
        }
        catch {
            // Not allowed without a user gesture in some browsers: the badge stays.
        }
    })();
});
chrome.tabs.onRemoved.addListener((tabId) => {
    void clearPending(chrome.storage.session, tabId);
});
