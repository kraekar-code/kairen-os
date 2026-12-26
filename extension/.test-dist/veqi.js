"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VEQI_UNAVAILABLE = exports.VEQI_SIGNED_OUT = exports.VeqiError = exports.VEQI_CONVERSATION_KEY = exports.VEQI_TOKEN_KEY = void 0;
exports.loadVeqiToken = loadVeqiToken;
exports.forgetVeqiToken = forgetVeqiToken;
exports.connectVeqi = connectVeqi;
exports.pkcePair = pkcePair;
exports.signInWithGoogle = signInWithGoogle;
exports.parseVeqiSse = parseVeqiSse;
exports.veqiContext = veqiContext;
exports.chatWithVeqi = chatWithVeqi;
exports.VEQI_TOKEN_KEY = "veqiToken";
exports.VEQI_CONVERSATION_KEY = "veqiConversation";
class VeqiError extends Error {
    kind;
    constructor(kind, message) {
        super(message);
        this.kind = kind;
        this.name = "VeqiError";
    }
}
exports.VeqiError = VeqiError;
exports.VEQI_SIGNED_OUT = "Veqi n'est plus connecté sur cet appareil : reconnectez-le.";
exports.VEQI_UNAVAILABLE = "Veqi n'est pas encore activé sur ce Kairen.";
const SELECTION_CHARS = 8000;
function api(baseUrl, path) {
    return `${baseUrl.trim().replace(/\/+$/, "")}/api/veqi/v1/${path}`;
}
async function loadVeqiToken(area, now = Date.now()) {
    const stored = (await area.get(exports.VEQI_TOKEN_KEY))[exports.VEQI_TOKEN_KEY];
    if (!stored || typeof stored.token !== "string" || typeof stored.id !== "string" || typeof stored.expiresAt !== "string")
        return undefined;
    if (Date.parse(stored.expiresAt) <= now)
        return undefined;
    return { token: stored.token, id: stored.id, expiresAt: stored.expiresAt };
}
async function forgetVeqiToken(area) {
    await area.remove([exports.VEQI_TOKEN_KEY, exports.VEQI_CONVERSATION_KEY]);
}
/**
 * Signs the extension in to Veqi: with the Kairen session cookie (the
 * host_permissions let the request carry it), Veqi issues a device token for
 * this browser, kept in the extension's local storage. Signed out of Kairen,
 * nothing is issued.
 */
