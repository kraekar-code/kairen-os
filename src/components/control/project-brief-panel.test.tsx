import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { BRIEF_SECTION_KEYS, type BriefSectionKey, type ProjectBrief } from "@/lib/control-plane/project-brief";
import { IdeaSessionChat } from "./idea-session-chat";
import { BriefReadyIndicator, ProjectBriefPanel } from "./project-brief-panel";

/** Mission #315: the live Brief beside the "New idea with Veqi" conversation. */

const AT = "2026-10-16T10:00:00.000Z";
const router = { push: () => undefined, replace: () => undefined, prefetch: () => undefined, back: () => undefined, forward: () => undefined, refresh: () => undefined } as unknown as AppRouterInstance;

function render(element: ReactElement): string {
  return renderToStaticMarkup(<AppRouterContext.Provider value={router}>{element}</AppRouterContext.Provider>);
}

function briefWith(keys: readonly BriefSectionKey[]): ProjectBrief {
  const sections: ProjectBrief["sections"] = {};
  for (const key of keys) sections[key] = key === "mvpScope" || key === "selectedScreens" ? { items: ["Écran devis"], updatedAt: AT } : { text: "Du texte", updatedAt: AT };
  return { sections, proposals: [] };
}

const STACK: NonNullable<ProjectBrief["stack"]> = {
  choices: [
    { category: "framework", name: "Next.js", justification: "Des pages statiques suffisent pour une vitrine." },
    { category: "hosting", name: "Vercel", justification: "Déploie Next.js sans configuration." },
  ],
  validated: false,
  updatedAt: AT,
};

const noEdit = async () => ({});

test("every section never filled displays exactly 'To discuss'", () => {
  const html = render(<ProjectBriefPanel brief={undefined} edit={noEdit} />);
  for (const key of BRIEF_SECTION_KEYS) {
    const section = html.match(new RegExp(`data-brief-section="${key}".*?</li>`))?.[0] ?? "";
    assert.match(section, /<p class="[^"]*">To discuss<\/p>/, key);
  }
  assert.match(html.match(/data-brief-section="stack".*?<\/li>/)?.[0] ?? "", />To discuss</);
  assert.equal(html.match(/>To discuss</g)?.length, BRIEF_SECTION_KEYS.length + 1);
});

test("the Stack section lists each choice's name and justification, with 'Validate stack' until it is validated", () => {
  const html = render(<ProjectBriefPanel brief={{ ...briefWith([]), stack: STACK }} edit={noEdit} validateStack={async () => ({ ok: true })} />);
  const stack = html.match(/data-brief-section="stack".*<\/li>/)?.[0] ?? "";
  assert.match(stack, /data-stack-choice="framework".*Next\.js.*Des pages statiques suffisent pour une vitrine\./);
  assert.match(stack, /data-stack-choice="hosting".*Vercel.*Déploie Next\.js sans configuration\./);
  assert.match(stack, /<button[^>]*>Validate stack<\/button>/);
  assert.doesNotMatch(stack, /To discuss/);

  const validated = render(<ProjectBriefPanel brief={{ ...briefWith([]), stack: { ...STACK, validated: true } }} edit={noEdit} validateStack={async () => ({ ok: true })} />);
  assert.doesNotMatch(validated, /Validate stack/);
  assert.match(validated, />Validated</);
});

test("a filled section shows its content instead of 'To discuss', and a hand-edited one is marked", () => {
  const brief: ProjectBrief = {
    sections: { target: { text: "Plombiers à Lyon", handEdited: true, updatedAt: AT }, longTermPlan: { items: ["V2", "V3", "V4"], updatedAt: AT } },
    proposals: [],
  };
  const html = render(<ProjectBriefPanel brief={brief} edit={noEdit} />);
  const target = html.match(/data-brief-section="target".*?<\/li>/)?.[0] ?? "";
  assert.match(target, /Plombiers à Lyon/);
  assert.match(target, /Edited by you/);
  assert.doesNotMatch(target, /To discuss/);
  assert.match(html, /<ol[^>]*><li>V2<\/li><li>V3<\/li><li>V4<\/li><\/ol>/);
  assert.match(html, /aria-label="Edit Target"/);
});

test("'Brief ready' is green only when Vision, Target, MVP scope and a selected screen are all filled and the stack is validated", () => {
  const ready = ["vision", "target", "mvpScope", "selectedScreens"] as const;
  const validated = { ...STACK, validated: true };
  const all = render(<BriefReadyIndicator brief={{ ...briefWith(ready), stack: validated }} />);
  assert.match(all, /data-brief-ready="true"/);
  assert.match(all, /bg-success-soft/);
  const unvalidated = render(<BriefReadyIndicator brief={{ ...briefWith(ready), stack: STACK }} />);
  assert.match(unvalidated, /data-brief-ready="false"/);
  assert.match(unvalidated, /Missing: Validated stack/);
  for (const missing of ready) {
    const html = render(<BriefReadyIndicator brief={{ ...briefWith(ready.filter((key) => key !== missing)), stack: validated }} />);
    assert.match(html, /data-brief-ready="false"/, `${missing} missing`);
    assert.doesNotMatch(html, /bg-success/, `${missing} missing`);
  }
});

test("Veqi's proposal on a hand-edited section shows in the thread with an Apply button", () => {
  const html = render(
    <IdeaSessionChat
      sessionId="idea-1"
      messages={[{ id: "m1", author: "ren", content: "Je te propose d'élargir la cible.", createdAt: AT }]}
      createSession={async () => ({})}
      proposals={[{ id: "p-1", section: "target", text: "Toutes les PME", createdAt: AT }]}
      applyProposal={async () => ({ ok: true })}
    />,
  );
  const card = html.match(/data-brief-proposal="p-1".*?<\/button>/)?.[0] ?? "";
  assert.match(card, /Veqi proposes a change to Target/);
  assert.match(card, /Toutes les PME/);
  assert.match(card, /<button[^>]*>Apply<\/button>/);
});
