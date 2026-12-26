import { BacklogGroomError, backlogPriority, validateGroomOutput } from "../../backlog";
import { BACKLOG_PRIORITIES, MISSION_SIZES } from "../../domain/types";
import type { BacklogAssessInput, BacklogAssessOutput, BacklogGroomInput, BacklogGroomOutput } from "../contracts";
import { dollars } from "./business";
import { cut, documentSection } from "./documentation-review";
import { AgentOutputError, object, optionalList, optionalText, record, string, strings, text } from "./shared";

/** Backlog assessment and grooming. */

// ----- Backlog assessment -----------------------------------------------------------------

export const BACKLOG_ASSESS_SCHEMA = object({
  values: {
    type: "array",
    items: object({ id: string, monthlyValueUsd: { type: "number" }, rationale: string }),
  },
});

export const BACKLOG_ASSESS_SYSTEM = `You are the Business Coach agent of Kairen, an AI engineering control center. The owner builds a software product with a team of AI agents and pays for every run. You value the candidate pieces of work in the project's backlog so that they can be ranked by return on investment.

Rules:
- For each item listed, give monthlyValueUsd: your estimate, in dollars per month, of the revenue the work could bring or protect once shipped, tied to the project's business context. Use 0 when it brings nothing directly. Never a negative number.
- rationale: 1 to 2 sentences saying why the item is worth that much.
- Use only the ids listed, each at most once. An item you cannot value is left out.`;

/** What the Business Coach reads to value the backlog, as the model is shown it. */
export function backlogAssessPrompt(input: BacklogAssessInput): string {
  const business = input.businessContext ?? {};
  return [
    `## Business context
- Stage: ${business.stage ? business.stage.replace("_", "-") : "(not stated)"}
- Target customer: ${business.targetCustomer || "(not stated)"}
- Planned price: ${business.plannedPrice || "(not stated)"}
- Current revenue: ${business.currentRevenue || "(not stated)"}`,
    documentSection("Brief", input.brief),
    documentSection("Persistent knowledge", input.knowledge),
    `## Backlog\n${input.items.map((item) => `- id ${item.id} ${item.title} (${item.size}, estimated cost ${dollars(item.estimatedCostUsd)})\n  ${cut(item.summary, 400)}`).join("\n")}`,
  ].join("\n\n");
}

export function parseBacklogAssess(value: unknown): BacklogAssessOutput {
  const source = record(value);
  if (!Array.isArray(source.values)) throw new AgentOutputError("values: expected an array");
  return {
    values: source.values.map((item: unknown) => {
      const entry = record(item);
      const monthly = entry.monthlyValueUsd;
      if (typeof monthly !== "number" || !Number.isFinite(monthly) || monthly < 0) throw new AgentOutputError("monthlyValueUsd: expected a non-negative number");
      return { id: text(entry, "id", 200), monthlyValueUsd: monthly, rationale: text(entry, "rationale", 1200) };
    }),
  };
}

// ----- Backlog grooming ---------------------------------------------------------------------

const BACKLOG_OPERATION_KINDS = ["keep", "update", "obsolete", "create"] as const;

export const BACKLOG_GROOM_SCHEMA = object({
  summary: string,
  operations: {
    type: "array",
    items: object({
      op: { type: "string", enum: [...BACKLOG_OPERATION_KINDS] },
      id: string,
      title: string,
      summary: string,
      size: { type: "string", enum: [...MISSION_SIZES, ""] },
      files: strings,
      priority: { type: "string", enum: [...BACKLOG_PRIORITIES, ""] },
    }),
  },
});

