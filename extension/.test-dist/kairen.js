"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.UNAUTHORIZED = exports.SIGNED_OUT = exports.MISSING_URL = exports.KairenError = void 0;
exports.requireConfigured = requireConfigured;
exports.chooseAuth = chooseAuth;
exports.resolveAuth = resolveAuth;
exports.projectForHost = projectForHost;
exports.projectsOf = projectsOf;
exports.acceptsInstruction = acceptsInstruction;
exports.commentText = commentText;
exports.dataUrlBytes = dataUrlBytes;
exports.authInit = authInit;
exports.listMissions = listMissions;
exports.uploadScreenshot = uploadScreenshot;
exports.createMission = createMission;
exports.addInstruction = addInstruction;
exports.sendComment = sendComment;
exports.errorMessage = errorMessage;
// The extension's side of the Kairen API: the mission list, the screenshot
// upload, a new mission and an instruction, used by Comment mode and by Veqi's
// voice. Every call is authenticated by the Kairen session (the cookies the
// host_permissions let the request carry) or, when there is none, by
// `Authorization: Bearer <KAIREN_API_TOKEN>` from the options (`chooseAuth`).
// `fetch` is injected so the tests can see exactly what was sent. A missing
// URL, or no session and no token, stops before any request, and a 401 stops
// the sequence where it happened, so nothing else goes out.
const session_js_1 = require("./session.js");
class KairenError extends Error {
    kind;
    constructor(kind, message) {
        super(message);
        this.kind = kind;
        this.name = "KairenError";
    }
}
exports.KairenError = KairenError;
exports.MISSING_URL = "No Kairen URL configured: enter it in the extension options. Nothing was sent.";
exports.SIGNED_OUT = "Vous n'êtes pas connecté à Kairen : connectez-vous (ou entrez KAIREN_API_TOKEN dans les options). Rien n'a été envoyé.";
exports.UNAUTHORIZED = "Kairen rejected the API token (401 Unauthorized): check KAIREN_API_TOKEN in the extension options. Nothing else was sent.";
/** Throws when no Kairen URL is configured; called before any request. */
function requireConfigured(settings) {
    if (!settings.baseUrl.trim())
        throw new KairenError("missing-url", exports.MISSING_URL);
}
/**
 * The session first; KAIREN_API_TOKEN only when there is no session (signed
 * out, or the check could not tell). Neither throws before anything is sent:
 * "signed-out" when Kairen said so, "network" when the check failed.
 */
function chooseAuth(settings, session) {
    if (session === "signed-in")
        return { kind: "session" };
    const token = settings.token.trim();
    if (token)
        return { kind: "token", token };
    if (session === "signed-out")
        throw new KairenError("signed-out", exports.SIGNED_OUT);
    throw new KairenError("network", session_js_1.SESSION_CHECK_FAILED);
}
/** Checks the Kairen session, then chooses how the calls authenticate. */
async function resolveAuth(settings, fetch) {
    requireConfigured(settings);
    let session;
    try {
        session = await (0, session_js_1.checkSession)(settings.baseUrl, fetch);
    }
    catch (error) {
        if (!(error instanceof session_js_1.SessionCheckError))
            throw error;
        session = "unknown";
    }
    return chooseAuth(settings, session);
}
/** The project mapped to `hostname`: its own domain or a parent one, the most specific mapping winning. */
function projectForHost(hostname, mappings) {
    const host = hostname.toLowerCase().replace(/\.$/, "");
    let best;
    for (const mapping of mappings) {
        if ((host === mapping.domain || host.endsWith(`.${mapping.domain}`)) && (!best || mapping.domain.length > best.domain.length))
            best = mapping;
    }
    return best?.project;
}
/** The projects the options map to, once each, in their order. */
function projectsOf(mappings) {
    return [...new Set(mappings.map((m) => m.project))];
}
/** Only a mission blocked on a decision takes an instruction (Kairen answers 409 otherwise). */
function acceptsInstruction(mission) {
    return mission.status === "blocked" && !!mission.blocker?.decisionId;
}
/** The text Kairen receives: the remark, then where it was made. */
function commentText(remark, picked) {
    return `${remark.trim()}\n\nPage: ${picked.url}\nElement (CSS selector): \`${picked.selector}\`\n\nThe attached screenshot shows the visible tab when the remark was made.`;
}
/** The bytes and type of a `data:<type>;base64,…` URL (what captureVisibleTab returns). */
function dataUrlBytes(dataUrl) {
    const match = /^data:([\w/+.-]+);base64,(.*)$/s.exec(dataUrl);
    if (!match)
        throw new KairenError("invalid", "The screenshot could not be read; pick the element again.");
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++)
        bytes[i] = binary.charCodeAt(i);
    return { contentType: match[1], bytes };
}
/** The request options that authenticate a call: the cookies, or the bearer token and no cookies. */
function authInit(auth) {
    return auth.kind === "session" ? { credentials: "include", headers: {} } : { credentials: "omit", headers: { authorization: `Bearer ${auth.token}` } };
}
async function call(settings, auth, fetch, path, init = {}) {
    requireConfigured(settings);
    const { credentials, headers } = authInit(auth);
    let response;
    try {
        response = await fetch(`${settings.baseUrl.replace(/\/+$/, "")}${path}`, { ...init, credentials, headers: { ...init.headers, ...headers } });
    }
    catch {
        throw new KairenError("network", `Kairen could not be reached at ${settings.baseUrl}. Nothing was sent.`);
    }
    if (response.status === 401)
        throw auth.kind === "session" ? new KairenError("signed-out", exports.SIGNED_OUT) : new KairenError("unauthorized", exports.UNAUTHORIZED);
    let body = {};
    try {
        const parsed = await response.json();
        if (parsed && typeof parsed === "object")
            body = parsed;
    }
    catch {
        // A body that is not JSON leaves only the status to report.
    }
    if (!response.ok) {
        const reason = typeof body.error === "string" ? body.error : typeof body.message === "string" ? body.message : response.statusText;
        throw new KairenError("refused", `Kairen answered ${response.status}: ${reason}`);
    }
    return body;
}
function json(body) {
    return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}
