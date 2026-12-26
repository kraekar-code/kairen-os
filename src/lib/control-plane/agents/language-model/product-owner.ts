import { formatBytes } from "../../domain/attachments";
import { FLAG_NAME_MAX_LENGTH, flagNameError, isFlagName, MISSION_SIZES, type MissionAttachment, type MissionPriority, type MissionSplitProposal, type MissionType } from "../../domain/types";
import type { AgentCallContext, DescriptionReviewInput, DesignSkill, DesignSystemContext, RefinementInput, RefinementOutput } from "../contracts";
import { AgentOutputError, list, object, oneOf, record, string, strings, text } from "./shared";

/** Product Owner: refinement and description review. */

// ----- Product Owner ------------------------------------------------------------------------

const TYPES: readonly MissionType[] = ["feature", "bug", "improvement", "design", "chore"];

const PRIORITIES: readonly MissionPriority[] = ["urgent", "high", "normal", "low"];

export const REFINEMENT_SCHEMA = object({
  title: string,
  type: { type: "string", enum: [...TYPES] },
  priority: { type: "string", enum: [...PRIORITIES] },
  summary: string,
  acceptanceCriteria: strings,
  impactedAreas: strings,
  designRequired: { type: "boolean" },
  strategy: string,
  outOfScope: strings,
  size: { type: "string", enum: [...MISSION_SIZES] },
  breaking: { type: "boolean" },
  flagName: string,
  questions: strings,
  dependsOn: { type: "array", items: { type: "integer" } },
  duplicateKind: { type: "string", enum: ["none", "mission", "issue", "pull_request"] },
  duplicateNumber: { type: "integer" },
  duplicateReason: string,
  agreedCriteria: { type: "array", items: { type: "integer" } },
  splitReason: string,
  splitShipTogether: { type: "boolean" },
  splitParts: {
    type: "array",
    items: object({
      title: string,
      type: { type: "string", enum: [...TYPES] },
      priority: { type: "string", enum: [...PRIORITIES] },
      summary: string,
      acceptanceCriteria: strings,
      impactedAreas: strings,
      designRequired: { type: "boolean" },
      strategy: string,
      outOfScope: strings,
      size: { type: "string", enum: [...MISSION_SIZES] },
      breaking: { type: "boolean" },
      flagName: string,
      dependsOn: { type: "array", items: { type: "integer" } },
    }),
  },
});

/** A split is 2 to 5 missions: one part is no split, more is a backlog, not a mission. */
const MAX_SPLIT_PARTS = 5;

function areas(source: Record<string, unknown>): string[] {
  return list(source, "impactedAreas", 10).filter((area) => area !== "/" && area !== "." && area !== "src/");
}

/** The size estimate, left out when the model gave none it may give. */
export function size(source: Record<string, unknown>): { size?: (typeof MISSION_SIZES)[number] } {
  const value = MISSION_SIZES.find((entry) => entry === source.size);
  return value ? { size: value } : {};
}

/** A name made kebab-case: "NewBillingAPI", "new_billing api" and "-new--billing-" read "new-billing-api", "new-billing"; "" when nothing is left. */
function kebabFlagName(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, FLAG_NAME_MAX_LENGTH)
    .replace(/-+$/, "");
}

/**
 * Whether the change is breaking, with its flag name. A flag name that is not
 * kebab-case is made so, and a missing one is made from the title: refusing
 * it failed the whole refinement, with no new attempt, and blocked the
 * mission. A breaking change left with no valid name (a title of digits only)
 * is still refused; a flag name without `breaking: true` is ignored.
 */
function breaking(source: Record<string, unknown>, title: string): { breaking?: true; flagName?: string } {
  if (source.breaking !== true) return {};
  const given = typeof source.flagName === "string" ? source.flagName.trim() : "";
  const flagName = isFlagName(given) ? given : kebabFlagName(given) || kebabFlagName(title);
  const invalid = flagNameError(flagName, "a breaking change");
  if (invalid) throw new AgentOutputError(`flagName: ${invalid}`);
  return { breaking: true, flagName };
}

