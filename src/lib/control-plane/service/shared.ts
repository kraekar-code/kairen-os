/** What several parts of the service use: errors, revisions and input checks. */

export class NotFoundError extends Error {
  constructor(message = "Not found") {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ValidationError extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * The team revision a Team setup form was rendered at. A save without one, or
 * with one that is not a non-negative integer, is refused: it cannot be
 * checked against the stored team, so it could undo a newer save.
 */
export function parseTeamRevision(value: unknown): number {
  return parseRevision(value, "team");
}

/** The project revision a Knowledge & settings form was rendered at; refused like `parseTeamRevision`. */
export function parseProjectRevision(value: unknown): number {
  return parseRevision(value, "project");
}

/** The agency profile revision an Agency form was rendered at (0 before the first save); refused like `parseTeamRevision`. */
export function parseAgencyRevision(value: unknown): number {
  return parseRevision(value, "agency profile");
}

/** JSON with object keys sorted, so equal values serialize alike whatever order they were built in. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined);
    return `{${entries
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function parseRevision(value: unknown, entity: "team" | "project" | "agency profile"): number {
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const revision = Number(value.trim());
    if (Number.isSafeInteger(revision)) return revision;
  }
  throw new ValidationError(`The ${entity} revision is missing or invalid: reload the page and save again`, "revision");
}

/** The owner's commands that run again by themselves once their Claude plan has answered, and what they are called. */
export const PLAN_COMMANDS = {
  draftExplorationMission: "Drafting the mission",
  draftExplorationPlan: "Drafting the plan",
  saveIdea: "Saving the idea",
  draftMarathonBrief: "Writing the marathon brief",
  reviseMarathonSection: "Revising the marathon brief",
  challengeMarathonBrief: "Challenging the marathon brief",
  runBusinessCoach: "The Business Coach's run",
  runAudit: "The audit",
  runFrictionReview: "The friction review",
  suggestSkills: "Learning from what was sent back",
  regenerateReleaseNotes: "Writing the release notes",
  refreshFeatureFlags: "Looking for missing feature flags",
} as const;

export type PlanCommand = keyof typeof PLAN_COMMANDS;
