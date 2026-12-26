import { PROPOSAL_LIMITS } from "./assistant-wire";
import type { Project } from "./domain/types";

/**
 * What Veqi's write tools show (Mission #345): a card the owner confirms, built
 * on the server like an attention card (attention-card.ts). The model names
 * the target project and the content; the card's project, copy and the action
 * its confirm button calls are Kairen's, never the model's. Building a card
 * writes nothing: the owner's click calls the same Server Action the screen's
 * own button calls, with its validation, and only that click creates.
 */

/** The write actions a card can confirm, each bound to the Server Action the UI's button calls. */
export type WriteProposalAction = "create_mission" | "create_exploration" | "approve_release" | "delete_mission" | "delete_exploration";

export interface WriteProposalCard {
  action: WriteProposalAction;
  /** The project the confirm acts on: always the conversation's. */
  projectSlug: string;
  projectName: string;
  /** What the card is about, in a line. */
  title: string;
  /** What confirming does, in the owner's terms. */
  summary: string;
  /** The confirm button's copy, and its copy while the action runs. */
  confirmLabel: string;
  pendingLabel: string;
  /** The form fields the confirm sends, named as the UI's own form names them. */
  fields: Record<string, string>;
  /** The release an approve_release confirm approves: the project's open one, found on the server. */
  releaseId?: string;
  /** The mission or exploration a delete confirm deletes, by its number on the card's project. */
  number?: number;
}

/**
 * The card of execute_delete_mission or execute_delete_exploration: it names
 * what its confirm deletes for good. Building it deletes nothing; the
 * owner's click calls the delete Server Action, which makes its own checks.
 */
export function buildDeleteCard(project: Target, action: "delete_mission" | "delete_exploration", target: { number: number; title: string }): WriteProposalCard {
  const what = action === "delete_mission" ? `Mission #${target.number}` : `Exploration #${target.number}`;
  return {
    action,
    projectSlug: project.slug,
    projectName: project.name,
    number: target.number,
    title: `${what}: ${excerpt(target.title)}`,
    summary: `Deletes ${what} of ${project.name} permanently, with its attachments. This cannot be undone.`,
    confirmLabel: `Delete ${what}`,
    pendingLabel: "Deleting…",
    fields: {},
  };
}

/** The card of propose_approve_release for the project's open release; the Releases page's approve control is what its confirm calls. */
export function buildApproveReleaseCard(project: Target, release: { id: string; version: string }): WriteProposalCard {
  return {
    action: "approve_release",
    projectSlug: project.slug,
    projectName: project.name,
    releaseId: release.id,
    title: `Release v${release.version}`,
    summary: `Approves and publishes v${release.version} of ${project.name}, as the Releases page's Publish button does, with the same checks.`,
    confirmLabel: `Approve v${release.version}`,
    pendingLabel: "Approving…",
    fields: {},
  };
}

/** A write tool naming a project other than the conversation's: the tool fails, and no card shows. */
export class WriteProposalTargetError extends Error {
  override name = "WriteProposalTargetError";
}

/** A write tool's arguments that are missing or out of bounds: the tool fails, and no card shows. */
export class WriteProposalInputError extends Error {
  override name = "WriteProposalInputError";
}

/** The length of a mission request, as the model may write it in a card. */
export const WRITE_PROPOSAL_REQUEST_CHARS = 4000;
/** How much of the content a card's summary shows. */
const SUMMARY_CHARS = 300;

type Target = Pick<Project, "slug" | "name">;

/** A required string argument, trimmed; missing, empty, not a string or longer than `max` is an input error. */
export function writeProposalText(args: Record<string, unknown>, key: string, max: number): string {
  const raw = args[key];
  if (typeof raw !== "string" || !raw.trim()) throw new WriteProposalInputError(`'${key}' is required, as text`);
  const value = raw.trim();
  if (value.length > max) throw new WriteProposalInputError(`'${key}' is too long (${max} characters at most)`);
  return value;
}

/**
 * Checks that the project the model named is the conversation's, by slug or by
 * name (case aside). An omitted or empty project means the conversation's: the
 * card always acts on it, so only naming another project is refused.
 */
export function checkWriteTarget(project: Target, args: Record<string, unknown>): void {
  const raw = args.project;
  if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) return;
  const named = writeProposalText(args, "project", PROPOSAL_LIMITS.title);
  const matches = [project.slug, project.name].some((candidate) => candidate.toLowerCase() === named.toLowerCase());
  if (!matches) throw new WriteProposalTargetError(`Project '${named}' is not this conversation's project: you can only propose changes to '${project.slug}' here`);
}

function excerpt(value: string): string {
  return value.length > SUMMARY_CHARS ? `${value.slice(0, SUMMARY_CHARS)}…` : value;
}

/**
 * The card of a write tool's call on `project` (the conversation's, already
 * checked to be the owner's). The target is checked against it, then the
 * arguments; either failing throws, and there is no card.
 */
export function buildWriteProposalCard(project: Target, action: "create_mission" | "create_exploration", args: Record<string, unknown>): WriteProposalCard {
  checkWriteTarget(project, args);
  const base = { action, projectSlug: project.slug, projectName: project.name };
  if (action === "create_mission") {
    const title = writeProposalText(args, "title", PROPOSAL_LIMITS.title);
    const request = writeProposalText(args, "request", WRITE_PROPOSAL_REQUEST_CHARS);
    return {
      ...base,
      title,
      summary: excerpt(request),
      confirmLabel: "Create this mission",
      pendingLabel: "Creating…",
      // The New mission composer sends one request text: the title leads it.
      fields: { request: `${title}\n\n${request}` },
    };
  }
  const question = writeProposalText(args, "question", PROPOSAL_LIMITS.question);
  return {
    ...base,
    title: excerpt(question),
    summary: `Opens an exploration of ${project.name} on this question; the Explorer answers first.`,
    confirmLabel: "Open this exploration",
    pendingLabel: "Opening…",
    fields: { question },
  };
}
