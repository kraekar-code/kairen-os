import assert from "node:assert/strict";
import { test } from "node:test";
import { contextNote, instructionText, missionDraftOf, missionPayload, voiceIntent, withContext, type TabContext } from "./tab-context.js";

const TAB: TabContext = {
  url: "https://filmlab.example/pricing?plan=pro",
  title: "Filmlab — Pricing",
  project: "filmlab",
  selector: "#plans > li:nth-of-type(2)",
};

const SCREENSHOT = { url: "https://store.public.blob.vercel-storage.com/missions/screenshot-x.jpg", name: "screenshot.jpg" };

test("Veqi reads the question with the tab's URL, title, picked element and project", () => {
  const question = withContext("  Le bouton est coupé  ", TAB);
  assert.ok(question.startsWith("Le bouton est coupé\n\n"));
  for (const part of [TAB.url, TAB.title, TAB.selector!, "filmlab"]) assert.ok(question.includes(part), `missing ${part}`);
  const bare = contextNote({ url: "https://filmlab.example/", title: "" });
  assert.ok(!bare.includes("Élément"), "no element line without a pick");
  assert.ok(!bare.includes("Projet Kairen"), "no project line without a mapping");
});

test("the mission payload goes to the tab's project and its text contains the page URL", () => {
  const payload = missionPayload({ title: "Fix the cut-off plan button", request: "The second plan's button is cut off on mobile." }, TAB);
  assert.equal(payload.project, "filmlab");
  assert.deepEqual(payload.attachments, []);
  assert.ok(payload.request.startsWith("Fix the cut-off plan button\n\nThe second plan's button is cut off on mobile."));
  for (const part of [TAB.url, TAB.title, TAB.selector!]) assert.ok(payload.request.includes(part), `request lacks ${part}`);
  assert.ok(!payload.request.includes("screenshot"), "no screenshot line without one");
});

test("the page URL is not repeated when Veqi already wrote it, and a screenshot is attached and mentioned", () => {
  const payload = missionPayload({ title: "Fix it", request: `Fix it: the button on ${TAB.url} is cut off.` }, TAB, [SCREENSHOT]);
  assert.equal(payload.request.split(TAB.url).length - 1, 1);
  assert.deepEqual(payload.attachments, [SCREENSHOT]);
  assert.match(payload.request, /attached screenshot/);
});

test("Veqi's mission draft is read from its prepare_mission card or its propose_create_mission write card", () => {
  assert.deepEqual(missionDraftOf({ kind: "mission", title: "Fix it", request: "The button is cut off." }), { title: "Fix it", request: "The button is cut off." });
  const write = { kind: "write", card: { action: "create_mission", title: "Fix it", fields: { request: "Fix it\n\nThe button is cut off." } } };
  const draft = missionDraftOf(write);
  assert.deepEqual(draft, { title: "Fix it", request: "Fix it\n\nThe button is cut off." });
  assert.ok(missionPayload(draft!, TAB).request.startsWith("Fix it\n\nThe button is cut off.\n\nPage: "), "the title is not repeated");
  assert.equal(missionDraftOf({ kind: "write", card: { action: "create_exploration", fields: { question: "Why?" } } }), undefined);
  assert.equal(missionDraftOf({ kind: "exploration" }), undefined);
});

test("no mission payload for a page whose domain is mapped to no project", () => {
  assert.throws(() => missionPayload({ title: "x", request: "y" }, { url: "https://example.com/", title: "Example" }), /example\.com/);
});

test("an instruction carries the owner's words, then the page", () => {
  const text = instructionText("  Use the brand blue  ", TAB, true);
  assert.ok(text.startsWith("Use the brand blue\n\n"));
  assert.ok(text.includes(TAB.url) && text.includes(TAB.selector!));
  assert.match(text, /attached screenshot/);
});

test("adding an instruction to a mission is read from the utterance, in French or English", () => {
  assert.deepEqual(voiceIntent("Ajoute une instruction à la mission 12 : utilise le bleu de la marque", false), {
    kind: "instruction",
    number: 12,
    instruction: "utilise le bleu de la marque",
    screenshot: false,
  });
  assert.deepEqual(voiceIntent("ajouter l'instruction à la mission numéro 7, que le bouton soit plus grand", true), { kind: "instruction", number: 7, instruction: "le bouton soit plus grand", screenshot: false });
  assert.deepEqual(voiceIntent("Add an instruction to mission #3: keep the footer, with a screenshot", false), { kind: "instruction", number: 3, instruction: "keep the footer, with a screenshot", screenshot: true });
  assert.deepEqual(voiceIntent("Ajoute une instruction à la mission 4", false), { kind: "instruction", number: 4, instruction: "", screenshot: false });
});

test("asking to create a mission, confirming a draft, and anything else", () => {
  assert.deepEqual(voiceIntent("Crée une mission pour corriger ce bouton, avec une capture", false), { kind: "ask", create: true, screenshot: true });
  assert.deepEqual(voiceIntent("Create a mission to fix the hero", false), { kind: "ask", create: true, screenshot: false });
  assert.deepEqual(voiceIntent("Qu'est-ce qui cloche sur cette page ?", false), { kind: "ask", create: false, screenshot: false });
  assert.deepEqual(voiceIntent("Oui, crée-la", true), { kind: "confirm", screenshot: false });
  assert.deepEqual(voiceIntent("OK", true), { kind: "confirm", screenshot: false });
  assert.equal(voiceIntent("Oui, crée-la", false).kind, "ask", "nothing to confirm without a draft");
  assert.equal(voiceIntent("ouvrir la page des missions", true).kind, "ask");
});