async function connectVeqi(baseUrl, fetch, area) {
    let response;
    try {
        response = await fetch(api(baseUrl, "auth/token"), { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: "Browser extension" }) });
    }
    catch {
        throw new VeqiError("network", `Kairen could not be reached at ${baseUrl}.`);
    }
    if (response.status === 401)
        throw new VeqiError("signed-out", "Connectez-vous d'abord à Kairen.");
    if (response.status === 404)
        throw new VeqiError("unavailable", exports.VEQI_UNAVAILABLE);
    const body = (await response.json().catch(() => null));
    if (!response.ok || typeof body?.token !== "string" || typeof body.id !== "string" || typeof body.expiresAt !== "string") {
        throw new VeqiError("refused", `Veqi answered ${response.status}${body?.error ? `: ${body.error}` : ""}`);
    }
    const token = { token: body.token, id: body.id, expiresAt: body.expiresAt };
    await area.set({ [exports.VEQI_TOKEN_KEY]: token });
    return token;
}
function base64url(bytes) {
    let binary = "";
    for (const byte of bytes)
        binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
/** A PKCE pair: a random verifier kept here, and its S256 challenge sent out. */
async function pkcePair(random = (bytes) => crypto.getRandomValues(bytes)) {
    const verifier = base64url(random(new Uint8Array(32)));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return { verifier, challenge: base64url(new Uint8Array(digest)) };
}
/**
 * Signs the extension in to Veqi with Google, with no Kairen session needed:
 * the browser's sign-in window (`launch`, chrome.identity.launchWebAuthFlow)
 * goes through Veqi to Google and back to `redirectUrl` with a one-time code,
 * which only this extension's PKCE verifier exchanges for a device token.
 */
async function signInWithGoogle(input) {
    const { verifier, challenge } = await pkcePair(input.random);
    const start = `${api(input.baseUrl, "auth/google/start")}?${new URLSearchParams({ challenge, redirect_uri: input.redirectUrl }).toString()}`;
    let returned;
    try {
        returned = await input.launch(start);
    }
    catch {
        throw new VeqiError("refused", "La connexion Google a été fermée avant la fin.");
    }
    const back = returned ? new URL(returned) : undefined;
    const code = back?.searchParams.get("code");
    if (!back || !code)
        throw new VeqiError("refused", back?.searchParams.get("error") === "access_denied" ? "Connexion Google refusée." : "La connexion Google n'a pas abouti.");
    let response;
    try {
        response = await input.fetch(api(input.baseUrl, "auth/google/token"), { method: "POST", credentials: "omit", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, verifier, label: "Browser extension" }) });
    }
    catch {
        throw new VeqiError("network", `Kairen could not be reached at ${input.baseUrl}.`);
    }
    if (response.status === 404)
        throw new VeqiError("unavailable", "La connexion Google n'est pas encore activée pour Veqi.");
    const body = (await response.json().catch(() => null));
    if (!response.ok || typeof body?.token !== "string" || typeof body.id !== "string" || typeof body.expiresAt !== "string") {
        throw new VeqiError("refused", `Veqi answered ${response.status}${body?.error ? `: ${body.error}` : ""}`);
    }
    const token = { token: body.token, id: body.id, expiresAt: body.expiresAt };
    await input.area.set({ [exports.VEQI_TOKEN_KEY]: token });
    return token;
}
/** The frames in `buffer`, and what is left of an unfinished one. */
function parseVeqiSse(buffer) {
    const parts = buffer.split("\n\n");
    const rest = parts.pop() ?? "";
    const events = [];
    for (const part of parts) {
        const data = part
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
        if (!data)
            continue;
        try {
            const event = JSON.parse(data);
            if (event && typeof event.type === "string")
                events.push(event);
        }
        catch {
            // Not one of Veqi's frames.
        }
    }
    return { events, rest };
}
/**
 * What the message tells Veqi about the tab: nothing unless the user shares
 * it; shared, its URL, title and selected text. A tab of a site mapped to a
 * Kairen project (the options' mappings) names that project, so Veqi offers
 * its tools.
 */
function veqiContext(input) {
    if (!input.share || !/^https?:\/\//i.test(input.url))
        return undefined;
    const page = { url: input.url };
    if (input.title?.trim())
        page.title = input.title.trim().slice(0, 300);
    const selection = input.selection?.trim();
    if (selection)
        page.selection = selection.slice(0, SELECTION_CHARS);
    return { page, ...(input.project ? { app: { connector: "kairen", workspace: input.project } } : {}) };
}
/** Sends a message and calls `onEvent` for each event as it streams; a 401 forgets nothing itself, the caller does. */
async function chatWithVeqi(input) {
    let response;
    try {
        response = await input.fetch(api(input.baseUrl, "chat"), {
            method: "POST",
            credentials: "omit",
            headers: { "content-type": "application/json", authorization: `Bearer ${input.token.token}` },
            body: JSON.stringify({ message: input.message, surface: "extension", ...(input.conversation ? { conversation: input.conversation } : {}), ...(input.context ? { context: input.context } : {}) }),
            ...(input.signal ? { signal: input.signal } : {}),
        });
    }
    catch {
        throw new VeqiError("network", `Kairen could not be reached at ${input.baseUrl}.`);
    }
    if (response.status === 401)
        throw new VeqiError("signed-out", exports.VEQI_SIGNED_OUT);
    if (response.status === 404)
        throw new VeqiError("unavailable", exports.VEQI_UNAVAILABLE);
    if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => null));
        throw new VeqiError("refused", body?.error ?? `Veqi answered ${response.status}`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
        const { done, value } = await reader.read();
        if (done)
            break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseVeqiSse(buffer);
        buffer = parsed.rest;
        for (const event of parsed.events)
            input.onEvent(event);
    }
    for (const event of parseVeqiSse(`${buffer}\n\n`).events)
        input.onEvent(event);
}
