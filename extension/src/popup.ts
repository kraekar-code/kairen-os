// Comment mode's popup: the project preselected from the tab's domain, the
// project's missions, "Pick an element" (the popup closes while the owner
// clicks; the background reopens it, or badges the icon, once the screenshot
// is taken), then the remark sent as a new mission or as an instruction.
// Calls go with the Kairen session, KAIREN_API_TOKEN from the options being
// the fallback without one. A missing URL, no session and no token (the
// popup then offers "Se connecter à Kairen"), or a token Kairen rejects, is
// shown here and stops everything else: nothing is sent.
import {
  acceptsInstruction,
  errorMessage,
  KairenError,
  listMissions,
  projectForHost,
  projectsOf,
  requireConfigured,
  resolveAuth,
  sendComment,
  type Auth,
  type MissionSummary,
  type PickedElement,
  type Target,
} from "./kairen.js";
import { clearPending, loadPending } from "./pending.js";
import { loadSettings, type Settings } from "./settings.js";

const messages = document.getElementById("messages") as HTMLElement;
const panelButton = document.getElementById("open-panel") as HTMLButtonElement;
const loginRow = document.getElementById("login-row") as HTMLElement;
const loginButton = document.getElementById("login") as HTMLButtonElement;
const optionsRow = document.getElementById("open-options-row") as HTMLElement;
const optionsButton = document.getElementById("open-options") as HTMLButtonElement;
const form = document.getElementById("comment-form") as HTMLFormElement;
const projectSelect = document.getElementById("project") as HTMLSelectElement;
const targetSelect = document.getElementById("target") as HTMLSelectElement;
const pickSection = document.getElementById("pick-section") as HTMLElement;
const pickButton = document.getElementById("pick") as HTMLButtonElement;
const pickedSection = document.getElementById("picked-section") as HTMLElement;
const pickedUrl = document.getElementById("picked-url") as HTMLElement;
const pickedSelector = document.getElementById("picked-selector") as HTMLElement;
const pickedScreenshot = document.getElementById("picked-screenshot") as HTMLImageElement;
const remarkInput = document.getElementById("remark") as HTMLTextAreaElement;
const sendButton = document.getElementById("send") as HTMLButtonElement;
const repickButton = document.getElementById("repick") as HTMLButtonElement;

const request = globalThis.fetch.bind(globalThis);

let settings: Settings | undefined;
let auth: Auth | undefined;
let tabId: number | undefined;
let picked: PickedElement | undefined;
let missions: MissionSummary[] = [];
/** Set once the settings or the token are refused: nothing more is sent from this popup. */
let stopped = false;

function show(lines: string[], kind: "error" | "success" | "info", link?: { href: string; text: string }): void {
  const paragraphs = lines.map((line) => {
    const p = document.createElement("p");
    p.textContent = line;
    return p;
  });
  if (link) {
    const a = document.createElement("a");
    a.href = link.href;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = link.text;
    const p = document.createElement("p");
    p.append(a);
    paragraphs.push(p);
  }
  messages.replaceChildren(...paragraphs);
  messages.setAttribute("role", kind === "error" ? "alert" : "status");
}

function fail(error: unknown): void {
  show([errorMessage(error)], "error");
  if (error instanceof KairenError && (error.kind === "missing-url" || error.kind === "signed-out" || error.kind === "unauthorized")) {
    stopped = true;
    if (error.kind === "signed-out") loginRow.hidden = false;
    else optionsRow.hidden = false;
    for (const control of [projectSelect, targetSelect, pickButton, sendButton, repickButton, remarkInput]) control.disabled = true;
  }
}

function renderPicked(): void {
  pickSection.hidden = !!picked;
  pickedSection.hidden = !picked;
  if (!picked) return;
  pickedUrl.textContent = picked.url;
  pickedSelector.textContent = picked.selector;
  if (picked.screenshot) pickedScreenshot.src = picked.screenshot;
  pickedScreenshot.hidden = !picked.screenshot;
  if (!picked.screenshot) show(["The screenshot of the tab could not be taken: pick the element again."], "error");
  sendButton.disabled = stopped || !picked.screenshot;
  remarkInput.focus();
}

