"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SESSION_CHECK_FAILED = exports.SessionCheckError = void 0;
exports.sessionUrl = sessionUrl;
exports.loginUrl = loginUrl;
exports.checkSession = checkSession;
exports.openLoginTab = openLoginTab;
/** The call could not tell: never to be read as "signed out". */
class SessionCheckError extends Error {
    constructor(message) {
        super(message);
        this.name = "SessionCheckError";
    }
}
exports.SessionCheckError = SessionCheckError;
exports.SESSION_CHECK_FAILED = "Impossible de vérifier votre session Kairen. Réessayer.";
function origin(baseUrl) {
    return baseUrl.trim().replace(/\/+$/, "");
}
function sessionUrl(baseUrl) {
    return `${origin(baseUrl)}/api/auth/session`;
}
/** Kairen's login page, back to Kairen's home once Google signs the owner in. */
function loginUrl(baseUrl) {
    return `${origin(baseUrl)}/login?callbackUrl=${encodeURIComponent("/")}`;
}
/**
 * Asks Kairen whether its session cookie is valid. Auth.js answers 200 with
 * `null` (or `{}`) when signed out and `{ user, expires }` when signed in; a
 * network failure, any other status or any other body throws.
 */
async function checkSession(baseUrl, fetch) {
    let response;
    try {
        response = await fetch(sessionUrl(baseUrl), {
            credentials: "include",
            cache: "no-store",
            headers: { accept: "application/json" },
        });
    }
    catch {
        throw new SessionCheckError(`Kairen could not be reached at ${baseUrl}.`);
    }
    if (response.status !== 200)
        throw new SessionCheckError(`Kairen answered ${response.status} to the session check.`);
    let body;
    try {
        body = await response.json();
    }
    catch {
        throw new SessionCheckError("Kairen's session check did not return JSON.");
    }
    if (body === null)
        return "signed-out";
    if (typeof body !== "object" || Array.isArray(body))
        throw new SessionCheckError("Kairen's session check returned an unexpected body.");
    const session = body;
    if (session.user === undefined) {
        if (Object.keys(session).length === 0)
            return "signed-out";
        throw new SessionCheckError("Kairen's session check returned an unexpected body.");
    }
    if (session.user && typeof session.user === "object")
        return "signed-in";
    throw new SessionCheckError("Kairen's session check returned an unexpected body.");
}
/**
 * Opens Kairen's login in a normal tab and watches it: each time the tab
 * finishes loading a page (or polling ticks), the session is checked; once it
 * is signed in, the tab is closed and the promise resolves "signed-in". If the
 * owner closes the tab first, it resolves "closed". A failed check while
 * watching is ignored: the next page load checks again.
 */
function openLoginTab(baseUrl, deps) {
    const { tabs, check } = deps;
    let tabId;
    let finished = false;
    let checking = false;
    let timer;
    let resolve;
    let reject;
    const done = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    const stop = () => {
        finished = true;
        tabs.onUpdated.removeListener(onUpdated);
        tabs.onRemoved.removeListener(onRemoved);
        if (timer !== undefined)
            clearInterval(timer);
    };
    const probe = async () => {
        if (finished || checking || tabId === undefined)
            return;
        checking = true;
        let status;
        try {
            status = await check();
        }
        catch {
            // Not decisive while the owner is still signing in.
        }
        checking = false;
        if (finished || status !== "signed-in")
            return;
        const id = tabId;
        stop();
        try {
            await tabs.remove(id);
        }
        catch {
            // Already closed by the owner.
        }
        resolve("signed-in");
    };
    function onUpdated(id, changeInfo) {
        if (id === tabId && changeInfo.status === "complete")
            void probe();
    }
    function onRemoved(id) {
        if (id !== tabId || finished)
            return;
        stop();
        resolve("closed");
    }
    tabs.onUpdated.addListener(onUpdated);
    tabs.onRemoved.addListener(onRemoved);
    tabs.create({ url: loginUrl(baseUrl), active: true }).then((tab) => {
        if (finished)
            return;
        if (tab.id === undefined) {
            stop();
            reject(new SessionCheckError("The login tab could not be opened."));
            return;
        }
        tabId = tab.id;
        if (deps.pollMs)
            timer = setInterval(() => void probe(), deps.pollMs);
    }, (error) => {
        stop();
        reject(error);
    });
    return {
        done,
        cancel() {
            if (!finished)
                stop();
        },
    };
}
