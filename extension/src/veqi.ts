// The extension's side of Veqi: the device token that signs the extension in
// to the user's Veqi account (with Google, Veqi's own sign-in, or minted from
// the Kairen session), and the text chat with Veqi from any website.
// The current page reaches Veqi only when the user ticks "Share this page"
// for that message. `fetch` and the storage are injected so the tests see
// exactly what is sent and kept.
import type { Fetch } from "./kairen.js";
import type { StorageArea } from "./settings.js";

export const VEQI_TOKEN_KEY = "veqiToken";
export const VEQI_CONVERSATION_KEY = "veqiConversation";

export type VeqiToken = { token: string; id: string; expiresAt: string };

/** What Veqi's chat stream carries (src/veqi/core/engine.ts, VeqiEvent). */
export type VeqiEvent =
  | { type: "conversation"; id: string }
  | { type: "text"; text: string }
  | { type: "card"; card: { connector: string; type: string; payload: unknown } }
  | { type: "app_event"; event: { connector: string; name: string; data: unknown } }
  | { type: "failure"; message: string }
  | { type: "done" };

export type VeqiPageContext = { url: string; title?: string; selection?: string };
export type VeqiContext = { app?: { connector: string; workspace: string }; page?: VeqiPageContext };

export class VeqiError extends Error {
  constructor(
    readonly kind: "signed-out" | "unavailable" | "network" | "refused",
    message: string,
  ) {
    super(message);
    this.name = "VeqiError";
  }
}

export const VEQI_SIGNED_OUT = "Veqi n'est plus connecté sur cet appareil : reconnectez-le.";
export const VEQI_UNAVAILABLE = "Veqi n'est pas encore activé sur ce Kairen.";
const SELECTION_CHARS = 8000;

function api(baseUrl: string, path: string): string {
  return `${baseUrl.trim().replace(/\/+$/, "")}/api/veqi/v1/${path}`;
}

export async function loadVeqiToken(area: StorageArea, now = Date.now()): Promise<VeqiToken | undefined> {
  const stored = (await area.get(VEQI_TOKEN_KEY))[VEQI_TOKEN_KEY] as Partial<VeqiToken> | undefined;
  if (!stored || typeof stored.token !== "string" || typeof stored.id !== "string" || typeof stored.expiresAt !== "string") return undefined;
  if (Date.parse(stored.expiresAt) <= now) return undefined;
  return { token: stored.token, id: stored.id, expiresAt: stored.expiresAt };
}

export async function forgetVeqiToken(area: StorageArea & { remove(keys: string | string[]): Promise<void> }): Promise<void> {
  await area.remove([VEQI_TOKEN_KEY, VEQI_CONVERSATION_KEY]);
}

/**
 * Signs the extension in to Veqi: with the Kairen session cookie (the
 * host_permissions let the request carry it), Veqi issues a device token for
 * this browser, kept in the extension's local storage. Signed out of Kairen,
 * nothing is issued.
 */
