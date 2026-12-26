import assert from "node:assert/strict";
import test from "node:test";
import {
  applyBriefProposal,
  applyBriefUpdate,
  applyStackProposal,
  BRIEF_EMPTY_LABEL,
  BRIEF_SECTION_KEYS,
  BriefValidationError,
  briefGaps,
  briefReadyMissing,
  briefSection,
  briefSectionText,
  briefTechStack,
  editBriefSection,
  EMPTY_BRIEF,
  isBriefReady,
  parseBriefEdit,
  parseProposeStack,
  parseUpdateBrief,
  validateBriefStack,
  type BriefSectionKey,
  type ProjectBrief,
} from "./project-brief";
import { createHarness, OWNER } from "./test-harness";

const AT = "2026-10-16T10:00:00.000Z";
const SHOWCASE_STACK = [
  { category: "framework", name: "Next.js", justification: "Des pages statiques suffisent pour une vitrine." },
  { category: "hosting", name: "Vercel", justification: "Déploie Next.js sans configuration." },
];
const LATER = "2026-10-16T11:00:00.000Z";
let ids = 0;
const newId = () => `proposal-${(ids += 1)}`;

function filled(keys: readonly BriefSectionKey[]): ProjectBrief {
  let brief = EMPTY_BRIEF;
  for (const key of keys) {
    const { kind } = briefSection(key);
    const args = kind === "list" ? { section: key, items: ["Un élément"] } : kind === "milestones" ? { section: key, milestones: ["V2", "V3", "V4"] } : { section: key, content: "Du texte" };
    brief = applyBriefUpdate(brief, parseUpdateBrief(args), AT, newId).brief;
  }
  return brief;
}

test("a section never filled displays exactly 'To discuss'", () => {
  assert.equal(BRIEF_EMPTY_LABEL, "To discuss");
  for (const key of BRIEF_SECTION_KEYS) assert.equal(briefSectionText(EMPTY_BRIEF, key), "To discuss");
  assert.equal(briefSectionText(undefined, "vision"), "To discuss");
  assert.deepEqual(briefGaps(EMPTY_BRIEF), [...BRIEF_SECTION_KEYS]);
});

function withValidatedStack(brief: ProjectBrief): ProjectBrief {
  return validateBriefStack(applyStackProposal(brief, parseProposeStack({ choices: SHOWCASE_STACK }), AT).brief, LATER)!;
}

test("'Brief ready' holds when Vision, Target, MVP scope and a selected screen are filled and the stack is validated, and not when exactly one is missing", () => {
  const ready = ["vision", "target", "mvpScope", "selectedScreens"] as const;
  assert.equal(isBriefReady(withValidatedStack(filled(ready))), true);
  for (const missing of ready) {
    assert.equal(isBriefReady(withValidatedStack(filled(ready.filter((key) => key !== missing)))), false, `${missing} missing`);
  }
  assert.equal(isBriefReady(EMPTY_BRIEF), false);
  assert.equal(isBriefReady(undefined), false);
  // The other sections do not make it ready.
  assert.equal(isBriefReady(filled(["vision", "problem", "target", "valueProposition", "businessModel", "mvpScope"])), false);
});

test("'Brief ready' is not ready while the stack is not validated by the owner, even with every section filled", () => {
  const complete = filled(BRIEF_SECTION_KEYS);
  assert.deepEqual(briefGaps(complete), []);
  assert.equal(isBriefReady(complete), false);
  assert.deepEqual(briefReadyMissing(complete), ["Validated stack"]);
  const proposed = applyStackProposal(complete, parseProposeStack({ choices: SHOWCASE_STACK }), AT).brief;
  assert.equal(isBriefReady(proposed), false);
  const validated = validateBriefStack(proposed, LATER)!;
  assert.equal(isBriefReady(validated), true);
  assert.deepEqual(briefReadyMissing(validated), []);
  // A new proposal (the owner asked for a change) needs a new validation.
  const changed = applyStackProposal(validated, parseProposeStack({ choices: [...SHOWCASE_STACK, { category: "authentication", name: "Auth.js", justification: "Le propriétaire veut un espace membre." }] }), LATER).brief;
  assert.equal(changed.stack?.validated, false);
  assert.equal(isBriefReady(changed), false);
  // The same proposal again leaves the validation in place.
  assert.equal(applyStackProposal(validated, parseProposeStack({ choices: SHOWCASE_STACK }), LATER).outcome, "unchanged");
  // Sections edited afterwards keep the stack.
  assert.deepEqual(editBriefSection(validated, parseBriefEdit("vision", "Autre vision"), LATER).stack, validated.stack);
});

