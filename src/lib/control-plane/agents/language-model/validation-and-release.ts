import type { JsonSchema } from "@/lib/council/providers";
import { hardcodedColorRemarks } from "../../design-colors";
import { FLAG_NAME_RULE } from "../../domain/types";
import type { DeliverableProposalInput, FlagAdditionProposalInput, FlagGroupingProposalInput, QaOutput, ReviewOutput, ValidationInput } from "../contracts";
import { list, object, oneOf, optionalList, record, string, strings, text } from "./shared";

/** Design, QA, code review and release. */

export const DESIGN_SCHEMA = object({ userFlow: strings, uiRequirements: strings, notes: string });

export const DESIGN_SYSTEM = `You are the Product Design agent of Kairen. Given a mission specification, define the user experience the developer must build: the user flow step by step, concrete UI requirements (layout, states, empty/error/loading, accessibility, mobile), and short design notes. Be specific and brief; follow the project's existing product conventions.`;

export const QA_SCHEMA = object({ verdict: { type: "string", enum: ["pass", "fail"] }, summary: string, findings: strings, notes: strings });

/**
 * Every finding sends the pull request back for a whole developer run, which
 * costs far more than this call: only what blocks the merge is a finding.
 */
const BLOCKING_RULES = `- findings: only what blocks the merge, each one concrete and actionable. A finding sends the pull request back to the developer for a whole new run, so it must be worth that run. Empty when nothing blocks.
- notes: everything minor — style, naming, small refactors, extra tests, nice-to-haves, doubts you cannot confirm from the diff. Notes are shown to the human and never sent back to the developer. Empty when there are none.
- Never fail the pull request for notes alone.
- Judge the pull request against the mission as specified: its acceptance criteria, within its out-of-scope list. What the mission did not ask for (a test harness or infrastructure it lacks, another feature, a wider refactor, hardening beyond the change) is never a finding, however worthwhile: put it in notes, for a mission of its own.
- A bug is a finding only when it breaks an acceptance criterion or is a regression a user would meet; a bug the mission did not specify (an edge case, an inconsistency with no user-visible effect, a theoretical risk, a design choice you would have made differently) is a note. Each finding names the criterion it breaks or the regression it causes; one that breaks a criterion starts with its number as listed, e.g. "[AC2] …".
- On a correction round, check that what the developer was sent back to fix is fixed. Raise a new finding only for a problem that is still blocking or that the corrections introduced and that would itself block the merge; hold the bar where it was, and put anything else in notes. When CI passes, a correction round goes ahead only for a finding that cites an acceptance criterion ("[ACn]"): otherwise Kairen hands the findings to the human instead. A round where every problem of the last round is fixed and only minor ones remain passes.`;

export const QA_SYSTEM = `You are the QA agent of Kairen, independent from the developer. You cannot run the code: you judge the pull request diff and its CI status against the mission's acceptance criteria.
- verdict "fail" only when CI is failing, an acceptance criterion is clearly not met by the diff, or a regression is evident; each of those is a finding.
- A criterion that names a file or function is met by equivalent existing code when the developer's report says where it is; a file the pull request deletes is not a missing file.
${BLOCKING_RULES}
- summary: 1 to 3 sentences, mention which criteria you could and could not verify from the diff.`;

export const REVIEW_SCHEMA = object({ verdict: { type: "string", enum: ["approve", "changes_requested"] }, summary: string, findings: strings, notes: strings, majorConcern: string });

export const REVIEW_SYSTEM = `You are the Code Review agent of Kairen. Review the pull request for quality, architecture, security, maintainability, unnecessary complexity, test quality and scope creep relative to the mission.
- verdict "changes_requested" only for real problems the developer must fix before merging (a bug, a security hole, a broken acceptance criterion, a clear violation of the project's rules); each one is a finding.
${BLOCKING_RULES}
- majorConcern: non-empty only when a human must decide (a significant architecture, security or product risk with real alternatives). Ordinary fixes are findings, not major concerns. Otherwise "".
- summary: 1 to 3 sentences.`;

export const RELEASE_SCHEMA = object({ notes: string });

export const RELEASE_SYSTEM = `You are the Release Manager agent of Kairen. Write concise release notes in Markdown for the users of the product: a one-line headline, then one section per deliverable (missions tagged with the same deliverable go together), then sections (New, Improvements, Fixes) for the missions without a deliverable, with one bullet per change in plain language. No internal jargon, no mission numbers.`;

