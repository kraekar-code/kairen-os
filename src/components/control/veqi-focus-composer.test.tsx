import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { VeqiFocus } from "./veqi-focus";

/** Mission 463: the Veqi Focus composer is text only: a field and a send button, no dictation or voice-mode control. */

test("the Veqi Focus composer has the text field and Send, and no microphone or voice-mode button", () => {
  const html = renderToStaticMarkup(<VeqiFocus projects={[]} initial="O" initialConversations={[]} serverNow="2026-10-27T10:00:00.000Z" confirmAction={async (_slug, current) => current} />);
  const form = html.match(/<form[\s\S]*?<\/form>/)?.[0] ?? "";
  assert.match(form, /placeholder="Ask Veqi anything\.\.\."/);
  assert.match(form, /type="submit"[^>]*aria-label="Send"/);
  assert.doesNotMatch(form, /Dictate|dictation|microphone|voice/i);
});