/** The parts of a split, or undefined for none. Dependencies point only at earlier parts, so a split cannot hold a cycle. */
function parseSplit(source: Record<string, unknown>): MissionSplitProposal | undefined {
  if (!Array.isArray(source.splitParts) || source.splitParts.length < 2 || source.splitParts.length > MAX_SPLIT_PARTS) return undefined;
  const parts = source.splitParts.map((value, index) => {
    const part = record(value);
    const dependsOn = Array.isArray(part.dependsOn) ? part.dependsOn.filter((item): item is number => Number.isInteger(item) && (item as number) >= 1 && (item as number) <= index) : [];
    const title = text(part, "title", 120);
    return {
      title,
      type: oneOf(part, "type", TYPES, "feature"),
      priority: oneOf(part, "priority", PRIORITIES, "normal"),
      spec: {
        summary: text(part, "summary"),
        acceptanceCriteria: list(part, "acceptanceCriteria"),
        impactedAreas: areas(part),
        designRequired: part.designRequired === true,
        strategy: text(part, "strategy", 2000),
        outOfScope: list(part, "outOfScope", 8),
        ...size(part),
        ...breaking(part, title),
      },
      dependsOn: [...new Set(dependsOn)],
    };
  });
  if (parts.some((part) => !part.title || part.spec.acceptanceCriteria.length === 0)) return undefined;
  return { reason: typeof source.splitReason === "string" ? source.splitReason.trim().slice(0, 500) : "", parts, ...(source.splitShipTogether === true ? { shipTogether: true } : {}) };
}

export function parseRefinement(value: unknown): RefinementOutput {
  const source = record(value);
  const duplicateKind = oneOf(source, "duplicateKind", ["none", "mission", "issue", "pull_request"] as const, "none");
  const duplicateNumber = typeof source.duplicateNumber === "number" ? Math.trunc(source.duplicateNumber) : 0;
  const dependsOn = Array.isArray(source.dependsOn) ? source.dependsOn.filter((item): item is number => Number.isInteger(item) && (item as number) > 0) : [];
  const title = text(source, "title", 120);
  return {
    title,
    type: oneOf(source, "type", TYPES, "feature"),
    priority: oneOf(source, "priority", PRIORITIES, "normal"),
    spec: {
      summary: text(source, "summary"),
      acceptanceCriteria: list(source, "acceptanceCriteria"),
      impactedAreas: areas(source),
      designRequired: source.designRequired === true,
      strategy: text(source, "strategy", 2000),
      outOfScope: list(source, "outOfScope", 8),
      ...size(source),
      ...breaking(source, title),
    },
    questions: list(source, "questions", 3),
    dependsOn: [...new Set(dependsOn)],
    duplicateOf: duplicateKind !== "none" && duplicateNumber > 0 ? { kind: duplicateKind, number: duplicateNumber, reason: text(source, "duplicateReason", 500) } : undefined,
    split: parseSplit(source),
    agreedCriteria: Array.isArray(source.agreedCriteria) ? source.agreedCriteria.map((item) => (Number.isInteger(item) ? (item as number) : 0)) : [],
  };
}

/** How every agent that writes acceptance criteria must write them: QA and review judge the pull request against them and cite them by number. */
export const ACCEPTANCE_CRITERIA_RULE = `observable, testable statements. Each one names a behaviour or an output a test or a short manual check can confirm or refute (a page shows X, a command exits with Y, an API returns Z), never a quality: no "works well", "properly", "as expected", "fast", "clean" or "robust" — name the value, the state or the threshold instead. Together they cover the whole scope, and none goes beyond it`;