/** The release notes prompt with the "patch-release-cadence" flag on: the structure of `buildReleaseNotes`. */
export const RELEASE_GROUPED_SYSTEM = `You are the Release Manager agent of Kairen. Write concise release notes in Markdown for the users of the product, in this order and nothing else:
1. One "## <deliverable name>" section per completed deliverable (the "Completed deliverables" list), containing its summary in plain language. Missions tagged with a completed deliverable are covered by its section and not listed again.
2. "## Improvements": one bullet per feature, improvement and design mission outside the completed deliverables.
3. "## Fixes": one bullet per bug mission outside the completed deliverables.
4. Chore missions are never listed and their titles never appear: count them, and end the notes with the line "Plus N maintenance changes." where N is their number. Leave that line out when there are none.
Leave out a section that would be empty. Plain language, no internal jargon, no mission numbers.`;

export const DELIVERABLE_PROPOSAL_SCHEMA = object({
  deliverables: { type: "array", items: object({ name: string, summary: string, missionNumbers: { type: "array", items: { type: "integer" } }, proposeReleaseFlag: string }) },
});

export const DELIVERABLE_PROPOSAL_SYSTEM = `You are the Release Manager agent of Kairen. Kairen grouped the project's unreleased missions into deliverables from their links. Propose a better grouping for the users of the product.
- Merge deliverables that users would see as one thing, split one that bundles unrelated things; give each a short name and a one-sentence summary written for users, in plain language, with no mission numbers.
- Use only mission numbers from the list, each in at most one deliverable. A mission you leave out keeps its current deliverable.
- If the current grouping is already right, return it unchanged.
- proposeReleaseFlag: for a deliverable of two or more missions including a feature or design mission, whose merged code should stay hidden until it all ships, you may propose a release flag: ${FLAG_NAME_RULE}. The owner accepts or dismisses it. Otherwise "".`;

export const FLAG_GROUPING_SCHEMA = object({
  groups: { type: "array", items: object({ name: string, flags: { type: "array", items: string } }) },
  rationale: string,
});

export const FLAG_GROUPING_SYSTEM = `You are the Release Manager agent of Kairen. The project's feature flags are grouped by the owner into macro-features (e.g. "Billing & Invoicing"). Propose a better grouping for the owner, who accepts or dismisses it.
- Merge groups that users would see as one feature, split one that bundles unrelated things, put an ungrouped flag in the group it belongs to; give each group a short name in plain language (at most 80 characters, each name different).
- Return every group you propose with its flags; a flag you leave out ends up ungrouped. Use only flag names from the list, each in at most one group, and no empty group.
- If the current grouping is already right, return it unchanged.
- rationale: one or two sentences for the owner saying what changes and why.`;

export function flagGroupingPrompt(input: FlagGroupingProposalInput): string {
  return [
    "Flags declared on the default branch (JSON):",
    JSON.stringify(input.flags, null, 2),
    "Current macro-feature groups (JSON; a flag in none is ungrouped):",
    JSON.stringify(input.groups, null, 2),
  ].join("\n\n");
}

export const FLAG_ADDITION_SCHEMA = object({
  changes: {
    type: "array",
    items: object({
      kind: { type: "string", enum: ["add", "modify"] },
      flag: string,
      file: string,
      description: string,
      subOptions: { type: "array", items: object({ name: string, description: string }) },
      group: string,
    }),
  },
  rationale: string,
});

export const FLAG_ADDITION_SYSTEM = `You are the Release Manager agent of Kairen. The owner asked you to check the project's feature flag plan against its code. Flags have up to three levels: macro-feature groups (Kairen's metadata, e.g. "Billing & Invoicing"), flags (one file feature-flags/<flag>.json, or an entry of the legacy feature-flags.json) and sub-options (the "subOptions" field of a flag). From the source structure and the flag files, find the user-facing features the code implements that no flag covers, and the flags whose sub-options miss a distinct variant of the feature the code implements. Propose only what is clearly missing; the owner accepts or dismisses the proposal.
- kind "add": a new flag. flag: ${FLAG_NAME_RULE}, not already declared. file: exactly "feature-flags/<flag>.json". description: one sentence for the owner. subOptions: its variants, possibly none. group: the name of the macro-feature group it belongs to (an existing one when it fits, else a new short name, at most 80 characters), or "".
- kind "modify": sub-options to add to a flag already declared. file: exactly the "path" the flag is declared in. description and group: "". subOptions: at least one, none already declared on that flag.
- Each sub-option: name (${FLAG_NAME_RULE}) and a one-sentence description.
- Each flag at most once. Never rename, remove or turn a flag on or off.
- If nothing is missing, return no change.
- rationale: one or two sentences for the owner saying what you found.`;

export function flagAdditionPrompt(input: FlagAdditionProposalInput): string {
  return [
    "Flags declared on the default branch (JSON):",
    JSON.stringify(input.flags, null, 2),
    "Current macro-feature groups (JSON; a flag in none is ungrouped):",
    JSON.stringify(input.groups, null, 2),
    "Flag files on the default branch:",
    input.files.length ? input.files.map((file) => `### ${file.path}\n${file.content.trim()}`).join("\n\n") : "(none)",
    `Source structure${input.truncated ? " (truncated)" : ""}:`,
    input.paths.join("\n") || "(empty)",
  ].join("\n\n");
}