export async function connectVeqi(baseUrl: string, fetch: Fetch, area: StorageArea): Promise<VeqiToken> {
  let response: Response;
  try {
    response = await fetch(api(baseUrl, "auth/token"), { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: "Browser extension" }) });
  } catch {
    throw new VeqiError("network", `Kairen could not be reached at ${baseUrl}.`);
  }
  if (response.status === 401) throw new VeqiError("signed-out", "Connectez-vous d'abord à Kairen.");
  if (response.status === 404) throw new VeqiError("unavailable", VEQI_UNAVAILABLE);
  const body = (await response.json().catch(() => null)) as (Partial<VeqiToken> & { error?: string }) | null;
  if (!response.ok || typeof body?.token !== "string" || typeof body.id !== "string" || typeof body.expiresAt !== "string") {
    throw new VeqiError("refused", `Veqi answered ${response.status}${body?.error ? `: ${body.error}` : ""}`);
  }
  const token: VeqiToken = { token: body.token, id: body.id, expiresAt: body.expiresAt };
  await area.set({ [VEQI_TOKEN_KEY]: token });
  return token;
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A PKCE pair: a random verifier kept here, and its S256 challenge sent out. */
export async function pkcePair(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): Promise<{ verifier: string; challenge: string }> {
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
export async function signInWithGoogle(input: { baseUrl: string; fetch: Fetch; area: StorageArea; launch: (url: string) => Promise<string | undefined>; redirectUrl: string; random?: (bytes: Uint8Array) => Uint8Array }): Promise<VeqiToken> {
  const { verifier, challenge } = await pkcePair(input.random);
  const start = `${api(input.baseUrl, "auth/google/start")}?${new URLSearchParams({ challenge, redirect_uri: input.redirectUrl }).toString()}`;
  let returned: string | undefined;
  try {
    returned = await input.launch(start);
  } catch {
    throw new VeqiError("refused", "La connexion Google a été fermée avant la fin.");
  }
  const back = returned ? new URL(returned) : undefined;
  const code = back?.searchParams.get("code");
  if (!back || !code) throw new VeqiError("refused", back?.searchParams.get("error") === "access_denied" ? "Connexion Google refusée." : "La connexion Google n'a pas abouti.");
  let response: Response;
  try {
    response = await input.fetch(api(input.baseUrl, "auth/google/token"), { method: "POST", credentials: "omit", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, verifier, label: "Browser extension" }) });
  } catch {
    throw new VeqiError("network", `Kairen could not be reached at ${input.baseUrl}.`);
  }
  if (response.status === 404) throw new VeqiError("unavailable", "La connexion Google n'est pas encore activée pour Veqi.");
  const body = (await response.json().catch(() => null)) as (Partial<VeqiToken> & { error?: string }) | null;
  if (!response.ok || typeof body?.token !== "string" || typeof body.id !== "string" || typeof body.expiresAt !== "string") {
    throw new VeqiError("refused", `Veqi answered ${response.status}${body?.error ? `: ${body.error}` : ""}`);
  }
  const token: VeqiToken = { token: body.token, id: body.id, expiresAt: body.expiresAt };
  await input.area.set({ [VEQI_TOKEN_KEY]: token });
  return token;
}

/** The frames in `buffer`, and what is left of an unfinished one. */
export function parseVeqiSse(buffer: string): { events: VeqiEvent[]; rest: string } {
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  const events: VeqiEvent[] = [];
  for (const part of parts) {
    const data = part
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      const event = JSON.parse(data) as VeqiEvent;
      if (event && typeof event.type === "string") events.push(event);
    } catch {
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
export function veqiContext(input: { share: boolean; url: string; title?: string; selection?: string; project?: string }): VeqiContext | undefined {
  if (!input.share || !/^https?:\/\//i.test(input.url)) return undefined;
  const page: VeqiPageContext = { url: input.url };
  if (input.title?.trim()) page.title = input.title.trim().slice(0, 300);
  const selection = input.selection?.trim();
  if (selection) page.selection = selection.slice(0, SELECTION_CHARS);
  return { page, ...(input.project ? { app: { connector: "kairen", workspace: input.project } } : {}) };
}

/** Sends a message and calls `onEvent` for each event as it streams; a 401 forgets nothing itself, the caller does. */
export async function chatWithVeqi(input: { baseUrl: string; token: VeqiToken; message: string; conversation?: string; context?: VeqiContext; fetch: Fetch; signal?: AbortSignal; onEvent: (event: VeqiEvent) => void }): Promise<void> {
  let response: Response;
  try {
    response = await input.fetch(api(input.baseUrl, "chat"), {
      method: "POST",
      credentials: "omit",
      headers: { "content-type": "application/json", authorization: `Bearer ${input.token.token}` },
      body: JSON.stringify({ message: input.message, surface: "extension", ...(input.conversation ? { conversation: input.conversation } : {}), ...(input.context ? { context: input.context } : {}) }),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  } catch {
    throw new VeqiError("network", `Kairen could not be reached at ${input.baseUrl}.`);
  }
  if (response.status === 401) throw new VeqiError("signed-out", VEQI_SIGNED_OUT);
  if (response.status === 404) throw new VeqiError("unavailable", VEQI_UNAVAILABLE);
  if (!response.ok || !response.body) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new VeqiError("refused", body?.error ?? `Veqi answered ${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseVeqiSse(buffer);
    buffer = parsed.rest;
    for (const event of parsed.events) input.onEvent(event);
  }
  for (const event of parseVeqiSse(`${buffer}\n\n`).events) input.onEvent(event);
}