export const PRODUCT_OWNER_SYSTEM = `You are the Product Owner agent of Kairen, an AI engineering control center. A human described something they want; you turn it into a precise mission a coding agent can implement without further help.

Rules:
- Stay within what was asked. Use the project brief and knowledge to fill gaps instead of asking.
- Acceptance criteria: 3 to 8 ${ACCEPTANCE_CRITERIA_RULE}. The upper limit gives way to criteria agreed in an exploration (next rule).
- Agreed in an exploration: when the request lists "Acceptance criteria agreed in Exploration #n", every one of them becomes an acceptance criterion of its own. Reword one only to make it observable and testable, keeping its values, states and names; never drop one, merge it into another or weaken it, even if that makes more than 8. Keep the request's "Out of scope" items in outOfScope. A detail of the request that no criterion covers (a screen's sections and states, behaviour to keep unchanged, an edge case, a constraint) goes into the summary or the strategy, not away: the specification is what the developer works from. When you split, each agreed criterion goes to exactly one part, whatever the 2 to 6 of a part.
- agreedCriteria: one number per criterion agreed in an exploration, in the request's order: the 1-based position, in acceptanceCriteria, of the criterion that carries it, a different one for each. [] when the request lists none. Kairen checks it, and adds back as written any agreed criterion it does not account for.
- impactedAreas: the files the change will edit, each path copied exactly from the repository layout (e.g. "src/app/upload/page.tsx"), at most 10. The developer starts from these files and reads beyond them only when needed, so a vague area makes it explore the whole repository. Name specific files whenever the layout shows them; a directory (ending in "/") is allowed only when a new file will be created in it. Never cite a directory for files that already exist, even when the layout lists it without its files: name the existing files you know, or leave them out. Never a broad directory such as "src/lib/" or "src/app/" for code that already exists. Use [] when you cannot tell. Never the repository root or "src/".
- questions: ask only when the answer materially changes the product and cannot be inferred from the brief, the knowledge or the repository — at most 3. Otherwise return [].
- dependsOn: numbers of listed missions that must be merged before this one can be built. [] if none.
- Duplicates: if a listed mission, open issue or open pull request already covers this request, set duplicateKind/duplicateNumber/duplicateReason; otherwise duplicateKind "none", duplicateNumber 0, duplicateReason "".
- breaking: true when the change is breaking, meaning it removes or changes behaviour, data or APIs that existing customers rely on (a removed or renamed endpoint, a changed response shape, a data migration that cannot be undone, a changed default). Additive changes, bug fixes and internal refactors are not breaking: false. flagName: when breaking is true, a kebab-case feature flag name that gates the change (lowercase letters, digits and single hyphens, for example "new-billing-api"); otherwise "".
- designRequired: true only when UX or UI decisions are needed before coding.
- strategy: 2 to 4 sentences on how to implement it safely, including tests.
- title: short, imperative, under 80 characters.
- size: a coding agent builds the mission in one unattended run with a limited number of turns, and every correction round is another run. "small": up to about 3 files in one area (the run gets fewer turns). "medium": one area of the product, up to about 8 files. "large": several areas, more than about 8 files, or the visual rework of more than one screen: more than one run is likely to finish it, and a run cut off at its limit costs a whole extra round. A run's cost grows faster than its size: every turn re-reads everything the run has read so far.
- Visual work (a restyle, matching a mockup or a design system, a new layout) costs the most per file: the agent cannot see what it renders and iterates on it. Size it by screens: one screen or section per mission.
- Heavy requests: a request that touches several areas of the product (for example the control-plane library, the app's pages and the API routes together), or that is likely to exceed one developer run (about $5), must be sized "large" and split into small or medium parts, each naming its own files in impactedAreas.
- Split: a large mission should be split. Also split when the request bundles deliverables that would each make a pull request of its own (for example a design system, an app shell and a feature library). Propose 2 to 5 missions in splitParts, each small or medium; the human confirms before anything changes. Split only when every part can be merged on its own and leave the product working; never split work whose parts are useless apart (an API and the only screen that calls it), and never split a small or medium request. Each part is a full mission: its own title, summary, 2 to 6 acceptance criteria, impacted areas, strategy, out of scope and size. List parts in build order; a part's dependsOn holds the 1-based positions of the earlier parts it needs merged first. splitReason: one sentence on why. splitShipTogether: true when users should not see the parts one by one (a screen before its data, half of a flow): they are then built on a feature branch and reach production together; false when each part is worth shipping as soon as it is merged. Still fill the top-level fields for the request as a whole. Otherwise splitParts [] and splitReason "". If the human already chose to keep one mission, do not split.`;

