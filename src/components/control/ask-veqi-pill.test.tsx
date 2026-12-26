import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AskVeqiPill, InsertIntoField, lastFinishedReply, veqiFieldMessage, veqiVoiceBriefMessage } from "./ask-veqi-pill";
import { framedText, insertableText, setFieldTarget } from "./assistant-open-context";

test("the first message names the field and the project, and carries the draft when there is one", () => {
  const empty = veqiFieldMessage({ title: "Kairen", field: "a mission brief" }, "  ");
  assert.match(empty, /a mission brief for Kairen/);
  assert.doesNotMatch(empty, /What I have so far/);
  const drafted = veqiFieldMessage({ title: "Kairen", field: "a mission brief" }, " Add Veqi to the composer ");
  assert.match(drafted, /What I have so far:\n\nAdd Veqi to the composer$/);
});

test("without the Veqi dock above it, the pill renders nothing", () => {
  assert.equal(renderToStaticMarkup(<AskVeqiPill context={{ slug: "kairen", title: "Kairen", field: "a mission brief" }} draft="" />), "");
});

test("the text to insert is what Veqi framed between --- lines, the whole reply otherwise", () => {
  assert.equal(insertableText("Here it is:\n---\nAdd Veqi to the composer.\n---\nWant changes?"), "Add Veqi to the composer.");
  assert.equal(insertableText("  Add Veqi to the composer.  "), "Add Veqi to the composer.");
});

const reply = (status: "streaming" | "done" | "failed", content = "Brief") => ({ id: "a", role: "assistant" as const, content, proposals: [], status });

test("only a finished, non-empty last reply from Veqi can be inserted", () => {
  assert.equal(lastFinishedReply([reply("done")])?.id, "a");
  assert.equal(lastFinishedReply([reply("streaming")]), undefined);
  assert.equal(lastFinishedReply([reply("done", " ")]), undefined);
  assert.equal(lastFinishedReply([reply("done"), { ...reply("done"), id: "u", role: "user" }]), undefined);
});

test("Insert into the field shows only when Ask Veqi was clicked from a field of the conversation's project", () => {
  const html = () => renderToStaticMarkup(<InsertIntoField slug="kairen" messages={[reply("done")]} />);
  assert.equal(html(), "");
  setFieldTarget({ slug: "other", field: "a mission brief", insert: () => {} });
  assert.equal(html(), "");
  setFieldTarget({ slug: "kairen", field: "a mission brief", insert: () => {} });
  assert.match(html(), /Insert into the field/);
  setFieldTarget(null);
});

test("a voice brief asks Veqi to interview and to frame the whole brief after each answer, with the draft", () => {
  const message = veqiVoiceBriefMessage({ title: "Kairen", field: "a mission brief" }, "Add Veqi");
  assert.match(message, /brief a mission brief for Kairen out loud/);
  assert.match(message, /between two lines of "---"/);
  assert.match(message, /What I have so far:\n\nAdd Veqi$/);
});

test("only a reply that frames some text between --- lines is written into the field by a voice brief", () => {
  assert.equal(framedText("Sure.\n---\nBrief v2\n---"), "Brief v2");
  assert.equal(framedText("What platforms?"), undefined);
  assert.equal(framedText("---\n \n---"), undefined);
});