async function loadMissions(): Promise<void> {
  targetSelect.replaceChildren(new Option("New mission", "new"));
  missions = [];
  const project = projectSelect.value;
  if (!settings || !auth || !project || stopped) return;
  try {
    missions = await listMissions(settings, auth, project, request);
  } catch (error) {
    fail(error);
    return;
  }
  for (const mission of missions) {
    const open = acceptsInstruction(mission);
    const option = new Option(`#${mission.number} ${mission.title} (${open ? "waiting for an instruction" : mission.status})`, mission.id);
    option.disabled = !open;
    targetSelect.append(option);
  }
}

async function startPick(): Promise<void> {
  if (tabId === undefined || stopped) return;
  try {
    await clearPending(chrome.storage.session, tabId);
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    window.close();
  } catch {
    show(["This page cannot be commented on: the browser does not let extensions into its own pages or the extension store."], "error");
  }
}

async function send(): Promise<void> {
  if (!settings || !auth || !picked || stopped || tabId === undefined) return;
  const mission = missions.find((m) => m.id === targetSelect.value);
  const target: Target = mission ? { kind: "instruction", mission } : { kind: "new" };
  sendButton.disabled = true;
  show(["Sending…"], "info");
  try {
    const result = await sendComment(settings, auth, { project: projectSelect.value, target, remark: remarkInput.value, picked }, request);
    await clearPending(chrome.storage.session, tabId);
    await chrome.action.setBadgeText({ tabId, text: "" });
    picked = undefined;
    remarkInput.value = "";
    renderPicked();
    if (result.kind === "mission") show([`Mission #${result.number} created.`], "success", { href: result.href, text: "Open it in Kairen" });
    else if (result.kind === "instruction") show([`Instruction added to mission #${result.number}.`], "success", { href: result.href, text: "Open it in Kairen" });
    else show([result.message], "success", { href: result.href, text: "Open the releases" });
  } catch (error) {
    fail(error);
    if (!stopped) sendButton.disabled = false;
  }
}

async function init(): Promise<void> {
  settings = await loadSettings(chrome.storage.local);
  try {
    requireConfigured(settings);
    auth = await resolveAuth(settings, request);
  } catch (error) {
    fail(error);
    return;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  let hostname = "";
  try {
    hostname = new URL(tab?.url ?? "").hostname;
  } catch {
    // Not a web page: no project to preselect.
  }

  const preselected = projectForHost(hostname, settings.mappings);
  const projects = projectsOf(settings.mappings);
  projectSelect.replaceChildren(...(preselected ? [] : [new Option("Choose a project", "")]), ...projects.map((p) => new Option(p, p)));
  projectSelect.value = preselected ?? "";
  if (!preselected) show([`No project is mapped to ${hostname || "this page"} in the options: choose one.`], "info");
  form.hidden = false;

  picked = tabId === undefined ? undefined : await loadPending(chrome.storage.session, tabId);
  if (picked && tabId !== undefined) await chrome.action.setBadgeText({ tabId, text: "" });
  renderPicked();
  await loadMissions();
}

// The side panel (Kairen login, then Veqi): opened from here, the click being
// the user gesture sidePanel.open requires, so the window is known beforehand.
let windowId: number | undefined;
void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  windowId = tab?.windowId;
});
function openPanel(): void {
  if (windowId === undefined) return;
  void chrome.sidePanel.open({ windowId }).then(() => window.close(), fail);
}
panelButton.addEventListener("click", openPanel);
// Signed out with no token: the side panel holds the Kairen login.
loginButton.addEventListener("click", openPanel);

optionsButton.addEventListener("click", () => void chrome.runtime.openOptionsPage());
projectSelect.addEventListener("change", () => void loadMissions());
pickButton.addEventListener("click", () => void startPick());
repickButton.addEventListener("click", () => void startPick());
form.addEventListener("submit", (event) => {
  event.preventDefault();
  void send();
});

void init().catch(fail);
