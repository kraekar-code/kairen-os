import { PROPOSAL_LIMITS } from "./assistant-wire";
import type { ControlService } from "./service";
import { ValidationError } from "./service";
import type { IntakeResult } from "./orchestrator";
import type { Exploration } from "./domain/types";

/**
 * Confirming an Assistant proposal card. The card is only a suggestion the
 * model made, so the server takes nothing from it but the fields the owner
 * can edit (the question; the title and the request), checks them again, and
 * lets `startExploration` / `submitRequest` re-check the project's ownership.
 */

export { PROPOSAL_LIMITS };

export type ProposalInput =
  | { kind: "exploration"; question: string }
  | { kind: "mission"; title: string; request: string };

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function bounded(value: string, name: string, label: string, max: number = Infinity): string {
  if (!value) throw new ValidationError(`${label} is required`, name);
  if (value.length > max) throw new ValidationError(`${label} is too long (${max} characters at most)`, name);
  return value;
}

/** The editable fields of a card, validated; anything else the client sent is ignored. */
export function parseProposalForm(form: FormData): ProposalInput {
  const kind = field(form, "kind");
  if (kind === "exploration") return { kind, question: bounded(field(form, "question"), "question", "The question", PROPOSAL_LIMITS.question) };
  if (kind === "mission") {
    return {
      kind,
      title: bounded(field(form, "title"), "title", "The title", PROPOSAL_LIMITS.title),
      request: bounded(field(form, "request"), "request", "The request"),
    };
  }
  throw new ValidationError("Unknown proposal", "kind");
}

export type ConfirmedProposal =
  | { kind: "exploration"; exploration: Exploration }
  | { kind: "mission"; result: IntakeResult };

/** Creates what the owner confirmed; a project that is not the owner's is a `NotFoundError`. */
export async function confirmProposal(service: Pick<ControlService, "startExploration" | "submitRequest">, ownerId: string, slug: string, input: ProposalInput): Promise<ConfirmedProposal> {
  if (input.kind === "exploration") {
    const { exploration } = await service.startExploration(ownerId, slug, input.question);
    return { kind: "exploration", exploration };
  }
  const { result } = await service.submitRequest(ownerId, slug, `${input.title}\n\n${input.request}`);
  return { kind: "mission", result };
}