test("propose_stack keeps a non-empty name and one-sentence justification per choice, and refuses the rest", () => {
  const choices = parseProposeStack({ choices: [{ category: "hosting", name: " Vercel ", justification: "  Déploie Next.js\nsans configuration.  " }, { category: "framework", name: "Next.js", justification: "Pages statiques." }] });
  assert.deepEqual(choices, [
    { category: "framework", name: "Next.js", justification: "Pages statiques." },
    { category: "hosting", name: "Vercel", justification: "Déploie Next.js sans configuration." },
  ]);
  for (const choice of choices) {
    assert.ok(choice.name.length > 0);
    assert.ok(choice.justification.length > 0);
  }
  const framework = { category: "framework", name: "Next.js", justification: "x." };
  assert.throws(() => parseProposeStack({ choices: [framework, { category: "hosting", name: "Vercel", justification: " " }] }), /non-empty one-sentence 'justification'/);
  assert.throws(() => parseProposeStack({ choices: [framework, { category: "hosting", name: "", justification: "x." }] }), /non-empty 'name'/);
  assert.throws(() => parseProposeStack({ choices: [framework, { category: "hosting", name: "Vercel, Netlify", justification: "x." }] }), /comma/);
  assert.throws(() => parseProposeStack({ choices: [framework, framework] }), /appears twice/);
  assert.throws(() => parseProposeStack({ choices: [framework] }), /must cover hosting/);
  assert.throws(() => parseProposeStack({ choices: [framework, { category: "cms", name: "Sanity", justification: "x." }] }), /'category' must be one of/);
  assert.throws(() => parseProposeStack({}), BriefValidationError);
});

test("the stack cannot be validated before Veqi proposes one, and the Technology value waits for the validation", () => {
  assert.equal(validateBriefStack(EMPTY_BRIEF, AT), undefined);
  const proposed = applyStackProposal(EMPTY_BRIEF, parseProposeStack({ choices: SHOWCASE_STACK }), AT).brief;
  assert.equal(briefTechStack(proposed), undefined);
  assert.equal(briefTechStack(validateBriefStack(proposed, LATER)), "Next.js,Vercel");
});

test("at launch, the project's Technology field equals exactly the validated stack choices' names joined by commas", async () => {
  const harness = createHarness();
  const choices = parseProposeStack({
    choices: [
      { category: "framework", name: "Next.js", justification: "Le CRM a des écrans dynamiques." },
      { category: "hosting", name: "Vercel", justification: "Déploie Next.js sans configuration." },
      { category: "database", name: "Postgres (Neon)", justification: "Les devis et clients sont stockés." },
      { category: "authentication", name: "Auth.js", justification: "Chaque artisan a son compte." },
      { category: "payment", name: "Stripe", justification: "L'abonnement mensuel est payé en ligne." },
    ],
  });
  const brief = validateBriefStack(applyStackProposal(EMPTY_BRIEF, choices, AT).brief, LATER);
  const project = await harness.service.createProject(OWNER, { name: "Devis Artisans", description: "", brief: "", techStack: briefTechStack(brief) });
  assert.equal(project.techStack.join(","), "Next.js,Vercel,Postgres (Neon),Auth.js,Stripe");
  assert.deepEqual(project.techStack, choices.map((choice) => choice.name));
});

