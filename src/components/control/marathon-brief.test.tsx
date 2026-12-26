import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActionState } from "./action-state";
import { normalizeSections, type MarathonBrief } from "@/lib/control-plane/domain/marathon";
import { MarathonPanel } from "./marathon-brief";

const action = async (): Promise<ActionState> => ({});

const BRIEF: MarathonBrief = {
  sections: normalizeSections([
    { key: "vision", body: "A notes app." },
    { key: "milestones", body: "### 1. Skeleton" },
    { key: "risks", body: "- Sync", edited: true },
  ]),
  challenge: { findings: ["Milestones: the first one has no verification command."], at: "2026-10-09T10:00:00.000Z" },
  at: "2026-10-09T09:00:00.000Z",
};

function panel(props: Partial<ComponentProps<typeof MarathonPanel>> = {}): string {
  return renderToStaticMarkup(
    <MarathonPanel
      status="open"
      models={[{ id: "claude-opus-5-5", label: "Claude Opus 5.5" }]}
      missionsHref="/projects/demo/missions"
      draftAction={action}
      saveAction={action}
      reviseAction={action}
      challengeAction={action}
      launchAction={action}
      acceptRevisionAction={action}
      discardRevisionAction={action}
      {...props}
    />,
  );
}

test("without a brief, the card offers to write one, and waits while the Explorer owes an answer", () => {
  const html = panel();
  assert.match(html, /id="marathon"/);
  assert.match(html, />Write the marathon brief</);
  assert.doesNotMatch(html, /Launch the marathon/);
  assert.match(panel({ awaiting: true }), /<button type="submit" disabled=""[^>]*>Write the marathon brief/);
});

test("a brief shows every section, editable and revisable, the critic's findings and the launch settings", () => {
  const html = panel({ brief: BRIEF });
  assert.equal(html.match(/name="body"/g)?.length, 10, "one editor per section");
  assert.equal(html.match(/name="instruction"/g)?.length, 10);
  assert.match(html, />Yours</, "a section the owner edited says so");
  assert.match(html, />Empty</);
  assert.match(html, /Milestones: the first one has no verification command\./);
  assert.match(html, /name="model"/);
  assert.match(html, /name="maxTurns"[^>]*value="200"/);
  assert.match(html, /name="continuations"[^>]*value="3"/);
  assert.match(html, />Launch the marathon</);
  assert.match(html, /Write the brief again/);
});

test("once launched, the card links the marathon; a set-aside exploration shows nothing", () => {
  const launched = panel({ status: "converted", brief: { ...BRIEF, mission: { id: "m9", number: 9 } } });
  assert.match(launched, /Marathon #9 launched/);
  assert.match(launched, /href="\/projects\/demo\/missions\/9"/);
  assert.doesNotMatch(launched, /<form/);
  assert.equal(panel({ status: "archived", brief: BRIEF }), "");
  assert.equal(panel({ status: "converted" }), "", "an exploration converted another way shows no marathon");
});

test("the panel's headings and helper text are in English, with no French copy left", () => {
  const html = [panel(), panel({ brief: BRIEF }), panel({ status: "converted", brief: { ...BRIEF, mission: { id: "m9", number: 9 } } })].join("");
  for (const copy of [
    ">Marathon brief<",
    "For a large, new piece of work",
    "Direction for the brief",
    "Challenge the brief",
    "A critic lists gaps, contradictions and milestones too big for one run.",
    "Turns per run",
    "Minutes per run",
    "Hours in all",
    "Continuations",
    "Vision",
    "Current state",
    "Definition of done",
    "What is built, for whom, and why",
    "Open the marathon →",
  ]) {
    assert.ok(html.includes(copy), `shows "${copy}"`);
  }
  assert.doesNotMatch(html, /[àâçéèêëîïôûùüœÀÉ]/, "no French accented text");
  assert.doesNotMatch(html, /\b(Lancer|Rédiger|Contester|Enregistrer|Réviser|Accepter|Rejeter|Vide|Tours|Heures|Modèle)\b/);
});

test("a proposed revision opens its section on a line diff, with Accept and Discard", () => {
  const sections = BRIEF.sections.map((section) => (section.key === "milestones" ? { ...section, body: "### 1. Skeleton\n### 2. List" } : section));
  const html = panel({ brief: { ...BRIEF, sections, revision: { key: "milestones", body: "### 1. Skeleton\n### 2. Notes list\n### 3. Search", instruction: "Add search", at: "2026-10-09T11:00:00.000Z" } } });
  assert.match(html, />Revision to review</);
  assert.match(html, /<details open="">/);
  assert.match(html, /“Add search” · 3 lines changed/);
  assert.match(html, /data-diff="same"[^>]*>.*### 1\. Skeleton/);
  assert.match(html, /data-diff="removed"[^>]*>.*### 2\. List/);
  assert.match(html, /data-diff="added"[^>]*>.*### 2\. Notes list/);
  assert.match(html, /data-diff="added"[^>]*>.*### 3\. Search/);
  assert.match(html, />Accept</);
  assert.match(html, />Discard</);
  assert.equal(html.match(/Revision to review/g)?.length, 1, "only on its section");
});
