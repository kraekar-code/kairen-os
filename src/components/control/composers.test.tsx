import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceTextarea } from "@/components/speech/VoiceTextarea";
import { attachmentProblem } from "@/lib/control-plane/domain/attachments";
import type { Project } from "@/lib/control-plane/domain/types";
import type { ActionState } from "./action-state";
import { DraftForm, QuestionForm } from "./explore";
import { DecisionForm, MissionComposer } from "./forms";
import { ProjectForm } from "./ProjectForm";

/**
 * Mission #40: every composer that starts a mission or an exploration is a
 * VoiceTextarea — the field with the microphone and the live status line —
 * not a raw textarea with dictation bolted on, or none at all.
 *
 * Mission #69: the control center's fields start empty, with no placeholder;
 * each one is named by its visible label or an aria-label instead.
 */

const action = async (): Promise<ActionState> => ({});

/** The markers only VoiceTextarea renders: the microphone button and the polite status line. */
function assertVoiceField(html: string, name: string, label: string) {
  assert.match(html, new RegExp(`<textarea[^>]*name="${name}"`), `a ${name} field is rendered`);
  assert.ok(html.includes(`aria-label="${label}"`), `the ${name} field has its microphone ("${label}")`);
  assert.match(html, /role="status"[^>]*aria-live="polite"/, "the dictation status line is present");
}