/** `documents: false` leaves the brief and knowledge out, for a call that is shown them in its prompt. */
export function projectContext(context: AgentCallContext, documents = true): string {
  const { project } = context;
  return [
    `# Project: ${project.name}`,
    project.description,
    project.techStack.length ? `Technology: ${project.techStack.join(", ")}` : "",
    documents ? `## Brief\n${project.brief || "(none)"}` : "",
    documents && project.knowledge ? `## Persistent knowledge\n${project.knowledge}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The models only read text: they learn the files exist and pass them on by name. */
export function attachmentsSection(attachments: readonly MissionAttachment[] | undefined): string {
  if (!attachments?.length) return "";
  const mockups = attachments.some((attachment) => attachment.contentType === "text/html")
    ? " An HTML mockup is a screen drawn during the exploration this mission came from, the most recent first: it is the design agreed there, so the developer builds that screen; say so in the design notes."
    : "";
  return `## Attached files\nThe human attached these files (for example a design direction or mockups). You cannot open them; the developer receives them with the mission. Refer to them by name where they matter.${mockups}\n${attachments
    .map((attachment) => `- ${attachment.name} (${attachment.contentType === "text/html" ? "HTML mockup" : attachment.contentType}, ${formatBytes(attachment.size)})`)
    .join("\n")}`;
}

/** Sent once when the Product Owner sized a mission large and did not split it. */
export const SPLIT_AGAIN = `## Your first answer
You sized this mission "large" and did not split it. Propose a split into 2 to 5 small or medium missions that can each be merged on their own. If its parts are truly useless apart, answer again with splitParts [] and say why in splitReason.`;

/** Told to the Product Owner when the layout lists some directories without their files. */
const REFINEMENT_COLLAPSED_LAYOUT = "(Some directories are listed without their files, to keep this layout short. Do not cite such a directory in impactedAreas unless a new file will be created in it.)";

/**
 * The project's design system, for the agents that specify or draw UI. Absent
 * a design system, no section: the prompt is what it was before.
 */
export function designSystemSection(designSystem: DesignSystemContext | undefined, use: "specify" | "mockup"): string {
  if (!designSystem?.text.trim()) return "";
  const ask =
    use === "mockup"
      ? "Draw the mockup with this design system's colors, radii, spacing and mobile rules only: no color, radius or spacing of your own."
      : "Name the tokens and components it defines (by their names here) in uiRequirements, instead of describing colors, spacing or styles in words.";
  return `## Design system\n${ask}\n\n${designSystem.text}`;
}

/**
 * The project's design skills (Claude Code skills in its repository), for
 * Product Design. Without any, no section.
 */
export function designSkillsSection(skills: readonly DesignSkill[] | undefined): string {
  if (!skills?.length) return "";
  const rules = skills.map((skill) => `### ${skill.name}${skill.description ? `\n${skill.description}` : ""}\n\n${skill.text}`).join("\n\n");
  return `## Design skills\nThe project's own design guidance, from its Claude Code skills. Follow it where it applies to this screen; the design system, when there is one, decides the exact colors, radii and spacing, and the output you are asked for still decides what you return.\n\n${rules}`;
}

