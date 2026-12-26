import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActionState } from "./action-state";
import { CaptureForm, submitCapture, type CaptureActions } from "./capture";

function recorder() {
  const calls: Array<{ kind: string; slug: string; form: FormData }> = [];
  const actions: CaptureActions = {
    explore: async (slug, _previous, form): Promise<ActionState> => {
      calls.push({ kind: "explore", slug, form });
      return { ok: true };
    },
    mission: async (slug, _previous, form): Promise<ActionState> => {
      calls.push({ kind: "mission", slug, form });
      return { ok: true };
    },
  };
  return { calls, actions };
}

test("the capture screen has one labelled voice field without placeholder and lists the projects", () => {
  const { actions } = recorder();
  const html = renderToStaticMarkup(<CaptureForm projects={[{ slug: "a", name: "Alpha" }, { slug: "b", name: "Beta" }]} actions={actions} />);
  assert.equal(html.match(/<textarea/g)?.length, 1);
  assert.match(html, /<label for="[^"]+"[^>]*>What is on your mind\?/);
  assert.ok(!/\splaceholder="/.test(html), "no placeholder");
  assert.ok(!/maxlength/i.test(html), "no length limit");
  assert.match(html, /<option value="a"[^>]*>Alpha<\/option>/);
  assert.match(html, /<option value="b">Beta<\/option>/);
  assert.ok(html.includes("Explore") && html.includes("Launch a mission"));
  assert.ok(!html.includes("Explorer") && !html.includes("Lancer"), "English only");
  assert.match(html.match(/<textarea[^>]*>/)?.[0] ?? "", /text-base sm:text-sm/);
  assert.match(html.match(/<select[^>]*>/)?.[0] ?? "", /text-base sm:text-sm/);
});

test("the microphone sits outside the field, left of Explore and Launch a mission", () => {
  const { actions } = recorder();
  const html = renderToStaticMarkup(<CaptureForm projects={[{ slug: "a", name: "Alpha" }]} actions={actions} />);
  const fieldEnd = html.indexOf("</textarea>");
  const mic = html.indexOf('aria-label="Dictate your capture"');
  assert.ok(fieldEnd >= 0 && mic > fieldEnd, "the microphone is rendered after the field, not in it");
  assert.ok(html.indexOf("<select") < mic, "below the project picker, in the button row");
  assert.ok(mic < html.indexOf(">Explore<") && mic < html.indexOf(">Launch a mission<"));
  assert.equal(html.match(/aria-label="Dictate your capture"/g)?.length, 1, "one microphone");
});

test("both buttons are 44px high and use theme tokens only", () => {
  const { actions } = recorder();
  const html = renderToStaticMarkup(<CaptureForm projects={[{ slug: "a", name: "Alpha" }]} actions={actions} />);
  const buttons = html.match(/<button[^>]*>/g) ?? [];
  assert.ok(buttons.length >= 2);
  for (const button of buttons.filter((b) => !b.includes('aria-label'))) assert.match(button, /min-h-11/);
  assert.ok(!/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i.test(html), "no hardcoded colour");
  const PALETTE = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
  assert.ok(!new RegExp(`\\b(?:[a-z]+:)*(?:bg|text|border|ring|fill|stroke|outline|divide|from|to|via)-(?:white|black|(?:${PALETTE})-\\d{2,3})\\b`).test(html), "no fixed Tailwind palette class");
});

test("empty or whitespace-only text is rejected and calls no action", async () => {
  const { calls, actions } = recorder();
  for (const kind of ["explore", "mission"] as const) {
    for (const text of ["", "  \n\t "]) {
      const result = await submitCapture(kind, "a", text, actions);
      assert.ok(result.error, "a visible error");
    }
  }
  assert.equal(calls.length, 0);
});

test("Explore calls startExplorationAction on the chosen project, with the text as entered", async () => {
  const { calls, actions } = recorder();
  const long = `  ${"word ".repeat(5000)}\nend `;
  await submitCapture("explore", "b", long, actions);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, "explore");
  assert.equal(calls[0].slug, "b");
  assert.equal(calls[0].form.get("question"), long);
  assert.equal(calls[0].form.get("returnTo"), "/m/capture");
});

test("Launch a mission calls submitRequestAction on the chosen project, with the text as entered", async () => {
  const { calls, actions } = recorder();
  const long = `${"x".repeat(20000)} `;
  await submitCapture("mission", "a", long, actions);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, "mission");
  assert.equal(calls[0].slug, "a");
  assert.equal(calls[0].form.get("request"), long);
});
