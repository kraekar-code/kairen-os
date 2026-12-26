// The side panel's Kairen session: a cookie-authenticated call to Kairen's
// `/api/auth/session` (the extension's host_permissions let the request carry
// the Kairen cookies), and the login tab opened on Kairen's Google sign-in,
// closed once that call finds the session. `fetch` and the tabs API are
// injected so the tests drive both without a browser.
import type { Fetch } from "./kairen.js";

export type SessionStatus = "signed-in" | "signed-out";

/** The call could not tell: never to be read as "signed out". */
export class SessionCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionCheckError";
  }
}

export const SESSION_CHECK_FAILED = "Impossible de vérifier votre session Kairen. Réessayer.";

function origin(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

export function sessionUrl(baseUrl: string): string {
  return `${origin(baseUrl)}/api/auth/session`;
}

/** Kairen's login page, back to Kairen's home once Google signs the owner in. */
export function loginUrl(baseUrl: string): string {
  return `${origin(baseUrl)}/login?callbackUrl=${encodeURIComponent("/")}`;
}

/**
 * Asks Kairen whether its session cookie is valid. Auth.js answers 200 with
 * `null` (or `{}`) when signed out and `{ user, expires }` when signed in; a
 * network failure, any other status or any other body throws.
 */
export async function checkSession(baseUrl: string, fetch: Fetch): Promise<SessionStatus> {
  let response: Response;
  try {
    response = await fetch(sessionUrl(baseUrl), {
      credentials: "include",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
  } catch {
    throw new SessionCheckError(`Kairen could not be reached at ${baseUrl}.`);
  }
  if (response.status !== 200) throw new SessionCheckError(`Kairen answered ${response.status} to the session check.`);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new SessionCheckError("Kairen's session check did not return JSON.");
  }
  if (body === null) return "signed-out";
  if (typeof body !== "object" || Array.isArray(body)) throw new SessionCheckError("Kairen's session check returned an unexpected body.");
  const session = body as { user?: unknown };
  if (session.user === undefined) {
    if (Object.keys(session).length === 0) return "signed-out";
    throw new SessionCheckError("Kairen's session check returned an unexpected body.");
  }
  if (session.user && typeof session.user === "object") return "signed-in";
  throw new SessionCheckError("Kairen's session check returned an unexpected body.");
}

type ChromeEvent<T extends (...args: never[]) => void> = { addListener(callback: T): void; removeListener(callback: T): void };

/** The part of chrome.tabs the login flow uses. */
export type LoginTabs = {
  create(properties: { url: string; active: boolean }): Promise<{ id?: number }>;
  remove(tabId: number): Promise<void>;
  onUpdated: ChromeEvent<(tabId: number, changeInfo: { status?: string; url?: string }) => void>;
  onRemoved: ChromeEvent<(tabId: number) => void>;
};

export type LoginOutcome = "signed-in" | "closed";

/**
 * Opens Kairen's login in a normal tab and watches it: each time the tab
 * finishes loading a page (or polling ticks), the session is checked; once it
 * is signed in, the tab is closed and the promise resolves "signed-in". If the
 * owner closes the tab first, it resolves "closed". A failed check while
 * watching is ignored: the next page load checks again.
 */
export function openLoginTab(
  baseUrl: string,
  deps: { tabs: LoginTabs; check: () => Promise<SessionStatus>; pollMs?: number },
): { done: Promise<LoginOutcome>; cancel(): void } {
  const { tabs, check } = deps;
  let tabId: number | undefined;
  let finished = false;
  let checking = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let resolve!: (outcome: LoginOutcome) => void;
  let reject!: (error: unknown) => void;
  const done = new Promise<LoginOutcome>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  const stop = () => {
    finished = true;
    tabs.onUpdated.removeListener(onUpdated);
    tabs.onRemoved.removeListener(onRemoved);
    if (timer !== undefined) clearInterval(timer);
  };

  const probe = async () => {
    if (finished || checking || tabId === undefined) return;
    checking = true;
    let status: SessionStatus | undefined;
    try {
      status = await check();
    } catch {
      // Not decisive while the owner is still signing in.
    }
    checking = false;
    if (finished || status !== "signed-in") return;
    const id = tabId;
    stop();
    try {
      await tabs.remove(id);
    } catch {
      // Already closed by the owner.
    }
    resolve("signed-in");
  };

  function onUpdated(id: number, changeInfo: { status?: string; url?: string }) {
    if (id === tabId && changeInfo.status === "complete") void probe();
  }

  function onRemoved(id: number) {
    if (id !== tabId || finished) return;
    stop();
    resolve("closed");
  }

  tabs.onUpdated.addListener(onUpdated);
  tabs.onRemoved.addListener(onRemoved);
  tabs.create({ url: loginUrl(baseUrl), active: true }).then(
    (tab) => {
      if (finished) return;
      if (tab.id === undefined) {
        stop();
        reject(new SessionCheckError("The login tab could not be opened."));
        return;
      }
      tabId = tab.id;
      if (deps.pollMs) timer = setInterval(() => void probe(), deps.pollMs);
    },
    (error: unknown) => {
      stop();
      reject(error);
    },
  );

  return {
    done,
    cancel() {
      if (!finished) stop();
    },
  };
}
