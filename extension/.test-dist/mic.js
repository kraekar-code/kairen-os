"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MIC_GRANTED_KEY = void 0;
exports.isMicReady = isMicReady;
exports.markMicGranted = markMicGranted;
exports.clearMicGranted = clearMicGranted;
exports.requestMic = requestMic;
exports.queryMicPermission = queryMicPermission;
exports.MIC_GRANTED_KEY = "micGranted";
/**
 * Whether the panel may start a voice session. The stored flag must be set,
 * and the browser's own state (when it can be read) must not have taken the
 * grant back: a revoked permission sends the owner to the onboarding tab again.
 */
async function isMicReady(storage, queryState) {
    const stored = await storage.get(exports.MIC_GRANTED_KEY);
    if (stored[exports.MIC_GRANTED_KEY] !== true)
        return false;
    let state;
    try {
        state = await queryState();
    }
    catch {
        return true;
    }
    return state === undefined || state === "granted";
}
async function markMicGranted(storage) {
    await storage.set({ [exports.MIC_GRANTED_KEY]: true });
}
async function clearMicGranted(storage) {
    await storage.set({ [exports.MIC_GRANTED_KEY]: false });
}
/**
 * Asks the browser for the microphone (the prompt shows in this tab), stops the
 * stream at once (only the grant is wanted) and persists the flag on success.
 */
async function requestMic(storage, getUserMedia) {
    try {
        const stream = await getUserMedia({ audio: true });
        for (const track of stream.getTracks())
            track.stop();
    }
    catch (error) {
        await clearMicGranted(storage);
        const name = error instanceof Error ? error.name : "";
        if (name === "NotFoundError")
            return { ok: false, message: "Aucun micro détecté. Branchez un micro puis réessayez." };
        return { ok: false, message: "Accès au micro refusé. Autorisez-le dans la barre d'adresse puis réessayez." };
    }
    await markMicGranted(storage);
    return { ok: true };
}
async function queryMicPermission() {
    const status = await navigator.permissions.query({ name: "microphone" });
    return status.state;
}