export const BACKLOG_GROOM_SYSTEM = `You are the Product Owner agent of Kairen, an AI engineering control center. You groom the project's backlog: the candidate pieces of work the owner may launch next, each a short title and summary, a size and the files it is expected to touch.

Rules:
- Return operations on the backlog shown. op "keep" (id): the active item stays as it is. op "update" (id): change the title, summary, size or files you give; leave a field "" (files: []) to keep it. op "obsolete" (id): the item no longer matters, because a mission delivered it, the brief or knowledge moved on, or it duplicates another. op "create": a new item, with title, summary, size and files. For keep and obsolete, leave title, summary, size and files empty; for update and obsolete, id is the item's id as listed; for create, id is "".
- Work on active items only. Items listed as explored, launched or obsolete are context: never give them an operation, and never create an item that repeats one.
- Never give the same item two operations. A create's title must not match an active item's title. Never obsolete every active item.
- Create items only for work the brief and knowledge call for that no mission, backlog item or repository file already covers. Each is one mission's worth of work: title imperative and under 100 characters, summary 1 to 3 sentences of what and why, size small, medium or large, files the repository paths it would change (only paths of the layout shown).
- An item marked as a security or legal audit finding comes from the CISO or the DPO: keep it as it is unless a mission delivered it or it duplicates another item; never obsolete it because the brief does not call for it, and never rename it.
- priority: P0 (blocks the product or its users now: fix immediately), P1 (urgent: within days), P2 (planned: within weeks), P3 (when there is room). Give every create a priority. On update, give a priority only to an item listed without one, and leave it "" otherwise: never change a priority an audit or the owner set. Keep P0 and P1 for real urgency; most items are P2 or P3.
- An active item you do not mention is kept. Prefer few, well-chosen operations over churn.
- summary: 1 to 3 sentences for the owner of what you changed and why, or why nothing needed to change.`;

/** What the Product Owner reads to groom the backlog, as the model is shown it. */
export function backlogGroomPrompt(input: BacklogGroomInput): string {
  const items = input.items.length
    ? input.items
        .map(
          (item) =>
            `- id ${item.id} [${item.status}] [${backlogPriority(item) ?? "no priority"}]${item.audit ? ` [${item.audit.role === "ciso" ? "security" : "legal"} audit]` : ""} ${item.title} (${item.size})${item.files.length ? ` files: ${item.files.join(", ")}` : ""}\n  ${cut(item.summary, 400)}`,
        )
        .join("\n")
    : "(empty)";
  const missions = input.missions.length
    ? input.missions.map((mission) => `- #${mission.number} [${mission.status}] ${mission.title}${mission.summary ? `: ${cut(mission.summary, 200)}` : ""}`).join("\n")
    : "(none yet)";
  return [
    documentSection("Brief", input.brief),
    documentSection("Persistent knowledge", input.knowledge),
    `## Backlog\n${items}`,
    `## Missions\n${missions}`,
    `## Repository layout\n${input.repositoryPaths.length ? input.repositoryPaths.join("\n") : "(not available)"}`,
  ].join("\n\n");
}

/** The model's flat operations as typed ones, then checked whole by Kairen (`validateGroomOutput`). */
export function parseBacklogGroom(value: unknown, input: BacklogGroomInput): BacklogGroomOutput {
  const source = record(value);
  if (!Array.isArray(source.operations)) throw new AgentOutputError("operations: expected an array");
  const operations = source.operations.map((raw: unknown): unknown => {
    const operation = record(raw);
    const kind = operation.op;
    if (kind === "keep" || kind === "obsolete") return { op: kind, id: operation.id };
    const title = optionalText(operation, "title", 400);
    const summary = optionalText(operation, "summary", 2400);
    const size = optionalText(operation, "size", 20);
    const files = optionalList(operation, "files");
    const priority = optionalText(operation, "priority", 4);
    if (kind === "update")
      return { op: kind, id: operation.id, ...(title ? { title } : {}), ...(summary ? { summary } : {}), ...(size ? { size } : {}), ...(files.length ? { files } : {}), ...(priority ? { priority } : {}) };
    return { op: kind, title, summary, size, files, ...(priority ? { priority } : {}) };
  });
  try {
    return validateGroomOutput({ summary: source.summary, operations }, input.items);
  } catch (error) {
    throw error instanceof BacklogGroomError ? new AgentOutputError(error.message) : error;
  }
}
