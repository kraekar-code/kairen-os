// What Veqi's voice can do from the side panel: read the current tab's context
// (URL, title, its mapped project, the element picked in Comment mode), take a
// screenshot when asked, and create a mission or add an instruction to one in
// that project through the Kairen API, with the session (KAIREN_API_TOKEN as
// the fallback, kairen.ts's chooseAuth).
import { addInstruction, createMission, KairenError, listMissions, projectForHost, resolveAuth, uploadScreenshot } from "./kairen.js";
import { loadPending } from "./pending.js";
import { loadSettings } from "./settings.js";
import { hostOf, instructionText, missionPayload } from "./tab-context.js";
const request = globalThis.fetch.bind(globalThis);
async function activeTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
}
async function tabContext() {
    const [tab, settings] = await Promise.all([activeTab(), loadSettings(chrome.storage.local)]);
    const url = tab?.url ?? "";
    const context = { url, title: tab?.title ?? "" };
    const project = projectForHost(hostOf(url), settings.mappings);
    if (project)
        context.project = project;
    const picked = tab?.id === undefined ? undefined : await loadPending(chrome.storage.session, tab.id);
    // A pick made on another page of the tab no longer describes it.
    if (picked && picked.url === url) {
        context.selector = picked.selector;
        if (picked.screenshot)
            context.screenshot = picked.screenshot;
    }
    return context;
}
/** The pick's screenshot when there is one, else the visible tab, captured now. */
async function screenshotOf(context) {
    if (context.screenshot)
        return context.screenshot;
    const tab = await activeTab();
    if (!tab)
        throw new KairenError("invalid", "Aucun onglet à capturer.");
    return chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 80 });
}
async function ready() {
    const settings = await loadSettings(chrome.storage.local);
    return { settings, auth: await resolveAuth(settings, request) };
}
async function attach(withScreenshot, context, upload) {
    return withScreenshot ? [await upload(await screenshotOf(context))] : [];
}
export const voiceTools = {
    tabContext,
    async createMission(draft, context, withScreenshot) {
        const { settings, auth } = await ready();
        // Checked before the screenshot goes out: nothing is uploaded for a page with no project.
        missionPayload(draft, context);
        const attachments = await attach(withScreenshot, context, (shot) => uploadScreenshot(settings, auth, shot, request));
        return createMission(settings, auth, missionPayload(draft, context, attachments), request);
    },
    async addInstruction(number, instruction, context, withScreenshot) {
        if (!context.project)
            throw new KairenError("invalid", `Aucun projet Kairen n'est associé à ${hostOf(context.url) || "cette page"} dans les options.`);
        const { settings, auth } = await ready();
        const mission = (await listMissions(settings, auth, context.project, request)).find((m) => m.number === number);
        if (!mission)
            throw new KairenError("invalid", `La mission #${number} n'existe pas dans le projet ${context.project}.`);
        const [attachment] = await attach(withScreenshot, context, (shot) => uploadScreenshot(settings, auth, shot, request));
        return addInstruction(settings, auth, { project: context.project, mission, instruction: instructionText(instruction, context, !!attachment), ...(attachment ? { attachment } : {}) }, request);
    },
};
