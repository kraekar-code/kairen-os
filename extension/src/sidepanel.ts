// The side panel page: wires panel.ts's state machine to the DOM. Signed out
// shows the sign-in screen alone; once the Kairen session is detected (at open,
// or after the login tab reports one, with no reload) the sign-in screen is
// swapped for Veqi's voice, mounted from voice.js. Every open of the panel (and
// every time it becomes visible again) checks the session afresh, so a logout
// in any tab shows the sign-in screen on the next open.
import { createPanel, type View } from "./panel.js";
import { checkSession, openLoginTab } from "./session.js";
import { isMicReady, MIC_GRANTED_KEY, queryMicPermission } from "./mic.js";
import { loadSettings } from "./settings.js";
import { loadMountVoice } from "./voice-mount.js";
import { voiceTools } from "./voice-tools.js";
import { mountVeqiChat } from "./veqi-chat.js";

const sections: Record<View, HTMLElement> = {
  loading: document.getElementById("state-loading") as HTMLElement,
  "signed-out": document.getElementById("state-signed-out") as HTMLElement,
  "signed-in": document.getElementById("state-signed-in") as HTMLElement,
  error: document.getElementById("state-error") as HTMLElement,
};
const loginButton = document.getElementById("login") as HTMLButtonElement;
const loginLabel = document.getElementById("login-label") as HTMLElement;
const loginWorking = document.getElementById("login-working") as HTMLElement;
const retryButton = document.getElementById("retry") as HTMLButtonElement;
const errorDetail = document.getElementById("error-detail") as HTMLElement;
const optionsButton = document.getElementById("open-options") as HTMLButtonElement;
const voiceDock = document.getElementById("voice-dock") as HTMLElement;
const micGate = document.getElementById("mic-gate") as HTMLElement;
const openMicButton = document.getElementById("open-mic") as HTMLButtonElement;

const LOGIN_LABEL = "Se connecter à Kairen";
const WAITING_LABEL = "Connexion en cours…";
/** Fallback to the tab's page loads, in case the session lands without one. */
const LOGIN_POLL_MS = 2000;

const request = globalThis.fetch.bind(globalThis);

let baseUrl = "";
let unmountVoice: (() => void) | undefined;
let signedIn = false;
let micTabOpened = false;
/** Bumped on every mount/unmount: a voice bundle that loads late never mounts into a view already left. */
let voiceGeneration = 0;

/** Opens the extension's microphone onboarding page in a normal tab. */
function openMicTab(): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL("mic.html"), active: true });
}

/**
 * Starts Veqi's voice when the microphone is authorized; otherwise opens the
 * onboarding tab (once per panel open) and waits for the stored flag to flip.
 */
function mountVoice(): void {
  if (unmountVoice) return;
  const mine = ++voiceGeneration;
  unmountVoice = () => undefined;
  isMicReady(chrome.storage.local, queryMicPermission).then(
    (ready) => {
      if (mine !== voiceGeneration) return;
      if (ready) {
        micGate.hidden = true;
        startVoice(mine);
        return;
      }
      micGate.hidden = false;
      unmountVoice = undefined;
      if (!micTabOpened) {
        micTabOpened = true;
        openMicTab();
      }
    },
    () => {
      if (mine === voiceGeneration) unmountVoice = undefined;
    },
  );
}

function startVoice(mine: number): void {
  loadMountVoice().then(
    (mount) => {
      if (mine !== voiceGeneration) return;
      unmountVoice = mount(voiceDock, { baseUrl, tools: voiceTools });
    },
    () => {
      // The bundle could not load: the dock stays empty rather than sending the owner back to sign in.
      if (mine === voiceGeneration) unmountVoice = undefined;
    },
  );
}

function leaveVoice(): void {
  signedIn = false;
  micGate.hidden = true;
  voiceGeneration += 1;
  unmountVoice?.();
  unmountVoice = undefined;
}

const panel = createPanel({
  loadBaseUrl: async () => {
    baseUrl = (await loadSettings(chrome.storage.local)).baseUrl.trim();
    return baseUrl;
  },
  check: (url) => checkSession(url, request),
  openLogin: (url) => openLoginTab(url, { tabs: chrome.tabs, check: () => checkSession(url, request), pollMs: LOGIN_POLL_MS }),
  view: {
    render(view) {
      for (const [name, section] of Object.entries(sections)) section.hidden = name !== view;
      if (view === "signed-in") {
        signedIn = true;
        mountVoice();
      } else leaveVoice();
    },
    setWaiting(waiting) {
      loginButton.disabled = waiting;
      loginWorking.hidden = !waiting;
      loginLabel.textContent = waiting ? WAITING_LABEL : LOGIN_LABEL;
    },
    showError(detail, needsOptions) {
      errorDetail.textContent = detail;
      optionsButton.hidden = !needsOptions;
      retryButton.hidden = needsOptions;
    },
  },
});

loginButton.addEventListener("click", () => panel.startLogin());
retryButton.addEventListener("click", () => void panel.refresh());
optionsButton.addEventListener("click", () => void chrome.runtime.openOptionsPage());

openMicButton.addEventListener("click", openMicTab);
// The onboarding tab stores the grant: the voice starts here without a reload.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && MIC_GRANTED_KEY in changes && signedIn) mountVoice();
});

document.addEventListener("visibilitychange", () => {
  // Reopened: never keep the previous open's state. A login in progress keeps watching.
  if (document.visibilityState === "visible") panel.reopened();
});

// Veqi's text chat, with its own device token (veqi.ts), beside the voice.
mountVeqiChat(() => baseUrl);

void panel.refresh();
