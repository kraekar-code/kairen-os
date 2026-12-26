import assert from "node:assert/strict";
import test from "node:test";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describeDictation, INITIAL_DICTATION_STATE } from "@/lib/speech/dictation-state";
import { DictationButton } from "./DictationButton";
import type { Dictation, TranscriptEvent } from "./useDictation";
import { createDictationBinding, useVoiceInput, VoiceTextarea } from "./VoiceTextarea";

/**
 * Mission #334: the microphone is never drawn inside or over the field. By
 * default it sits beside it; a parent can render it anywhere, bound to the
 * field through `useVoiceInput`.
 */

/** The element that positions the textarea (and the actions over it), up to its closing tag. */
function fieldBox(html: string): string {
  const open = html.lastIndexOf('<div class="relative', html.indexOf("<textarea"));
  assert.ok(open >= 0, "the textarea sits in a positioned box");
  return html.slice(open, html.indexOf("</div>", html.indexOf("</textarea>")) + "</div>".length);
}

test("a VoiceTextarea renders its microphone beside the field, not inside it", () => {
  const html = renderToStaticMarkup(<VoiceTextarea value="" onValueChange={() => {}} aria-label="Notes" dictationLabel="Dictate notes" />);
  assert.ok(html.includes('aria-label="Dictate notes"'), "the microphone is rendered");
  const box = fieldBox(html);
  assert.ok(!box.includes("<button"), "no button inside the field's box");
  assert.ok(!box.includes("absolute"), "nothing is positioned over the field");
  assert.ok(html.indexOf('aria-label="Dictate notes"') > html.indexOf(box) + box.length, "the microphone follows the field");
  assert.ok(!/<textarea[^>]*pr-(12|24)/.test(html), "the field reserves no room for a microphone");
});

test("actions stay inside the field without the microphone", () => {
  const html = renderToStaticMarkup(
    <VoiceTextarea value="" onValueChange={() => {}} aria-label="Notes" actions={<button type="submit" aria-label="Send" />} />,
  );
  const box = fieldBox(html);
  assert.match(box, /<span class="absolute bottom-2 right-2[^"]*"><button type="submit" aria-label="Send"><\/button><\/span>/);
  assert.ok(!box.includes('aria-label="Dictate"'));
});

function ExternalMicrophone() {
  const voice = useVoiceInput({ label: "Dictate your request" });
  return (
    <div>
      <VoiceTextarea voice={voice} value="" onValueChange={() => {}} aria-label="Request" />
      <footer>
        <DictationButton dictation={voice} />
        <button type="submit">Send to Kairen</button>
      </footer>
    </div>
  );
}

test("a field given a parent's voice renders no microphone; the parent's DictationButton does", () => {
  const html = renderToStaticMarkup(<ExternalMicrophone />);
  const field = html.slice(0, html.indexOf("<footer>"));
  const footer = html.slice(html.indexOf("<footer>"));
  assert.ok(!field.includes("<button"), "the field renders no button of its own");
  assert.match(field, /role="status"[^>]*aria-live="polite"/, "the field still reports the dictation state");
  assert.match(footer, /<button type="button" aria-label="Dictate your request"[^>]*data-dictation-status="idle"/);
  assert.ok(footer.indexOf("Dictate your request") < footer.indexOf("Send to Kairen"), "the parent chose where it goes");
});

function findButton(node: ReactNode): ReactElement<{ onClick?: () => void; "aria-label"?: string }> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode; "aria-label"?: string }>(node)) return null;
  if (node.type === "button" && node.props["aria-label"]) return node;
  return findButton(node.props.children);
}

test("a standalone DictationButton toggles the dictation it is given", () => {
  let toggles = 0;
  const dictation: Dictation = {
    state: INITIAL_DICTATION_STATE,
    presentation: describeDictation(INITIAL_DICTATION_STATE, "Dictate"),
    supported: true,
    busy: false,
    start: () => {},
    stop: () => {},
    cancel: () => {},
    toggle: () => {
      toggles += 1;
    },
  };
  const button = findButton(DictationButton({ dictation }));
  assert.ok(button, "the microphone button is rendered");
  button.props.onClick?.();
  assert.equal(toggles, 1);
});

test("the parent's dictation reports into whichever field registered, and nowhere before", () => {
  const { bind, forward } = createDictationBinding();
  const event: TranscriptEvent = { type: "final", segment: "s1", text: "Hello" };
  // No field yet: nothing to report into, and nothing throws.
  forward.onStart();
  forward.onTranscript(event);
  forward.onEnd();

  const seen: string[] = [];
  const unbind = bind({
    onStart: () => seen.push("start"),
    onTranscript: (received) => seen.push(`${received.type}:${"text" in received ? received.text : ""}`),
    onEnd: () => seen.push("end"),
  });
  forward.onStart();
  forward.onTranscript(event);
  forward.onEnd();
  assert.deepEqual(seen, ["start", "final:Hello", "end"]);

  // An unmounted field hears nothing more.
  unbind();
  forward.onStart();
  assert.deepEqual(seen, ["start", "final:Hello", "end"]);
});
