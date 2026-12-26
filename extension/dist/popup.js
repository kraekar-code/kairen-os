// Comment mode's popup: the project preselected from the tab's domain, the
// project's missions, "Pick an element" (the popup closes while the owner
// clicks; the background reopens it, or badges the icon, once the screenshot
// is taken), then the remark sent as a new mission or as an instruction.
// Calls go with the Kairen session, KAIREN_API_TOKEN from the options being
// the fallback without one. A missing URL, no session and no token (the
// popup then offers "Se connecter à Kairen"), or a token Kairen rejects, is
// shown here and stops everything else: nothing is sent.
import { acceptsInstruction, errorMessage, KairenError, listMissions, projectForHost, projectsOf, requireConfigured, resolveAuth, sendComment, } from "./kairen.js";
import { clearPending, loadPending } from "./pending.js";
import { loadSettings } from "./settings.js";
const messages = document.getElementById("messages");
const panelButton = document.getElementById("open-panel");
const loginRow = document.getElementById("login-row");
const loginButton = document.getElementById("login");
const optionsRow = document.getElementById("open-options-row");
const optionsButton = document.getElementById("open-options");
const form = document.getElementById("comment-form");
const projectSelect = document.getElementById("project");
const targetSelect = document.getElementById("target");
const pickSection = document.getElementById("pick-section");
const pickButton = document.getElementById("pick");
const pickedSection = document.getElementById("picked-section");
const pickedUrl = document.getElementById("picked-url");
const pickedSelector = document.getElementById("picked-selector");
const pickedScreenshot = document.getElementById("picked-screenshot");
const remarkInput = document.getElementById("remark");
const sendButton = document.getElementById("send");
const repickButton = document.getElementById("repick");
const request = globalThis.fetch.bind(globalThis);
let settings;
let auth;
let tabId;
let picked;
let missions = [];
/** Set once the settings or the token are refused: nothing more is sent from this popup. */
let stopped = false;
function show(lines, kind, link) {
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
function fail(error) {
    show([errorMessage(error)], "error");
    if (error instanceof KairenError && (error.kind === "missing-url" || error.kind === "signed-out" || error.kind === "unauthorized")) {
        stopped = true;
        if (error.kind === "signed-out")
            loginRow.hidden = false;
        else
            optionsRow.hidden = false;
        for (const control of [projectSelect, targetSelect, pickButton, sendButton, repickButton, remarkInput])
            control.disabled = true;
    }
}
function renderPicked() {
    pickSection.hidden = !!picked;
    pickedSection.hidden = !picked;
    if (!picked)
        return;
    pickedUrl.textContent = picked.url;
    pickedSelector.textContent = picked.selector;
    if (picked.screenshot)
        pickedScreenshot.src = picked.screenshot;
    pickedScreenshot.hidden = !picked.screenshot;
    if (!picked.screenshot)
        show(["The screenshot of the tab could not be taken: pick the element again."], "error");
    sendButton.disabled = stopped || !picked.screenshot;
    remarkInput.focus();
}
async function loadMissions() {
    targetSelect.replaceChildren(new Option("New mission", "new"));
    missions = [];
    const project = projectSelect.value;
    if (!settings || !auth || !project || stopped)
        return;
    try {
        missions = await listMissions(settings, auth, project, request);
    }
    catch (error) {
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
async function startPick() {
    if (tabId === undefined || stopped)
        return;
    try {
        await clearPending(chrome.storage.session, tabId);
        await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
        window.close();
    }
    catch {
        show(["This page cannot be commented on: the browser does not let extensions into its own pages or the extension store."], "error");
    }
}
async function send() {
    if (!settings || !auth || !picked || stopped || tabId === undefined)
        return;
    const mission = missions.find((m) => m.id === targetSelect.value);
    const target = mission ? { kind: "instruction", mission } : { kind: "new" };
    sendButton.disabled = true;
    show(["Sending…"], "info");
    try {
        const result = await sendComment(settings, auth, { project: projectSelect.value, target, remark: remarkInput.value, picked }, request);
        await clearPending(chrome.storage.session, tabId);
        await chrome.action.setBadgeText({ tabId, text: "" });
        picked = undefined;
        remarkInput.value = "";
        renderPicked();
        if (result.kind === "mission")
            show([`Mission #${result.number} created.`], "success", { href: result.href, text: "Open it in Kairen" });
        else if (result.kind === "instruction")
            show([`Instruction added to mission #${result.number}.`], "success", { href: result.href, text: "Open it in Kairen" });
        else
            show([result.message], "success", { href: result.href, text: "Open the releases" });
    }
    catch (error) {
        fail(error);
        if (!stopped)
            sendButton.disabled = false;
    }
}
async function init() {
    settings = await loadSettings(chrome.storage.local);
    try {
        requireConfigured(settings);
        auth = await resolveAuth(settings, request);
    }
    catch (error) {
        fail(error);
        return;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id;
    let hostname = "";
    try {
        hostname = new URL(tab?.url ?? "").hostname;
    }
    catch {
        // Not a web page: no project to preselect.
    }
    const preselected = projectForHost(hostname, settings.mappings);
    const projects = projectsOf(settings.mappings);
    projectSelect.replaceChildren(...(preselected ? [] : [new Option("Choose a project", "")]), ...projects.map((p) => new Option(p, p)));
    projectSelect.value = preselected ?? "";
    if (!preselected)
        show([`No project is mapped to ${hostname || "this page"} in the options: choose one.`], "info");
    form.hidden = false;
    picked = tabId === undefined ? undefined : await loadPending(chrome.storage.session, tabId);
    if (picked && tabId !== undefined)
        await chrome.action.setBadgeText({ tabId, text: "" });
    renderPicked();
    await loadMissions();
}
// The side panel (Kairen login, then Veqi): opened from here, the click being
// the user gesture sidePanel.open requires, so the window is known beforehand.
let windowId;
void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    windowId = tab?.windowId;
});
function openPanel() {
    if (windowId === undefined)
        return;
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
