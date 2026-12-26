import { PROJECT_DOCUMENT_MAX_CHARS } from "../../domain/types";
import type { DeliveredMission, DocumentationReviewInput, DocumentationReviewOutput } from "../contracts";
import { AgentOutputError, object, record, string, text } from "./shared";

/** Product Owner: the documentation review after a release. */

/** The whole prompt of a documentation review, well under what a document may hold. */
export const DOCUMENTATION_REVIEW_PROMPT_CHARS = 24_000;

/** How much of the brief, and of the knowledge, the review is shown. */
const DOCUMENTATION_SHOWN_CHARS = 8_000;

/** Files listed per delivered pull request. */
const DOCUMENTATION_MISSION_FILES = 30;

/** Edits per document, and the most one edit may write. */
const DOCUMENTATION_MAX_EDITS = 12;

const DOCUMENTATION_EDIT_CHARS = 4_000;

const EDITS = { type: "array", items: object({ find: string, replace: string }) } as const;

export const DOCUMENTATION_REVIEW_SCHEMA = object({ changed: { type: "boolean" }, summary: string, briefEdits: EDITS, knowledgeEdits: EDITS });

export const DOCUMENTATION_REVIEW_SYSTEM = `You are the Product Owner agent of Kairen, an AI engineering control center. A release has just shipped. Check whether the project's brief and persistent knowledge still describe the product and its conventions correctly, given what the release delivered, and propose the smallest edits that bring them up to date.

Rules:
- Most releases need no change. Set changed false, with empty edit lists, unless a delivered mission makes the brief or knowledge wrong or leaves out something every agent should know from now on (a new capability, a changed convention, a decision, a constraint).
- Targeted edits, never a rewrite: each edit replaces one passage. find: a passage copied exactly from the current document, unique in it, as short as identifies it; replace: its new text ("" removes it). find "" appends replace at the end of the document. Leave everything else untouched, wording and formatting included.
- Write in the document's own language and style. No mission numbers, pull request numbers or release versions in the documents: they describe the product, not its history.
- Keep each edit under ${DOCUMENTATION_EDIT_CHARS} characters, at most ${DOCUMENTATION_MAX_EDITS} edits per document, and each document under ${PROJECT_DOCUMENT_MAX_CHARS} characters.
- When a document is shown truncated, edit only the part shown or append.
- summary: 1 to 3 sentences for the human: what you changed and why, or why nothing needed to change.`;

export function cut(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…` : value;
}

export function documentSection(title: string, value: string): string {
  if (!value.trim()) return `## Current ${title}\n(empty)`;
  const truncated = value.length > DOCUMENTATION_SHOWN_CHARS;
  return `## Current ${title}${truncated ? ` (truncated: first ${DOCUMENTATION_SHOWN_CHARS} of ${value.length} characters)` : ""}\n\`\`\`markdown\n${value.slice(0, DOCUMENTATION_SHOWN_CHARS)}\n\`\`\``;
}

function deliveredMissionSection(mission: DeliveredMission, max: number): string {
  const files = mission.pullRequest?.files ?? [];
  return cut(
    [
      `### Mission #${mission.number} [${mission.type}]: ${mission.title}`,
      mission.pullRequest ? `Pull request #${mission.pullRequest.number}: ${mission.pullRequest.title}` : "",
      files.length ? `Files: ${files.slice(0, DOCUMENTATION_MISSION_FILES).join(", ")}${files.length > DOCUMENTATION_MISSION_FILES ? ` (+${files.length - DOCUMENTATION_MISSION_FILES} more)` : ""}` : "",
      mission.spec ? `Summary: ${mission.spec.summary}` : "",
      mission.spec?.acceptanceCriteria.length ? `Acceptance criteria:\n${mission.spec.acceptanceCriteria.map((criterion) => `- ${criterion}`).join("\n")}` : "",
      mission.spec?.designNotes ? `Design notes: ${mission.spec.designNotes}` : "",
      mission.spec?.outOfScope.length ? `Out of scope: ${mission.spec.outOfScope.join("; ")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    max,
  );
}

/** The documents first, then the missions sharing what is left of the budget evenly: the prompt never outgrows `DOCUMENTATION_REVIEW_PROMPT_CHARS`. */
export function documentationReviewPrompt(input: DocumentationReviewInput): string {
  const documents = [documentSection("brief", input.brief), documentSection("knowledge", input.knowledge)].join("\n\n");
  const heading = "## Delivered missions";
  const room = DOCUMENTATION_REVIEW_PROMPT_CHARS - documents.length - heading.length - 4;
  const missions = input.missions.length
    ? input.missions.map((mission) => deliveredMissionSection(mission, Math.floor(room / input.missions.length) - 2)).join("\n\n")
    : "(none)";
  return cut([documents, `${heading}\n${missions}`].join("\n\n"), DOCUMENTATION_REVIEW_PROMPT_CHARS);
}

/** Applies the edits in order; one whose passage is missing or ambiguous fails the review rather than editing the wrong place. */
function applyEdits(document: string, edits: unknown, key: string): string {
  if (!Array.isArray(edits)) throw new AgentOutputError(`${key}: expected an array`);
  if (edits.length > DOCUMENTATION_MAX_EDITS) throw new AgentOutputError(`${key}: more than ${DOCUMENTATION_MAX_EDITS} edits`);
  let result = document;
  for (const value of edits) {
    const edit = record(value);
    if (typeof edit.find !== "string" || typeof edit.replace !== "string") throw new AgentOutputError(`${key}: an edit needs find and replace`);
    const replace = edit.replace.trimEnd();
    if (replace.length > DOCUMENTATION_EDIT_CHARS) throw new AgentOutputError(`${key}: an edit is over ${DOCUMENTATION_EDIT_CHARS} characters`);
    if (!edit.find) {
      if (replace.trim()) result = [result.trimEnd(), replace.trim()].filter(Boolean).join("\n\n");
      continue;
    }
    const at = result.indexOf(edit.find);
    if (at < 0) throw new AgentOutputError(`${key}: passage not found: ${edit.find.slice(0, 80)}`);
    if (result.indexOf(edit.find, at + 1) >= 0) throw new AgentOutputError(`${key}: passage not unique: ${edit.find.slice(0, 80)}`);
    result = `${result.slice(0, at)}${replace}${result.slice(at + edit.find.length)}`;
  }
  if (result.length > PROJECT_DOCUMENT_MAX_CHARS) throw new AgentOutputError(`${key}: the document would exceed ${PROJECT_DOCUMENT_MAX_CHARS} characters`);
  return result;
}

export function parseDocumentationReview(value: unknown, input: DocumentationReviewInput): DocumentationReviewOutput {
  const source = record(value);
  const summary = text(source, "summary", 1000);
  if (source.changed !== true) return { changed: false, summary };
  const brief = applyEdits(input.brief, source.briefEdits ?? [], "briefEdits");
  const knowledge = applyEdits(input.knowledge, source.knowledgeEdits ?? [], "knowledgeEdits");
  const changed = brief !== input.brief || knowledge !== input.knowledge;
  return {
    changed,
    ...(brief !== input.brief ? { brief } : {}),
    ...(knowledge !== input.knowledge ? { knowledge } : {}),
    summary,
  };
}