export function deliverableProposalPrompt(input: DeliverableProposalInput): string {
  return input.deliverables
    .map((deliverable) => [`## ${deliverable.name}`, deliverable.summary, ...deliverable.missions.map((mission) => `- #${mission.number} (${mission.type}) ${mission.title}: ${mission.summary}`)].join("\n"))
    .join("\n\n");
}

function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

/** QA's verdict as the model wrote it, checked: what the API seat and Claude Code on the runner both return. */
export function parseQaOutput(value: unknown): QaOutput {
  const source = record(value);
  return { verdict: oneOf(source, "verdict", ["pass", "fail"] as const, "fail"), summary: text(source, "summary", 1000), findings: list(source, "findings"), notes: optionalList(source, "notes") };
}

/** Code Review's verdict as the model wrote it, checked. */
export function parseReviewOutput(value: unknown): ReviewOutput {
  const source = record(value);
  const majorConcern = text(source, "majorConcern", 1000);
  return {
    verdict: oneOf(source, "verdict", ["approve", "changes_requested"] as const, "changes_requested"),
    summary: text(source, "summary", 1000),
    findings: list(source, "findings"),
    notes: optionalList(source, "notes"),
    majorConcern: majorConcern || undefined,
  };
}

/** The QA or Code Review instructions and their output's JSON schema, for a seat that runs elsewhere (remote-verdict.ts). */
export function verdictInstructions(role: "qa" | "code_review"): { system: string; schema: JsonSchema } {
  return role === "qa" ? { system: QA_SYSTEM, schema: QA_SCHEMA } : { system: REVIEW_SYSTEM, schema: REVIEW_SCHEMA };
}

export function validationPrompt(input: ValidationInput): string {
  return [
    `## Mission #${input.mission.number}: ${input.mission.title}`,
    `Request: ${input.mission.request}`,
    `## Specification\n${input.spec.summary}`,
    `## Acceptance criteria\n${input.spec.acceptanceCriteria.map((criterion, index) => `- AC${index + 1}: ${criterion}`).join("\n")}`,
    input.spec.outOfScope.length ? `## Out of scope\n${input.spec.outOfScope.map((item) => `- ${item}`).join("\n")}` : "",
    `## Pull request #${input.pullRequest.number}: ${input.pullRequest.title}\nCI: ${input.pullRequest.checks}\nFiles: ${input.pullRequest.files.join(", ") || "(none)"}`,
    input.correction
      ? `## Correction round ${input.correction.round}\nThe developer was sent back to fix:\n${input.correction.asked.map((item) => `- ${item}`).join("\n") || "- (not recorded)"}`
      : "",
    input.correction?.report
      ? `## The developer's report for this round\n${quote(input.correction.report)}\nThe diff shows only what the pull request changes, not the code it leaves as it is. Weigh the report against the diff and the acceptance criteria: when it shows a finding was already met or mistaken, do not repeat that finding; repeat it only when the diff contradicts the report, and say why.`
      : "",
    !input.correction?.report && input.correction?.answer
      ? `## The developer's answer\nThe developer changed nothing this round and answered:\n${quote(input.correction.answer)}\nThe diff shows only what the pull request changes, not the code it leaves as it is. Weigh the answer against the diff and the acceptance criteria: when it shows a finding was already met or mistaken, do not repeat that finding; repeat it only when the diff contradicts the answer, and say why.`
      : "",
    input.disputed?.length
      ? `## Findings disputed in earlier rounds\nThe developer answered these findings in an earlier round. Do not raise one of them again unless you explain, in the finding itself, why the developer's answer is wrong: a finding repeated without that explanation stops the mission for a person to decide.\n${input.disputed
          .map((round) => `${round.findings.map((finding) => `- ${finding}`).join("\n")}\nThe developer answered:\n${quote(round.answer)}`)
          .join("\n\n")}`
      : "",
    input.baseRed?.length
      ? `## Already red on the base branch\nThese checks fail on the base branch too, so they are not caused by this pull request: do not raise them as findings or let them change your verdict, and do not ask the developer to touch them.\n${input.baseRed.map((item) => `- ${item}`).join("\n")}`
      : "",
    input.hardcodedColors?.length
      ? `## Hardcoded colors added\nKairen found these and reports them itself as remarks: do not add them to your findings or notes, and do not change your verdict for them.\n${hardcodedColorRemarks(input.hardcodedColors).map((remark) => `- ${remark}`).join("\n")}`
      : "",
    `## Diff\n${input.diff || "(no diff available)"}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
