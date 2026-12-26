import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { InstructionThreadItem } from "@/lib/control-plane/domain/instruction-thread";
import { INITIAL_PANEL_STATE, panelReducer, ProvideInstruction, sendBlocker, type PanelAction, type PanelState } from "./provide-instruction";

const NOW = Date.parse("2026-10-15T09:00:00.000Z");
const MB = 1024 * 1024;

const run = (...actions: PanelAction[]): PanelState => actions.reduce(panelReducer, INITIAL_PANEL_STATE);

const ITEMS: InstructionThreadItem[] = [
  { id: "e1", author: "owner", at: "2026-10-15T08:51:00.000Z", text: "Use the attached file as the favicon source.", attachment: { url: "https://x.public.blob.vercel-storage.com/missions/f.png", name: "favicon.png", contentType: "image/png", size: 3174 } },
  { id: "run-1", author: "developer", at: "2026-10-15T08:58:00.000Z", text: "Converted the favicon." },
];

test("the form shows a textarea, Attach a file and a disabled Send to Claude Code until an instruction is typed", () => {
  const html = renderToStaticMarkup(<ProvideInstruction missionId="m" decisionId="d1" items={[]} now={NOW} uploadsEnabled pullRequestNumber={214} />);
  assert.match(html, /Provide instruction/);
  assert.match(html, /<textarea[^>]*aria-label="Instruction for Claude Code"/);
  assert.match(html, /Attach a file/);
  assert.match(html, /One file · images or PDF, up to 25\.0 MB/);
  assert.match(html, /accept="\.png,\.jpg,\.jpeg,\.gif,\.webp,\.pdf"/);
  assert.match(html, /starts a new run from PR #214/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Send to Claude Code<\/button>/);
  assert.match(html, /No instruction sent for this block yet/);
});

test("the instruction can be dictated, with the microphone outside the field, left of Send to Claude Code", () => {
  const html = renderToStaticMarkup(<ProvideInstruction missionId="m" decisionId="d1" items={[]} now={NOW} uploadsEnabled pullRequestNumber={214} />);
  const fieldEnd = html.indexOf("</textarea>");
  const mic = html.indexOf('aria-label="Dictate your instruction"');
  const send = html.indexOf(">Send to Claude Code<");
  assert.ok(fieldEnd >= 0 && fieldEnd < mic && mic < send, "the microphone follows the field and precedes Send");
  assert.ok(mic > html.indexOf("starts a new run from"), "it sits in the submit row");
  assert.match(html, /role="status"[^>]*aria-live="polite"/, "the dictation state is reported under the field");
  assert.match(html, /0 \/ 4000/, "the counter still shows");
});

test("without an upload store the attach control is left out; without a decision only the thread shows", () => {
  assert.doesNotMatch(renderToStaticMarkup(<ProvideInstruction missionId="m" decisionId="d1" items={[]} now={NOW} uploadsEnabled={false} />), /Attach a file/);
  const thread = renderToStaticMarkup(<ProvideInstruction missionId="m" items={ITEMS} now={NOW} uploadsEnabled={false} />);
  assert.doesNotMatch(thread, /textarea|Send to Claude Code|Dictate/);
  assert.match(thread, /Comments/);
});

test("the thread lists each comment with its author and time: You, then Claude Code", () => {
  const html = renderToStaticMarkup(<ProvideInstruction missionId="m" decisionId="d1" items={ITEMS} now={NOW} uploadsEnabled />);
  const you = html.indexOf("Use the attached file as the favicon source.");
  const cc = html.indexOf("Converted the favicon.");
  assert.ok(you > 0 && cc > you, "oldest first");
  assert.match(html, /You <time dateTime="2026-10-15T08:51:00.000Z"[^>]*>· 9 min ago<\/time>/);
  assert.match(html, /Claude Code <time dateTime="2026-10-15T08:58:00.000Z"/);
  assert.match(html, /favicon\.png \(3 KB\)/);
  assert.match(html, />2<\/span>/, "the count");
});

test("Send is enabled once an instruction is typed, with or without a file", () => {
  assert.equal(sendBlocker(INITIAL_PANEL_STATE), "Write an instruction first");
  assert.equal(sendBlocker(run({ type: "type", text: "   \n " })), "Write an instruction first");
  assert.equal(sendBlocker(run({ type: "type", text: "Line one\nLine two" })), undefined, "a multi-line instruction, no file");
});

test("a file that is not an image or PDF, or larger than 25 MB, is refused inline and blocks Send until removed", () => {
  const typed: PanelAction = { type: "type", text: "Use it" };
  const text = run(typed, { type: "pick", file: { name: "notes.txt", size: 10, type: "text/plain" } });
  assert.equal(text.file?.error, "Images (PNG, JPEG, GIF, WebP) or PDF only");
  assert.ok(sendBlocker(text));
  assert.equal(sendBlocker(panelReducer(text, { type: "remove" })), undefined, "removing the file clears the error");

  const large = run(typed, { type: "pick", file: { name: "deck.pdf", size: 26 * MB, type: "application/pdf" } });
  assert.equal(large.file?.error, "Larger than 25.0 MB");
  assert.ok(sendBlocker(large));

  const html = renderToStaticMarkup(<ProvideInstruction missionId="m" decisionId="d1" items={[]} now={NOW} uploadsEnabled />);
  assert.doesNotMatch(html, /role="alert"/, "no error before a file is picked");
});

test("an accepted file previews its name, dimensions and size, and Send waits for its upload", () => {
  const picked = run({ type: "type", text: "Use it" }, { type: "pick", file: { name: "favicon.png", size: 3174, type: "image/png" }, previewUrl: "blob:local" }, { type: "measured", width: 64, height: 64 });
  assert.equal(picked.file?.error, undefined);
  assert.equal(picked.file?.previewUrl, "blob:local");
  assert.deepEqual([picked.file?.width, picked.file?.height], [64, 64]);
  assert.equal(sendBlocker(picked), "The file is still uploading");
  const uploaded = panelReducer(picked, { type: "uploaded", url: "https://x.public.blob.vercel-storage.com/missions/f.png" });
  assert.equal(sendBlocker(uploaded), undefined);
  assert.equal(sendBlocker(panelReducer(picked, { type: "upload_failed", error: "Upload failed" })), "Remove the file or pick another one");
  // Exactly 25 MB is accepted.
  assert.equal(run({ type: "pick", file: { name: "big.pdf", size: 25 * MB, type: "application/pdf" } }).file?.error, undefined);
});

test("sending resets the textarea and the file, and Send stays disabled until the form is reset", () => {
  const ready = run({ type: "type", text: "Use it" }, { type: "pick", file: { name: "f.png", size: 10, type: "image/png" } }, { type: "uploaded", url: "u" });
  const sending = panelReducer(ready, { type: "sending" });
  assert.equal(sendBlocker(sending), "Sending");
  const sent = panelReducer(sending, { type: "sent", message: "Sent to Claude Code" });
  assert.equal(sent.text, "");
  assert.equal(sent.file, undefined);
  assert.equal(sendBlocker(sent), "Sent");
  assert.equal(sendBlocker(panelReducer(sent, { type: "type", text: "More" })), "Sent", "typing again does not re-enable it");
  assert.equal(sendBlocker(panelReducer(panelReducer(sent, { type: "reset" }), { type: "type", text: "More" })), undefined);

  const failed = panelReducer(sending, { type: "failed", error: "Stale" });
  assert.equal(failed.text, "Use it", "a refusal keeps what was typed");
  assert.equal(sendBlocker(failed), undefined);
});