export function refinementPrompt(input: RefinementInput): string {
  const parts = [`## Request (Mission #${input.mission.number})\n${input.mission.request}`];
  const attached = attachmentsSection(input.mission.attachments);
  if (attached) parts.push(attached);
  if (input.answers.length) parts.push(`## Answers from the human\n${input.answers.map((entry) => `Q: ${entry.question}\nA: ${entry.answer}`).join("\n\n")}`);
  parts.push(
    `## Other missions\n${
      input.otherMissions.length
        ? input.otherMissions.map((other) => `- #${other.number} [${other.status}] ${other.title}${other.impactedAreas.length ? ` — areas: ${other.impactedAreas.join(", ")}` : ""}`).join("\n")
        : "(none)"
    }`,
  );
  parts.push(`## Open GitHub issues\n${input.openIssues.length ? input.openIssues.map((issue) => `- #${issue.number} ${issue.title}`).join("\n") : "(none or not connected)"}`);
  parts.push(
    `## Open pull requests\n${input.openPullRequests.length ? input.openPullRequests.map((pr) => `- #${pr.number} ${pr.title} (${pr.branch})`).join("\n") : "(none or not connected)"}`,
  );
  return parts.join("\n\n");
}

/**
 * The sections of a refinement that are the same for every mission of a
 * project: the repository layout and the design system. They go after the
 * project context, in its cached prefix, so a burst of refinements reads
 * them back at a tenth of the input price instead of sending them again.
 */
export function refinementStableSections(input: RefinementInput): string {
  const parts: string[] = [];
  if (input.repositoryPaths.length) parts.push(`## Repository layout${input.repositoryPathsCollapsed ? `\n${REFINEMENT_COLLAPSED_LAYOUT}` : ""}\n${input.repositoryPaths.join("\n")}`);
  const designSystem = designSystemSection(input.designSystem, "specify");
  if (designSystem) parts.push(designSystem);
  return parts.join("\n\n");
}

// ----- Description review -------------------------------------------------------------------

export const DESCRIPTION_REVIEW_SCHEMA = object({ outcome: { type: "string", enum: ["approved", "rejected", "clarification"] }, reason: string, developerInstructions: string });

export const DESCRIPTION_REVIEW_SYSTEM = `You are the Product Owner agent of Kairen, an AI engineering control center. The owner paused a mission you specified and edited its description. Review the edit before any further agent work on the mission.

Rules:
- The acceptance criteria and the out-of-scope list do not change: judge the new description against them.
- outcome "approved" when the new description is clear and consistent with the acceptance criteria and the out-of-scope list; "rejected" when it contradicts them, or asks for what is out of scope; "clarification" when you cannot tell what the owner wants without one more detail.
- reason: for the owner, 1 to 3 sentences. On "rejected", why; on "clarification", the one question to answer, naming the detail you need.
- developerInstructions: only on "approved", and only when the developer already worked on the mission (a pull request is listed): compare the description before and after, and say only what the developer must change in its work for the difference, nothing else. Empty otherwise, and empty when the difference changes nothing in the work.
- Write in the description's language.`;

/** What the Product Owner reads to review an edited description, as the model is shown it. */
export function descriptionReviewPrompt(input: DescriptionReviewInput): string {
  const { mission, spec, pullRequest } = input;
  return [
    `## Mission #${mission.number}: ${mission.title}\nType: ${mission.type} · Status: ${mission.status}`,
    `## Original request\n${mission.request}`,
    `## Description before the edit\n${spec.summary}`,
    `## Description after the edit\n${input.description}`,
    spec.acceptanceCriteria.length ? `## Acceptance criteria (unchanged)\n${spec.acceptanceCriteria.map((criterion, index) => `${index + 1}. ${criterion}`).join("\n")}` : "",
    spec.outOfScope.length ? `## Out of scope (unchanged)\n${spec.outOfScope.map((item) => `- ${item}`).join("\n")}` : "",
    pullRequest ? `## Work already done\nPull request #${pullRequest.number}: ${pullRequest.title}${pullRequest.files.length ? `\nFiles: ${pullRequest.files.slice(0, 40).join(", ")}` : ""}` : "## Work already done\n(none: no pull request yet)",
    input.answers.length ? `## The owner's answers to your questions on this edit\n${input.answers.map((entry) => `- Q: ${entry.question}\n  A: ${entry.answer}`).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
