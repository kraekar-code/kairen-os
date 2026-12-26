import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FOCUS_ATTACHMENT_LIMITS } from "@/lib/control-plane/domain/attachments";
import type { FocusConversationSummary, FocusMessage } from "@/lib/control-plane/veqi-focus-wire";
import { UserMessage, VeqiFocus } from "./veqi-focus";
import { FocusAttachButton, FocusAttachmentCards, FocusUploadList, hasDraggedFiles, planFocusUploads } from "./veqi-focus-attachments";
import { focusReducer, type FocusChatMessage, type FocusState } from "./veqi-focus-state";

/** Mission #421: the owner attaches images, screenshots, PDFs and documents in Veqi Focus, shown inline in the thread. */

const BLOB = "https://store.public.blob.vercel-storage.com/missions";
const file = (name: string, type: string, size = 1024) => ({ name, type, size });

test("images, screenshots, PDFs and common documents may upload; anything else is refused with a message before any upload", () => {
  const accepted = [
    file("screenshot.png", "image/png"),
    file("photo.jpg", "image/jpeg"),
    file("spec.pdf", "application/pdf"),
    file("notes.txt", "text/plain"),
    file("README.md", ""),
    file("data.csv", "text/csv"),
    file("brief.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    file("budget.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    file("deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
  ];
  assert.deepEqual(planFocusUploads(accepted), { accepted });

  const plan = planFocusUploads([file("setup.exe", "application/x-msdownload"), file("ok.png", "image/png"), file("logo.svg", "image/svg+xml"), file("huge.pdf", "application/pdf", 26 * 1024 * 1024)]);
  assert.deepEqual(plan.accepted.map((item) => item.name), ["ok.png"]);
  assert.match(plan.refused ?? "", /“setup\.exe” was not attached: Images \(PNG, JPEG, GIF, WebP\), PDF or documents/);
  assert.match(plan.refused ?? "", /“logo\.svg” was not attached/);
  assert.match(plan.refused ?? "", /“huge\.pdf” was not attached: Larger than 25\.0 MB\./);
});

test("the refusal shows as an alert above the composer, and each upload says how far it is, or why it failed", () => {
  const noop = () => undefined;
  assert.equal(renderToStaticMarkup(<FocusUploadList uploads={[]} onDismiss={noop} onClearRefused={noop} />), "");

  const refused = renderToStaticMarkup(<FocusUploadList uploads={[]} refused="“setup.exe” was not attached: Images only." onDismiss={noop} onClearRefused={noop} />);
  assert.match(refused, /role="alert"[^>]*>.*“setup\.exe” was not attached/);

  const html = renderToStaticMarkup(
    <FocusUploadList
      uploads={[
        { key: "f1", name: "deck.pptx", size: 4096, progress: 42.4 },
        { key: "f2", name: "spec.pdf", size: 4096, progress: 100, error: "Not kept (status 503)" },
      ]}
      onDismiss={noop}
      onClearRefused={noop}
    />,
  );
  assert.match(html, /aria-label="Uploads"/);
  assert.match(html, /deck\.pptx<\/span><span role="status"[^>]*>Uploading… 42%/);
  assert.match(html, /<span role="alert"[^>]*>— Not kept \(status 503\)/);
  assert.match(html, /aria-label="Remove spec\.pdf"/);
});

test("the paperclip opens a picker that takes Focus's types", () => {
  const html = renderToStaticMarkup(<FocusAttachButton pickerId="picker" limits={FOCUS_ATTACHMENT_LIMITS} onPick={() => undefined} />);
  assert.match(html, /<input id="picker" type="file" multiple="" accept="\.png,\.jpg,\.jpeg,\.gif,\.webp,\.pdf,\.txt,\.md,\.csv,\.docx,\.xlsx,\.pptx"/);
  assert.match(html, /<button type="button" aria-label="Attach a file"/);
});

test("a document's extracted content shows folded under its card: a section per page or slide, a sheet as a table", () => {
  const sheet = {
    url: `${BLOB}/sales.xlsx`,
    name: "sales.xlsx",
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: 10,
    extract: { format: "excel" as const, sections: [{ title: "Sales", text: "| Region |", rows: [["Region", "Total"], ["North", "12"]] }] },
  };
  const deck = {
    url: `${BLOB}/deck.pptx`,
    name: "deck.pptx",
    contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    size: 10,
    extract: { format: "powerpoint" as const, sections: [{ title: "Slide 1", text: "Roadmap\nQ1 & Q2" }, { title: "Slide 2", text: "Thanks" }], truncated: true },
  };
  const plain = { url: `${BLOB}/shot.png`, name: "shot.png", contentType: "image/png", size: 2048 };
  const html = renderToStaticMarkup(<FocusAttachmentCards attachments={[plain, sheet, deck]} />);
  assert.equal([...html.matchAll(/<details/g)].length, 2);
  assert.match(html, /Extracted content of <span[^>]*>sales\.xlsx<\/span> · 1 sheet/);
  assert.match(html, /<tr[^>]*font-semibold[^>]*><td[^>]*>Region<\/td><td[^>]*>Total<\/td><\/tr><tr[^>]*><td[^>]*>North<\/td><td[^>]*>12<\/td><\/tr>/);
  assert.match(html, /deck\.pptx<\/span> · 2 slides \(cut to fit\)/);
  assert.match(html, /<section aria-label="Slide 1">[\s\S]*Roadmap\nQ1 &amp; Q2<\/p><\/section>/);
  assert.doesNotMatch(html, /\| Region \|/);
});

test("an attached file shows inline in the thread: an image as its thumbnail, a PDF or a document as a card, each opening the file", () => {
  const attachments = [
    { url: `${BLOB}/shot.png`, name: "shot.png", contentType: "image/png", size: 2048 },
    { url: `${BLOB}/spec.pdf`, name: "spec.pdf", contentType: "application/pdf", size: 3 * 1024 * 1024 },
    { url: `${BLOB}/brief.docx`, name: "brief.docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 10 },
  ];
  const html = renderToStaticMarkup(<FocusAttachmentCards attachments={attachments} />);
  assert.match(html, /<img src="https:\/\/store\.public\.blob\.vercel-storage\.com\/missions\/shot\.png" alt="shot\.png"/);
  assert.match(html, />PDF<\/span>.*spec\.pdf.*3\.0 MB/);
  assert.match(html, />Word<\/span>.*brief\.docx/);
  assert.equal([...html.matchAll(/target="_blank"/g)].length, 3);

  // In the owner's message, the cards replace the line Veqi reads.
  const message = renderToStaticMarkup(<UserMessage message={{ content: "[Attached file: spec.pdf]", createdAt: "2026-10-27T10:00:00.000Z", attachments: [attachments[1]] }} initial="O" now={new Date("2026-10-27T10:01:00.000Z")} />);
  assert.match(message, /data-focus-attachments/);
  assert.match(message, /You attached: /);
  assert.doesNotMatch(message, /\[Attached file/);
});

test("in the Focus view, the conversation thread shows each attached file inline between the messages, once the upload is kept", () => {
  const conversation: FocusConversationSummary = { id: "focus:thread01", title: "Look at this", updatedAt: "2026-10-27T10:00:02.000Z", createdAt: "2026-10-27T10:00:00.000Z", pinned: false, projects: [], answering: false, unread: false, awaiting: false, failed: false };
  const ask: FocusMessage = { id: `${conversation.id}#1`, role: "user", content: "Look at this", createdAt: "2026-10-27T10:00:00.000Z", proposals: [] };
  const answer: FocusMessage = { id: `${conversation.id}#2`, role: "assistant", content: "Send it over.", createdAt: "2026-10-27T10:00:01.000Z", proposals: [] };
  const empty: FocusState = { conversations: [{ ...conversation, streaming: false, messages: [] }], activeId: conversation.id };
  let state = focusReducer(empty, { type: "loaded", id: conversation.id, conversation, messages: [ask, answer] });
  // The upload completes: the server keeps the file and the thread receives it as a message.
  state = focusReducer(state, {
    type: "attached",
    id: conversation.id,
    conversation,
    message: { id: `${conversation.id}#3`, role: "user", content: "[Attached file: shot.png]", createdAt: "2026-10-27T10:00:02.000Z", proposals: [], attachments: [{ url: `${BLOB}/shot.png`, name: "shot.png", contentType: "image/png", size: 2048 }] },
  });
  state = focusReducer(state, {
    type: "attached",
    id: conversation.id,
    conversation,
    message: { id: `${conversation.id}#4`, role: "user", content: "[Attached file: spec.pdf]", createdAt: "2026-10-27T10:00:03.000Z", proposals: [], attachments: [{ url: `${BLOB}/spec.pdf`, name: "spec.pdf", contentType: "application/pdf", size: 3 * 1024 * 1024 }] },
  });
  const [opened] = state.conversations;

  const html = renderToStaticMarkup(
    <VeqiFocus
      attachments
      projects={[]}
      initial="O"
      initialConversations={[opened]}
      initialId={conversation.id}
      serverNow="2026-10-27T10:01:00.000Z"
      confirmAction={async (_slug, current) => current}
    />,
  );
  const thread = html.match(/<ol role="log" aria-label="Conversation"[\s\S]*?<\/ol>/)?.[0] ?? "";
  assert.ok(thread, "the conversation thread is rendered");
  const order = [...thread.matchAll(/Look at this|Send it over\.|alt="shot\.png"|spec\.pdf/g)].map((match) => match[0]);
  assert.deepEqual(order.filter((item, index) => order.indexOf(item) === index), ["Look at this", "Send it over.", 'alt="shot.png"', "spec.pdf"]);
  assert.match(thread, /<img src="https:\/\/store\.public\.blob\.vercel-storage\.com\/missions\/shot\.png"/);
  assert.match(thread, />PDF<\/span>.*spec\.pdf.*3\.0 MB/);
  assert.equal([...thread.matchAll(/data-focus-attachments/g)].length, 2);
  assert.doesNotMatch(thread, /\[Attached file/);
  // The paperclip stays in the composer beside the thread.
  assert.match(html, /aria-label="Attach a file"/);
});

test("a file kept while Veqi answers lands after the streaming answer, which goes on receiving its text", () => {
  const conversation: FocusConversationSummary = { id: "focus:abcdefgh", title: "New conversation", updatedAt: "2026-10-27T10:00:00.000Z", createdAt: "2026-10-27T10:00:00.000Z", pinned: false, projects: [], answering: false, unread: false, awaiting: false, failed: false };
  let state: FocusState = { conversations: [{ ...conversation, streaming: false, draft: true, messages: [] }], activeId: conversation.id };
  state = focusReducer(state, { type: "ask", id: conversation.id, userId: "u1", assistantId: "a1", text: "Look at this", at: "2026-10-27T10:00:00.000Z" });
  const kept: FocusMessage = { id: `${conversation.id}#2`, role: "user", content: "[Attached file: shot.png]", createdAt: "2026-10-27T10:00:01.000Z", proposals: [], attachments: [{ url: `${BLOB}/shot.png`, name: "shot.png", contentType: "image/png", size: 1 }] };
  state = focusReducer(state, { type: "attached", id: conversation.id, conversation: { ...conversation, title: "Look at this", updatedAt: "2026-10-27T10:00:01.000Z" }, message: kept });
  state = focusReducer(state, { type: "frame", id: conversation.id, frame: { type: "text", text: "Here it is." } });
  state = focusReducer(state, { type: "frame", id: conversation.id, frame: { type: "done" } });
  state = focusReducer(state, { type: "streamEnded", id: conversation.id, background: false });
  const [active] = state.conversations;
  const messages = active.messages as FocusChatMessage[];
  assert.deepEqual(messages.map((message) => [message.role, message.content, message.status]), [
    ["user", "Look at this", "done"],
    ["assistant", "Here it is.", "done"],
    ["user", "[Attached file: shot.png]", "done"],
  ]);
  assert.equal(messages[2].attachments?.[0].name, "shot.png");
  assert.equal(active.draft, false);
  assert.equal(active.preview, "Here it is.");
});

test("a drag lights the composer up only when it carries files", () => {
  assert.equal(hasDraggedFiles(["Files"]), true);
  assert.equal(hasDraggedFiles(["text/plain", "Files"]), true);
  assert.equal(hasDraggedFiles(["text/plain", "text/uri-list"]), false);
  assert.equal(hasDraggedFiles(undefined), false);
});

test("files dropped together are planned like the button's: each supported one uploads, each unsupported one is named", () => {
  const plan = planFocusUploads([file("a.pdf", "application/pdf"), file("b.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), file("c.exe", "application/x-msdownload"), file("d.bin", "application/octet-stream")]);
  assert.deepEqual(plan.accepted.map((item) => item.name), ["a.pdf", "b.xlsx"]);
  assert.match(plan.refused ?? "", /“c\.exe” was not attached/);
  assert.match(plan.refused ?? "", /“d\.bin” was not attached/);
});