test("update_brief accepts 3 to 6 milestones and refuses 2 or 7 with an error naming the bounds", () => {
  const milestones = (count: number) => Array.from({ length: count }, (_, index) => `Jalon ${index + 1}`);
  for (const count of [3, 4, 5, 6]) {
    assert.deepEqual(parseUpdateBrief({ section: "longTermPlan", milestones: milestones(count) }).value, { items: milestones(count) });
  }
  for (const count of [2, 7]) {
    assert.throws(() => parseUpdateBrief({ section: "longTermPlan", milestones: milestones(count) }), (error: unknown) => error instanceof BriefValidationError && /3 to 6 milestones/.test(error.message) && error.message.includes(`got ${count}`));
  }
  assert.throws(() => parseUpdateBrief({ section: "longTermPlan" }), BriefValidationError);
});

test("update_brief refuses an unknown section, an empty text and a list given as text", () => {
  assert.throws(() => parseUpdateBrief({ section: "stack", content: "Next.js" }), /'section' must be one of/);
  assert.throws(() => parseUpdateBrief({ section: "vision", content: "  " }), BriefValidationError);
  assert.throws(() => parseUpdateBrief({ section: "mvpScope", content: "Devis" }), /takes 'items'/);
  assert.throws(() => parseUpdateBrief({ section: "mvpScope", items: ["Devis", 3] }), BriefValidationError);
  assert.deepEqual(parseUpdateBrief({ section: "vision", content: "  Le CRM des artisans  " }).value, { text: "Le CRM des artisans" });
});

test("Veqi writes a section not edited by hand, and proposes instead on one the owner edited", () => {
  const written = applyBriefUpdate(EMPTY_BRIEF, parseUpdateBrief({ section: "target", content: "Artisans" }), AT, newId);
  assert.equal(written.outcome, "applied");
  assert.equal(briefSectionText(written.brief, "target"), "Artisans");

  const edited = editBriefSection(written.brief, parseBriefEdit("target", "Plombiers à Lyon"), LATER);
  assert.equal(edited.sections.target?.handEdited, true);

  const proposed = applyBriefUpdate(edited, parseUpdateBrief({ section: "target", content: "Toutes les PME" }), LATER, () => "p-1");
  assert.equal(proposed.outcome, "proposed");
  assert.equal(briefSectionText(proposed.brief, "target"), "Plombiers à Lyon");
  assert.deepEqual(proposed.brief.proposals, [{ id: "p-1", section: "target", text: "Toutes les PME", createdAt: LATER }]);

  // A second proposal on the same section replaces the first.
  const again = applyBriefUpdate(proposed.brief, parseUpdateBrief({ section: "target", content: "Les TPE" }), LATER, () => "p-2");
  assert.deepEqual(again.brief.proposals.map((proposal) => proposal.id), ["p-2"]);

  // Applying it writes the section, which stays the owner's.
  const applied = applyBriefProposal(again.brief, "p-2", LATER);
  assert.equal(briefSectionText(applied, "target"), "Les TPE");
  assert.equal(applied?.sections.target?.handEdited, true);
  assert.deepEqual(applied?.proposals, []);
  assert.equal(applyBriefProposal(again.brief, "p-1", LATER), undefined);
});

test("a hand edit takes one entry per line for a list, strips bullets, and drops the pending proposal on its section", () => {
  assert.deepEqual(parseBriefEdit("mvpScope", "- Devis\n\n* Factures\n3. Relances").value, { items: ["Devis", "Factures", "Relances"] });
  assert.throws(() => parseBriefEdit("longTermPlan", "V2\nV3"), /3 to 6 milestones/);
  const brief: ProjectBrief = { sections: { vision: { text: "x", handEdited: true, updatedAt: AT } }, proposals: [{ id: "p", section: "vision", text: "y", createdAt: AT }] };
  assert.deepEqual(editBriefSection(brief, parseBriefEdit("vision", "z"), LATER).proposals, []);
});