function assertNoPlaceholder(html: string) {
  assert.ok(!/\splaceholder="/.test(html), "no field renders a placeholder");
}

/** The field named `name` is empty and has a visible `<label for>` reading `label`. */
function assertLabelledField(html: string, tag: "textarea" | "input", name: string, label: string) {
  const field = new RegExp(`<${tag}[^>]*id="([^"]+)"[^>]*name="${name}"[^>]*>`).exec(html);
  assert.ok(field, `a ${name} ${tag} with an id is rendered`);
  assert.ok(html.includes(`for="${field[1]}"`) && html.includes(label), `the ${name} field has its label "${label}"`);
}

function render(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

test("the mission composer is a voice field", () => {
  const html = render(<MissionComposer action={action} />);
  assertVoiceField(html, "request", "Dictate your request");
});

test("the mission composer starts empty, with no placeholder, named by its label", () => {
  const html = render(<MissionComposer action={action} />);
  assertNoPlaceholder(html);
  assertLabelledField(html, "textarea", "request", "What do you want to work on?");
  assert.match(html, /<textarea[^>]*name="request"[^>]*><\/textarea>/, "the request field is empty");
});

test("Mission #356: the mission composer's file picker accepts .html files next to images, and refuses other types", () => {
  const html = render(<MissionComposer action={action} attachments />);
  const accept = html.match(/<input[^>]*type="file"[^>]*accept="([^"]+)"/)?.[1] ?? html.match(/<input[^>]*accept="([^"]+)"[^>]*type="file"/)?.[1];
  assert.ok(accept, "the composer renders a file picker");
  for (const extension of [".html", ".png", ".jpg", ".jpeg", ".gif", ".webp"]) assert.ok(accept.split(",").includes(extension), `the picker accepts ${extension}`);
  assert.match(html, /title="Images \(PNG, JPEG, GIF, WebP\), PDF or HTML, up to 10 files/);
  // The check the composer runs on each picked file before uploading it; a refusal shows on the file's chip.
  assert.equal(attachmentProblem({ type: "text/html", size: 2048 }), undefined);
  assert.equal(attachmentProblem({ type: "application/zip", size: 2048 }), "Images (PNG, JPEG, GIF, WebP), PDF or HTML only");
});

test("the mission request fields set no maximum length", () => {
  const composer = render(<MissionComposer action={action} />);
  assert.match(composer, /<textarea[^>]*name="request"/);
  assert.ok(!/maxLength|maxlength/.test(composer), "the composer's request field has no maxLength");
  const draft = render(<DraftForm action={action} draft={{ title: "Login", request: "Add a login page", acceptanceCriteria: [], outOfScope: [], impactedAreas: [] }} />);
  const field = draft.match(/<textarea[^>]*name="request"[^>]*>/)?.[0];
  assert.ok(field && !/maxlength/i.test(field), "the drafted request field has no maxLength");
});

test("the exploration composer is a voice field", () => {
  const html = render(<QuestionForm action={action} label="Ask the Explorer" submitLabel="Ask" />);
  assertVoiceField(html, "question", "Dictate your question");
});

/**
 * Mission #335: the microphone is a sibling of the send button, just to its
 * left — after the field's box has closed, never inside it.
 */
function assertMicrophoneLeftOfSend(html: string, label: string, send: string) {
  const mic = html.indexOf(`aria-label="${label}"`);
  const submit = html.search(new RegExp(`<button type="submit"[^>]*>${send}</button>`));
  assert.ok(mic >= 0, `the microphone ("${label}") is rendered`);
  assert.ok(submit >= 0, `the "${send}" button is rendered`);
  assert.ok(mic > html.indexOf("</textarea>"), "the microphone comes after the field");
  const field = html.slice(html.lastIndexOf('<div class="relative', html.indexOf("<textarea")), html.indexOf("</textarea>"));
  assert.ok(!field.includes("<button"), "no button inside the field's box");
  assert.ok(mic < submit, "the microphone is left of the send button");
  const between = html.slice(mic, submit);
  assert.equal((between.match(/<button/g) ?? []).length, 0, "no other control sits between the microphone and send");
  // The microphone (its span wrapper) and the send button share the same row.
  assert.ok(!between.includes("<div"), "the microphone and send share one row");
}

test("the mission composer's microphone sits left of 'Send to Kairen', outside the field", () => {
  const html = render(<MissionComposer action={action} />);
  assertMicrophoneLeftOfSend(html, "Dictate your request", "Send to Kairen");
  assert.equal(html.match(/data-dictation-status=/g)?.length, 1, "there is exactly one microphone");
});

test("the exploration composer's microphone sits left of its send button, outside the field", () => {
  const html = render(<QuestionForm action={action} label="Ask the Explorer" submitLabel="Ask" />);
  assertMicrophoneLeftOfSend(html, "Dictate your question", "Ask");
  assert.equal(html.match(/data-dictation-status=/g)?.length, 1, "there is exactly one microphone");
});

test("the exploration chat input starts empty, with no placeholder, named by its label", () => {
  const html = render(<QuestionForm action={action} label="Ask a follow-up" submitLabel="Send" />);
  assertNoPlaceholder(html);
  assertLabelledField(html, "textarea", "question", "Ask a follow-up");
  assert.match(html, /<textarea[^>]*name="question"[^>]*><\/textarea>/, "the question field is empty");
});

test("the mission description drafted from an exploration is a voice field, prefilled with the draft", () => {
  const html = render(
    <DraftForm
      action={action}
      draft={{ title: "Login", request: "Add a login page", acceptanceCriteria: [], outOfScope: [], impactedAreas: [] }}
    />,
  );
  assertVoiceField(html, "request", "Dictate what to build");
  assert.match(html, /<textarea[^>]*name="request"[^>]*>Add a login page<\/textarea>/);
  assertNoPlaceholder(html);
  assertLabelledField(html, "input", "title", "Title");
  assertLabelledField(html, "textarea", "request", "What to build");
});

/**
 * Mission #337: the microphone sits outside the field, in the button row,
 * immediately left of the submit button.
 */
function assertMicrophoneLeftOfSubmit(html: string, label: string, submit: string) {
  const fieldEnd = html.indexOf("</textarea>");
  const microphone = html.indexOf(`aria-label="${label}"`);
  const send = html.indexOf(submit, microphone);
  assert.ok(microphone > fieldEnd, `the microphone ("${label}") is rendered after the field, not inside it`);
  assert.ok(send > microphone, `the microphone comes before "${submit}"`);
  const between = html.slice(microphone, send);
  assert.equal(between.match(/<button/g)?.length ?? 0, 1, "no other button sits between the microphone and the submit button");
  assert.equal(html.split(`aria-label="${label}"`).length - 1, 1, "the field renders no microphone of its own");
}

test("the exploration composer's microphone sits left of its submit button, outside the field", () => {
  const html = render(<QuestionForm action={action} label="Ask a follow-up" submitLabel="Send" />);
  assertMicrophoneLeftOfSubmit(html, "Dictate your question", ">Send</button>");
  assert.ok(!/<textarea[^>]*pr-12/.test(html), "the field reserves no room for a microphone");
});

test("the drafted mission's microphone sits left of its launch button, outside the field", () => {
  const html = render(
    <DraftForm
      action={action}
      submitLabel="Launch mission"
      draft={{ title: "Login", request: "Add a login page", acceptanceCriteria: [], outOfScope: [], impactedAreas: [] }}
    />,
  );
  const request = html.indexOf('name="request"');
  assertMicrophoneLeftOfSubmit(html.slice(request), "Dictate what to build", ">Launch mission</button>");
});

test("a written answer to a decision has no placeholder and keeps its aria-label", () => {
  const html = render(<DecisionForm action={action} options={[]} allowFreeText />);
  assertNoPlaceholder(html);
  assert.match(html, /<textarea[^>]*aria-label="Your answer"/);
});

test("VoiceTextarea renders no placeholder when none is passed", () => {
  const html = render(<VoiceTextarea value="" onValueChange={() => {}} aria-label="Notes" />);
  assertNoPlaceholder(html);
});

const PROJECT: Project = {
  id: "p1",
  ownerId: "o1",
  slug: "snapnotes",
  name: "Snapnotes",
  description: "",
  brief: "",
  knowledge: "",
  repository: { owner: "acme", name: "snapnotes", defaultBranch: "main" } as Project["repository"],
  environments: {},
  techStack: [],
  status: "active",
  team: [],
  settings: { mergePolicy: "manual", maxParallelDevelopment: 1, maxCorrectionRounds: 2 } as Project["settings"],
  currentVersion: "0.1.0",
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  revision: 1,
};

test("the settings form posts the fingerprint it is given next to the revision; the creation form posts neither", () => {
  const html = render(<ProjectForm action={action} project={PROJECT} settingsFingerprint="abc123" submitLabel="Save" />);
  assert.match(html, /<input type="hidden" name="revision" value="1"\/>/);
  assert.match(html, /<input type="hidden" name="settingsFingerprint" value="abc123"\/>/);
  const creation = render(<ProjectForm action={action} submitLabel="Create project" />);
  assert.doesNotMatch(creation, /name="settingsFingerprint"/);
  assert.doesNotMatch(creation, /name="revision"/);
});

test("the project form, business context included, has no placeholder and labels every text field", () => {
  for (const project of [undefined, PROJECT]) {
    const html = render(<ProjectForm action={action} project={project} submitLabel="Save" />);
    assertNoPlaceholder(html);
    assertLabelledField(html, "input", "name", "Name");
    assertLabelledField(html, "input", "slug", "Address");
    assertLabelledField(html, "input", "description", "Short description");
    assertLabelledField(html, "textarea", "brief", "Product brief");
    assertLabelledField(html, "input", "techStack", "Technology");
    assertLabelledField(html, "input", "repository", "Repository");
    assertLabelledField(html, "input", "defaultBranch", "Main branch");
    assertLabelledField(html, "input", "previewUrl", "Preview / QA URL");
    assertLabelledField(html, "input", "productionUrl", "Production URL");
  }
  const html = render(<ProjectForm action={action} project={PROJECT} submitLabel="Save" />);
  assertLabelledField(html, "input", "productionBranch", "Production branch");
  assertLabelledField(html, "input", "businessTargetCustomer", "Target customer");
  assertLabelledField(html, "input", "businessPlannedPrice", "Planned price");
  assertLabelledField(html, "input", "businessCurrentRevenue", "Current revenue");
});

/** Accented letters and words the forms would show if any French copy were left. */
const FRENCH = /[àâçéèêëîïôûùœ]|\b(Enregistrer|Annuler|Envoyer|Nom|Projet|Dicter|obligatoire|vous|votre)\b/i;

test("the project form and the shared form fields show English labels, hints and buttons only", () => {
  const forms = [
    render(<ProjectForm action={action} submitLabel="Create project" />),
    render(<ProjectForm action={action} project={PROJECT} settingsFingerprint="abc123" submitLabel="Save" />),
    render(<MissionComposer action={action} />),
    render(<DecisionForm action={action} options={[{ id: "retry", label: "Retry" }]} allowFreeText />),
  ];
  for (const html of forms) assert.doesNotMatch(html, FRENCH);
  assert.match(forms[0], /Leave empty to derive it from the name/);
  assert.match(forms[1], /Correction rounds before asking/);
  assert.match(forms[1], /Dictate the product brief/);
});
