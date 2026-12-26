// The side panel's text chat with Veqi: connects the device once, then sends
// messages with the current tab shared only when "Share this page" is ticked
// for that message. The conversation id is kept for the panel's next opens.
import { projectForHost } from "./kairen.js";
import { loadSettings } from "./settings.js";
import { hostOf } from "./tab-context.js";
import { chatWithVeqi, connectVeqi, forgetVeqiToken, signInWithGoogle, loadVeqiToken, VEQI_CONVERSATION_KEY, veqiContext, VeqiError } from "./veqi.js";
const request = globalThis.fetch.bind(globalThis);
function byId(id) {
    return document.getElementById(id);
}
/** The selected text of the tab, read only when the user shares the page. */
async function selectionOf(tabId) {
    if (tabId === undefined)
        return undefined;
    try {
        const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: () => String(globalThis.getSelection?.() ?? "") });
        return typeof result?.result === "string" ? result.result : undefined;
    }
    catch {
        // A page the extension may not script (the store, chrome://): its address and title only.
        return undefined;
    }
}
export function mountVeqiChat(baseUrl) {
    const connectBox = byId("veqi-connect");
    const connectButton = byId("veqi-connect-button");
    const googleButton = byId("veqi-google-button");
    const threadBox = byId("veqi-thread-box");
    const thread = byId("veqi-thread");
    const form = byId("veqi-form");
    const input = byId("veqi-input");
    const share = byId("veqi-share");
    const send = byId("veqi-send");
    const fresh = byId("veqi-new");
    const error = byId("veqi-error");
    const area = chrome.storage.local;
    let token;
    let conversation;
    const showError = (message) => {
        error.hidden = !message;
        error.textContent = message ?? "";
    };
    const render = () => {
        connectBox.hidden = Boolean(token);
        threadBox.hidden = !token;
    };
    const bubble = (from, text) => {
        const item = document.createElement("li");
        item.className = from === "user" ? "from-user" : "from-veqi";
        item.textContent = text;
        thread.append(item);
        thread.scrollTop = thread.scrollHeight;
        return item;
    };
    void (async () => {
        token = await loadVeqiToken(area);
        const stored = (await area.get(VEQI_CONVERSATION_KEY))[VEQI_CONVERSATION_KEY];
        conversation = typeof stored === "string" ? stored : undefined;
        render();
    })();
    /** Runs one way of signing in, with both buttons off meanwhile. */
    const signIn = async (attempt) => {
        connectButton.disabled = googleButton.disabled = true;
        showError();
        try {
            token = await attempt();
            render();
        }
        catch (failure) {
            showError(failure instanceof Error ? failure.message : String(failure));
        }
        finally {
            connectButton.disabled = googleButton.disabled = false;
        }
    };
    // Veqi's own account, with no Kairen session needed.
    googleButton.addEventListener("click", () => signIn(() => signInWithGoogle({ baseUrl: baseUrl(), fetch: request, area, redirectUrl: chrome.identity.getRedirectURL("veqi"), launch: (url) => chrome.identity.launchWebAuthFlow({ url, interactive: true }) })));
    connectButton.addEventListener("click", () => signIn(() => connectVeqi(baseUrl(), request, area)));
    fresh.addEventListener("click", async () => {
        conversation = undefined;
        thread.replaceChildren();
        await area.remove(VEQI_CONVERSATION_KEY);
    });
    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = input.value.trim();
        if (!message || !token)
            return;
        send.disabled = true;
        showError();
        bubble("user", message);
        input.value = "";
        const answer = bubble("veqi", "…");
        let text = "";
        try {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            const url = tab?.url ?? "";
            const settings = await loadSettings(area);
            const context = veqiContext({ share: share.checked, url, title: tab?.title, selection: share.checked ? await selectionOf(tab?.id) : undefined, project: projectForHost(hostOf(url), settings.mappings) });
            await chatWithVeqi({
                baseUrl: baseUrl(),
                token,
                message,
                ...(conversation ? { conversation } : {}),
                ...(context ? { context } : {}),
                fetch: request,
                onEvent(veqiEvent) {
                    if (veqiEvent.type === "conversation") {
                        conversation = veqiEvent.id;
                        void area.set({ [VEQI_CONVERSATION_KEY]: veqiEvent.id });
                    }
                    else if (veqiEvent.type === "text") {
                        text += veqiEvent.text;
                        answer.textContent = text;
                    }
                    else if (veqiEvent.type === "card") {
                        // Cards act inside their application: the panel says where to find it.
                        text += `\n[${veqiEvent.card.connector}] Une proposition vous attend dans l'application.`;
                        answer.textContent = text;
                    }
                    else if (veqiEvent.type === "failure") {
                        showError(veqiEvent.message);
                    }
                },
            });
            if (!text)
                answer.remove();
        }
        catch (failure) {
            answer.remove();
            if (failure instanceof VeqiError && failure.kind === "signed-out") {
                await forgetVeqiToken(area);
                token = undefined;
                render();
            }
            showError(failure instanceof Error ? failure.message : String(failure));
        }
        finally {
            send.disabled = false;
            share.checked = false;
        }
    });
}
