"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const tab_context_js_1 = require("./tab-context.js");
const TAB = {
    url: "https://filmlab.example/pricing?plan=pro",
    title: "Filmlab — Pricing",
    project: "filmlab",
    selector: "#plans > li:nth-of-type(2)",
};
const SCREENSHOT = { url: "https://store.public.blob.vercel-storage.com/missions/screenshot-x.jpg", name: "screenshot.jpg" };
(0, node_test_1.test)("Veqi reads the question with the tab's URL, title, picked element and project", () => {
    const question = (0, tab_context_js_1.withContext)("  Le bouton est coupé  ", TAB);
    strict_1.default.ok(question.startsWith("Le bouton est coupé\n\n"));
    for (const part of [TAB.url, TAB.title, TAB.selector, "filmlab"])
        strict_1.default.ok(question.includes(part), `missing ${part}`);
    const bare = (0, tab_context_js_1.contextNote)({ url: "https://filmlab.example/", title: "" });
    strict_1.default.ok(!bare.includes("Élément"), "no element line without a pick");
    strict_1.default.ok(!bare.includes("Projet Kairen"), "no project line without a mapping");
});
(0, node_test_1.test)("the mission payload goes to the tab's project and its text contains the page URL", () => {
    const payload = (0, tab_context_js_1.missionPayload)({ title: "Fix the cut-off plan button", request: "The second plan's button is cut off on mobile." }, TAB);
    strict_1.default.equal(payload.project, "filmlab");
    strict_1.default.deepEqual(payload.attachments, []);
    strict_1.default.ok(payload.request.startsWith("Fix the cut-off plan button\n\nThe second plan's button is cut off on mobile."));
    for (const part of [TAB.url, TAB.title, TAB.selector])
        strict_1.default.ok(payload.request.includes(part), `request lacks ${part}`);
    strict_1.default.ok(!payload.request.includes("screenshot"), "no screenshot line without one");
});
(0, node_test_1.test)("the page URL is not repeated when Veqi already wrote it, and a screenshot is attached and mentioned", () => {
    const payload = (0, tab_context_js_1.missionPayload)({ title: "Fix it", request: `Fix it: the button on ${TAB.url} is cut off.` }, TAB, [SCREENSHOT]);
    strict_1.default.equal(payload.request.split(TAB.url).length - 1, 1);
    strict_1.default.deepEqual(payload.attachments, [SCREENSHOT]);
    strict_1.default.match(payload.request, /attached screenshot/);
});
(0, node_test_1.test)("Veqi's mission draft is read from its prepare_mission card or its propose_create_mission write card", () => {
    strict_1.default.deepEqual((0, tab_context_js_1.missionDraftOf)({ kind: "mission", title: "Fix it", request: "The button is cut off." }), { title: "Fix it", request: "The button is cut off." });
    const write = { kind: "write", card: { action: "create_mission", title: "Fix it", fields: { request: "Fix it\n\nThe button is cut off." } } };
    const draft = (0, tab_context_js_1.missionDraftOf)(write);
    strict_1.default.deepEqual(draft, { title: "Fix it", request: "Fix it\n\nThe button is cut off." });
    strict_1.default.ok((0, tab_context_js_1.missionPayload)(draft, TAB).request.startsWith("Fix it\n\nThe button is cut off.\n\nPage: "), "the title is not repeated");
    strict_1.default.equal((0, tab_context_js_1.missionDraftOf)({ kind: "write", card: { action: "create_exploration", fields: { question: "Why?" } } }), undefined);
    strict_1.default.equal((0, tab_context_js_1.missionDraftOf)({ kind: "exploration" }), undefined);
});
(0, node_test_1.test)("no mission payload for a page whose domain is mapped to no project", () => {
    strict_1.default.throws(() => (0, tab_context_js_1.missionPayload)({ title: "x", request: "y" }, { url: "https://example.com/", title: "Example" }), /example\.com/);
});
(0, node_test_1.test)("an instruction carries the owner's words, then the page", () => {
    const text = (0, tab_context_js_1.instructionText)("  Use the brand blue  ", TAB, true);
    strict_1.default.ok(text.startsWith("Use the brand blue\n\n"));
    strict_1.default.ok(text.includes(TAB.url) && text.includes(TAB.selector));
    strict_1.default.match(text, /attached screenshot/);
});
(0, node_test_1.test)("adding an instruction to a mission is read from the utterance, in French or English", () => {
    strict_1.default.deepEqual((0, tab_context_js_1.voiceIntent)("Ajoute une instruction à la mission 12 : utilise le bleu de la marque", false), {
        kind: "instruction",
        number: 12,
        instruction: "utilise le bleu de la marque",
        screenshot: false,
    });
    strict_1.default.deepEqual((0, tab_context_js_1.voiceIntent)("ajouter l'instruction à la mission numéro 7, que le bouton soit plus grand", true), { kind: "instruction", number: 7, instruction: "le bouton soit plus grand", screenshot: false });
    strict_1.default.deepEqual((0, tab_context_js_1.voiceIntent)("Add an instruction to mission #3: keep the footer, with a screenshot", false), { kind: "instruction", number: 3, instruction: "keep the footer, with a screenshot", screenshot: true });
    strict_1.default.deepEqual((0, tab_context_js_1.voiceIntent)("Ajoute une instruction à la mission 4", false), { kind: "instruction", number: 4, instruction: "", screenshot: false });
});
(0, node_test_1.test)("asking to create a mission, confirming a draft, and anything else", () => {
    strict_1.default.deepEqual((0, tab_context_js_1.voiceIntent)("Crée une mission pour corriger ce bouton, avec une capture", false), { kind: "ask", create: true, screenshot: true });
    strict_1.default.deepEqual((0, tab_context_js_1.voiceIntent)("Create a mission to fix the hero", false), { kind: "ask", create: true, screenshot: false });
    strict_1.default.deepEqual((0, tab_context_js_1.voiceIntent)("Qu'est-ce qui cloche sur cette page ?", false), { kind: "ask", create: false, screenshot: false });
    strict_1.default.deepEqual((0, tab_context_js_1.voiceIntent)("Oui, crée-la", true), { kind: "confirm", screenshot: false });
    strict_1.default.deepEqual((0, tab_context_js_1.voiceIntent)("OK", true), { kind: "confirm", screenshot: false });
    strict_1.default.equal((0, tab_context_js_1.voiceIntent)("Oui, crée-la", false).kind, "ask", "nothing to confirm without a draft");
    strict_1.default.equal((0, tab_context_js_1.voiceIntent)("ouvrir la page des missions", true).kind, "ask");
});
