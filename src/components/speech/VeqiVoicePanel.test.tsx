import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { readVoiceEffort, storeVoiceEffort, VOICE_EFFORT_KEY } from "./voice-effort";
import { VoiceEffortSelector } from "./VeqiVoicePanel";

/** Mission #414: the call view shows the voice's effort, and remembers the choice in the browser. */

function withStorage(run: (items: Map<string, string>) => void) {
  const items = new Map<string, string>();
  const storage = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
  try {
    run(items);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}

/** The label of the option pressed in the selector's markup. */
function pressed(html: string): string[] {
  return [...html.matchAll(/<button[^>]*aria-pressed="true"[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]);
}

test("the selector offers Rapide, Équilibré and Approfondi, Rapide when nothing was chosen", () => {
  withStorage(() => {
    const html = renderToStaticMarkup(<VoiceEffortSelector />);
    assert.match(html, /role="group" aria-label="Voice effort"/);
    assert.deepEqual([...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]), ["Rapide", "Équilibré", "Approfondi"]);
    assert.deepEqual(pressed(html), ["Rapide"]);
  });
});

test("a call view reopened shows the option chosen last in this browser", () => {
  withStorage((items) => {
    storeVoiceEffort("balanced");
    assert.equal(items.get(VOICE_EFFORT_KEY), "balanced");
    assert.deepEqual(pressed(renderToStaticMarkup(<VoiceEffortSelector />)), ["Équilibré"]);
    storeVoiceEffort("complex");
    assert.deepEqual(pressed(renderToStaticMarkup(<VoiceEffortSelector />)), ["Approfondi"]);
    storeVoiceEffort("simple");
    assert.deepEqual(pressed(renderToStaticMarkup(<VoiceEffortSelector />)), ["Rapide"]);
  });
});

test("an unknown stored value, or no storage at all, reads as Rapide", () => {
  withStorage((items) => {
    items.set(VOICE_EFFORT_KEY, "max");
    assert.equal(readVoiceEffort(), "simple");
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("SecurityError");
    },
  });
  try {
    assert.equal(readVoiceEffort(), "simple");
    storeVoiceEffort("complex");
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
