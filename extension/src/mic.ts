// Microphone authorization. The side panel cannot show the browser's
// permission prompt, so mic.html (an extension page opened as a tab) asks once
// with getUserMedia; the extension's origin keeps the grant, and this flag in
// chrome.storage records it so later sessions start straight from the panel.
import type { StorageArea } from "./settings.js";

export const MIC_GRANTED_KEY = "micGranted";

export type MicPermissionState = "granted" | "denied" | "prompt";

/**
 * Whether the panel may start a voice session. The stored flag must be set,
 * and the browser's own state (when it can be read) must not have taken the
 * grant back: a revoked permission sends the owner to the onboarding tab again.
 */
export async function isMicReady(
  storage: StorageArea,
  queryState: () => Promise<MicPermissionState | undefined>,
): Promise<boolean> {
  const stored = await storage.get(MIC_GRANTED_KEY);
  if (stored[MIC_GRANTED_KEY] !== true) return false;
  let state: MicPermissionState | undefined;
  try {
    state = await queryState();
  } catch {
    return true;
  }
  return state === undefined || state === "granted";
}

export async function markMicGranted(storage: StorageArea): Promise<void> {
  await storage.set({ [MIC_GRANTED_KEY]: true });
}

export async function clearMicGranted(storage: StorageArea): Promise<void> {
  await storage.set({ [MIC_GRANTED_KEY]: false });
}

export type MicRequestOutcome = { ok: true } | { ok: false; message: string };

/**
 * Asks the browser for the microphone (the prompt shows in this tab), stops the
 * stream at once (only the grant is wanted) and persists the flag on success.
 */
export async function requestMic(
  storage: StorageArea,
  getUserMedia: (constraints: { audio: true }) => Promise<{ getTracks(): Array<{ stop(): void }> }>,
): Promise<MicRequestOutcome> {
  try {
    const stream = await getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
  } catch (error) {
    await clearMicGranted(storage);
    const name = error instanceof Error ? error.name : "";
    if (name === "NotFoundError") return { ok: false, message: "Aucun micro détecté. Branchez un micro puis réessayez." };
    return { ok: false, message: "Accès au micro refusé. Autorisez-le dans la barre d'adresse puis réessayez." };
  }
  await markMicGranted(storage);
  return { ok: true };
}

export async function queryMicPermission(): Promise<MicPermissionState | undefined> {
  const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
  return status.state;
}