async function listMissions(settings, auth, project, fetch) {
    const body = await call(settings, auth, fetch, `/api/missions?project=${encodeURIComponent(project)}`);
    return Array.isArray(body.missions) ? body.missions : [];
}
async function uploadScreenshot(settings, auth, screenshot, fetch) {
    const { contentType, bytes } = dataUrlBytes(screenshot);
    const extension = contentType === "image/png" ? "png" : "jpg";
    const name = `screenshot.${extension}`;
    const body = await call(settings, auth, fetch, `/api/attachments?name=${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { "content-type": contentType },
        body: bytes,
    });
    if (typeof body.url !== "string")
        throw new KairenError("refused", "Kairen did not return the uploaded screenshot.");
    return { url: body.url, name: typeof body.name === "string" ? body.name : name };
}
/** `POST /api/missions`: what `missionPayload` (tab-context.ts) or `sendComment` built. */
async function createMission(settings, auth, payload, fetch) {
    if (!payload.project)
        throw new KairenError("invalid", "Choose the Kairen project.");
    if (!payload.request.trim())
        throw new KairenError("invalid", "The mission has no text.");
    const body = await call(settings, auth, fetch, "/api/missions", json(payload));
    const href = `${settings.baseUrl}${typeof body.href === "string" ? body.href : `/projects/${encodeURIComponent(payload.project)}/missions`}`;
    if (body.kind === "release")
        return { kind: "release", message: typeof body.message === "string" ? body.message : "Sent to the Release Manager.", href };
    const mission = body.mission;
    return { kind: "mission", number: typeof mission?.number === "number" ? mission.number : 0, href };
}
/** The mission's block answered with `instruction`: it lands in the mission's activity, and no mission is created. */
async function addInstruction(settings, auth, input, fetch) {
    const { mission } = input;
    if (!input.instruction.trim())
        throw new KairenError("invalid", "The instruction is empty.");
    if (!acceptsInstruction(mission))
        throw new KairenError("invalid", `Mission #${mission.number} is not waiting for an instruction.`);
    await call(settings, auth, fetch, `/api/missions/${encodeURIComponent(mission.id)}/provide-instruction`, json({ decisionId: mission.blocker?.decisionId, instruction: input.instruction, ...(input.attachment ? { attachment: input.attachment } : {}) }));
    return { kind: "instruction", number: mission.number, href: `${settings.baseUrl}/projects/${encodeURIComponent(input.project)}/missions/${mission.number}` };
}
/**
 * Sends the remark: the screenshot first, then the new mission or the
 * instruction that references it. Missing settings or an empty remark send
 * nothing; a refused upload sends nothing more.
 */
async function sendComment(settings, auth, input, fetch) {
    requireConfigured(settings);
    if (!input.remark.trim())
        throw new KairenError("invalid", "Write a remark before sending.");
    if (!input.project)
        throw new KairenError("invalid", "Choose the Kairen project.");
    if (input.target.kind === "instruction" && !acceptsInstruction(input.target.mission)) {
        throw new KairenError("invalid", `Mission #${input.target.mission.number} is not waiting for an instruction.`);
    }
    const text = commentText(input.remark, input.picked);
    const attachment = await uploadScreenshot(settings, auth, input.picked.screenshot, fetch);
    if (input.target.kind === "new")
        return createMission(settings, auth, { project: input.project, request: text, attachments: [attachment] }, fetch);
    return addInstruction(settings, auth, { project: input.project, mission: input.target.mission, instruction: text, attachment }, fetch);
}
/** The popup's wording for any failure. */
function errorMessage(error) {
    if (error instanceof KairenError)
        return error.message;
    return `Something went wrong: ${error instanceof Error ? error.message : String(error)}`;
}
