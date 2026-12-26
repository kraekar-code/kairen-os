"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.missionDraftOf = missionDraftOf;
exports.contextNote = contextNote;
exports.withContext = withContext;
exports.missionPayload = missionPayload;
exports.instructionText = instructionText;
exports.voiceIntent = voiceIntent;
exports.hostOf = hostOf;
/** The mission Veqi drafted: its prepare_mission card, or its propose_create_mission write card. */
function missionDraftOf(frame) {
    const proposal = frame;
    if (proposal.kind === "mission" && proposal.request)
        return { title: proposal.title ?? "", request: proposal.request };
    const card = proposal.card;
    if (proposal.kind === "write" && card?.action === "create_mission" && card.fields?.request)
        return { title: card.title ?? "", request: card.fields.request };
    return undefined;
}
// A whole word, accents included (`\b` treats "é" as a boundary).
const word = (source) => `(?<![\\p{L}\\d])(?:${source})(?![\\p{L}\\d])`;
const INSTRUCTION_RE = new RegExp(`${word("ajoute[rz]?|rajoute[rz]?|add")}.*?${word("instructions?")}.*?${word("mission")}\\s*(?:n°|no\\.?|numéro|number)?\\s*#?\\s*(\\d+)\\s*[:,.;—-]?\\s*(?:${word("que|that|saying")})?\\s*(.*)$`, "isu");
const CREATE_RE = new RegExp(`${word("cré(?:e|er|ez|es)|create|ouvre|ouvrir|open|nouvelle|new")}.*${word("missions?")}`, "isu");
const CONFIRM_RE = new RegExp(`^\\s*(?:${word("oui|yes|ok|okay|d'accord|vas-y|go|confirme[rz]?|confirm|valide[rz]?")}|${word("cré(?:e|er|ez)[- ]la|create it|fais-le|do it")})`, "iu");
const SCREENSHOT_RE = new RegExp(word("captures?|screenshots?|copie d'écran|capture d'écran"), "iu");
/** The note Veqi reads after the owner's question: where the owner is. */
function contextNote(context) {
    const lines = [`Page: ${context.url}`, `Titre de la page : ${context.title || "(sans titre)"}`];
    if (context.selector)
        lines.push(`Élément sélectionné (mode Commenter, sélecteur CSS) : \`${context.selector}\``);
    if (context.project)
        lines.push(`Projet Kairen associé au domaine : ${context.project}`);
    return `[Contexte de l'onglet courant, envoyé par l'extension Kairen]\n${lines.join("\n")}\nSi je demande de créer une mission, inclus l'URL de la page dans sa demande.`;
}
/** The owner's question as Veqi receives it: the question, then the tab's context. */
function withContext(question, context) {
    return `${question.trim()}\n\n${contextNote(context)}`;
}
/** Where the remark or the instruction was made, appended to the text Kairen keeps. */
function pageLines(context, text, attached) {
    const lines = [];
    if (!text.includes(context.url))
        lines.push(`Page: ${context.url}`);
    if (context.title && !text.includes(context.title))
        lines.push(`Page title: ${context.title}`);
    if (context.selector && !text.includes(context.selector))
        lines.push(`Element (CSS selector): \`${context.selector}\``);
    if (attached)
        lines.push("The attached screenshot shows the visible tab.");
    return lines.length > 0 ? `\n\n${lines.join("\n")}` : "";
}
/** `POST /api/missions`'s body from Veqi's draft and the tab: the text always carries the page URL. */
function missionPayload(draft, context, attachments = []) {
    if (!context.project)
        throw new Error(`No Kairen project is mapped to ${hostOf(context.url) || "this page"} in the options.`);
    const title = draft.title.trim();
    const request = draft.request.trim();
    const body = title && !request.startsWith(title) ? `${title}\n\n${request}` : request || title;
    return { project: context.project, request: `${body}${pageLines(context, body, attachments.length > 0)}`, attachments };
}
/** The instruction Kairen keeps on the mission: the owner's words, then where they were said. */
function instructionText(instruction, context, attached = false) {
    const text = instruction.trim();
    return `${text}${pageLines(context, text, attached)}`;
}
/** What an utterance asks for; `drafting` is true while a mission Veqi drafted waits for the owner's go. */
function voiceIntent(utterance, drafting) {
    const screenshot = SCREENSHOT_RE.test(utterance);
    const instruction = INSTRUCTION_RE.exec(utterance);
    if (instruction)
        return { kind: "instruction", number: Number(instruction[1]), instruction: instruction[2].trim(), screenshot };
    if (drafting && CONFIRM_RE.test(utterance))
        return { kind: "confirm", screenshot };
    return { kind: "ask", create: CREATE_RE.test(utterance), screenshot };
}
function hostOf(url) {
    try {
        return new URL(url).hostname;
    }
    catch {
        return "";
    }
}
