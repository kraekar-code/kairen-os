/**
 * The live project brief of an idea session (the "New idea with Veqi"
 * conversation): fixed sections that Veqi fills through its `update_brief`
 * tool after each turn, and that the owner may edit by hand. A section edited
 * by hand is no longer overwritten by Veqi: its further `update_brief` calls
 * become pending proposals, shown in the thread with an Apply button.
 * Its Stack section is Veqi's proposal (`propose_stack`), one choice per
 * category with a one-sentence justification, which the owner validates
 * ('Validate stack') or asks to change in the conversation.
 *
 * Pure functions and types only, so the browser bundle can take them.
 */

export const BRIEF_SECTION_KEYS = ["vision", "problem", "target", "valueProposition", "businessModel", "mvpScope", "outOfScope", "selectedScreens", "longTermPlan", "openQuestions"] as const;

export type BriefSectionKey = (typeof BRIEF_SECTION_KEYS)[number];

/** text: one paragraph. list: one entry per line. milestones: the long-term plan, `BRIEF_MIN_MILESTONES` to `BRIEF_MAX_MILESTONES` entries. */
export type BriefSectionKind = "text" | "list" | "milestones";

export const BRIEF_SECTIONS: ReadonlyArray<{ key: BriefSectionKey; label: string; kind: BriefSectionKind; hint: string }> = [
  { key: "vision", label: "Vision", kind: "text", hint: "Where the product is going, in a sentence or two." },
  { key: "problem", label: "Problem", kind: "text", hint: "The problem the target has today." },
  { key: "target", label: "Target", kind: "text", hint: "Who it is for: the first users, as precisely as possible." },
  { key: "valueProposition", label: "Value proposition", kind: "text", hint: "Why the target would choose it over what they do today." },
  { key: "businessModel", label: "Business model", kind: "text", hint: "Who pays, for what, and roughly how much." },
  { key: "mvpScope", label: "MVP scope", kind: "list", hint: "The features of the first version, one per line." },
  { key: "outOfScope", label: "Out of scope", kind: "list", hint: "What the first version deliberately leaves out, one per line." },
  { key: "selectedScreens", label: "Selected screens", kind: "list", hint: "The screens kept from the mockups, one per line." },
  { key: "longTermPlan", label: "Long-term plan", kind: "milestones", hint: "3 to 6 milestones after the MVP, one per line, in order." },
  { key: "openQuestions", label: "Open questions", kind: "list", hint: "What is still undecided, one per line." },
];

/** What a section never filled shows, exactly. */
export const BRIEF_EMPTY_LABEL = "To discuss";

export const BRIEF_MIN_MILESTONES = 3;
export const BRIEF_MAX_MILESTONES = 6;
/** Caps of what one section holds. */
export const BRIEF_TEXT_CHARS = 2000;
export const BRIEF_ITEM_CHARS = 300;
export const BRIEF_MAX_ITEMS = 20;

export interface BriefSectionState {
  /** A text section's paragraph. */
  text?: string;
  /** A list or milestones section's entries. */
  items?: string[];
  /** Set once the owner edited the section by hand: Veqi then proposes instead of writing. */
  handEdited?: boolean;
  updatedAt: string;
}

/** A change Veqi proposed on a section the owner edited by hand; the owner applies it or leaves it. */
export interface BriefProposal {
  id: string;
  section: BriefSectionKey;
  text?: string;
  items?: string[];
  createdAt: string;
}

/** What a stack choice covers; database and payment only when the scope needs them. */
export const STACK_CATEGORIES = ["framework", "hosting", "database", "authentication", "payment"] as const;

export type StackCategory = (typeof STACK_CATEGORIES)[number];

export const STACK_CATEGORY_LABELS: Record<StackCategory, string> = { framework: "Framework", hosting: "Hosting", database: "Database", authentication: "Authentication", payment: "Payment" };

/** The categories every proposed stack covers. */
export const STACK_REQUIRED_CATEGORIES: readonly StackCategory[] = ["framework", "hosting"];

/** One choice of the stack: what it is, and why, in one sentence tied to the scope. */
export interface StackChoice {
  category: StackCategory;
  name: string;
  justification: string;
}

/** The Stack section: Veqi proposes it, the owner validates it ('Validate stack'); a new proposal needs a new validation. */
export interface BriefStack {
  choices: StackChoice[];
  validated: boolean;
  validatedAt?: string;
  updatedAt: string;
}

export interface ProjectBrief {
  sections: Partial<Record<BriefSectionKey, BriefSectionState>>;
  proposals: BriefProposal[];
  /** Absent until Veqi proposes a stack. */
  stack?: BriefStack;
}

/** A section's new value, already validated. */
export type BriefSectionValue = { text: string; items?: undefined } | { items: string[]; text?: undefined };

export interface BriefUpdate {
  section: BriefSectionKey;
  value: BriefSectionValue;
}

export const EMPTY_BRIEF: ProjectBrief = { sections: {}, proposals: [] };

/** Refused input of `update_brief` or of a hand edit; its message goes back to the model as the tool's error. */
export class BriefValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BriefValidationError";
  }
}

export function briefSection(key: BriefSectionKey) {
  const section = BRIEF_SECTIONS.find((candidate) => candidate.key === key);
  if (!section) throw new BriefValidationError(`Unknown brief section '${key}'`);
  return section;
}

export function isBriefSectionKey(value: unknown): value is BriefSectionKey {
  return typeof value === "string" && (BRIEF_SECTION_KEYS as readonly string[]).includes(value);
}

function cleanItems(value: unknown, what: string): string[] {
  if (!Array.isArray(value)) throw new BriefValidationError(`'${what}' must be an array of strings`);
  const items = value.map((item) => (typeof item === "string" ? item.trim().slice(0, BRIEF_ITEM_CHARS) : "")).filter(Boolean);
  if (items.length !== value.length) throw new BriefValidationError(`Every entry of '${what}' must be a non-empty string`);
  return items;
}

function milestonesError(count: number): BriefValidationError {
  return new BriefValidationError(`The long-term plan needs ${BRIEF_MIN_MILESTONES} to ${BRIEF_MAX_MILESTONES} milestones after the MVP; got ${count}. Merge or split milestones and call update_brief again.`);
}

/** Checks a section's value against its kind: a text section takes `text`, a list `items`, the long-term plan 3 to 6 `milestones`. */
export function parseBriefValue(section: BriefSectionKey, input: { text?: unknown; items?: unknown; milestones?: unknown }): BriefSectionValue {
  const { kind, label } = briefSection(section);
  if (kind === "text") {
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text) throw new BriefValidationError(`Section '${section}' (${label}) takes a non-empty 'content'`);
    return { text: text.slice(0, BRIEF_TEXT_CHARS) };
  }
  if (kind === "milestones") {
    const raw = input.milestones ?? input.items;
    if (raw === undefined) throw new BriefValidationError(`Section '${section}' (${label}) takes 'milestones', an array of ${BRIEF_MIN_MILESTONES} to ${BRIEF_MAX_MILESTONES} strings`);
    const items = cleanItems(raw, "milestones");
    if (items.length < BRIEF_MIN_MILESTONES || items.length > BRIEF_MAX_MILESTONES) throw milestonesError(items.length);
    return { items };
  }
  if (input.items === undefined) throw new BriefValidationError(`Section '${section}' (${label}) takes 'items', an array of strings`);
  const items = cleanItems(input.items, "items");
  if (items.length === 0) throw new BriefValidationError(`Section '${section}' (${label}) takes at least one item`);
  if (items.length > BRIEF_MAX_ITEMS) throw new BriefValidationError(`Section '${section}' (${label}) takes at most ${BRIEF_MAX_ITEMS} items`);
  return { items };
}

/** The arguments of an `update_brief` call, validated; throws `BriefValidationError` with what to fix. */
export function parseUpdateBrief(args: unknown): BriefUpdate {
  const record = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  const { section } = record;
  if (!isBriefSectionKey(section)) throw new BriefValidationError(`'section' must be one of ${BRIEF_SECTION_KEYS.join(", ")}`);
  return { section, value: parseBriefValue(section, { text: record.content, items: record.items, milestones: record.milestones }) };
}

/** A hand edit from the owner's form: a text section's paragraph, or one entry per line. */
export function parseBriefEdit(section: unknown, raw: string): BriefUpdate {
  if (!isBriefSectionKey(section)) throw new BriefValidationError("Unknown brief section");
  const { kind } = briefSection(section);
  if (kind === "text") return { section, value: parseBriefValue(section, { text: raw }) };
  const lines = raw
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
    .filter(Boolean);
  return { section, value: parseBriefValue(section, kind === "milestones" ? { milestones: lines } : { items: lines }) };
}

/** The `update_brief` tool as the model is offered it. */
export const UPDATE_BRIEF_TOOL = "update_brief";

export const UPDATE_BRIEF_PARAMETERS = {
  type: "object",
  properties: {
    section: { type: "string", enum: [...BRIEF_SECTION_KEYS], description: "The section to fill or update" },
    content: { type: "string", description: "For vision, problem, target, valueProposition and businessModel: the section's text" },
    items: { type: "array", items: { type: "string" }, maxItems: BRIEF_MAX_ITEMS, description: "For mvpScope, outOfScope, selectedScreens and openQuestions: the entries, one per feature, screen or question" },
    milestones: {
      type: "array",
      items: { type: "string" },
      minItems: BRIEF_MIN_MILESTONES,
      maxItems: BRIEF_MAX_MILESTONES,
      description: `For longTermPlan only: ${BRIEF_MIN_MILESTONES} to ${BRIEF_MAX_MILESTONES} milestones after the MVP, in order`,
    },
  },
  required: ["section"],
  additionalProperties: false,
} as const;

function sameValue(state: BriefSectionState | BriefProposal | undefined, value: BriefSectionValue): boolean {
  if (!state) return false;
  if (value.text !== undefined) return state.text === value.text;
  return JSON.stringify(state.items ?? []) === JSON.stringify(value.items);
}

/** What `applyBriefUpdate` did: wrote the section, or proposed the change because the owner edited it by hand. */
export type BriefUpdateOutcome = { outcome: "applied"; brief: ProjectBrief } | { outcome: "proposed"; brief: ProjectBrief; proposal: BriefProposal } | { outcome: "unchanged"; brief: ProjectBrief };

/**
 * Veqi's update of a section. A section the owner edited by hand keeps its
 * value: the change becomes a pending proposal (replacing an earlier one on
 * the same section) for the owner to apply.
 */
export function applyBriefUpdate(brief: ProjectBrief, update: BriefUpdate, at: string, newId: () => string): BriefUpdateOutcome {
  const current = brief.sections[update.section];
  if (sameValue(current, update.value)) return { outcome: "unchanged", brief };
  if (current?.handEdited) {
    const proposal: BriefProposal = { id: newId(), section: update.section, ...update.value, createdAt: at };
    return { outcome: "proposed", proposal, brief: { ...brief, proposals: [...brief.proposals.filter((candidate) => candidate.section !== update.section), proposal] } };
  }
  return { outcome: "applied", brief: { ...brief, sections: { ...brief.sections, [update.section]: { ...update.value, updatedAt: at } } } };
}

/** The owner's hand edit: the section takes the value and is flagged, and a pending proposal on it is dropped. */
export function editBriefSection(brief: ProjectBrief, update: BriefUpdate, at: string): ProjectBrief {
  return {
    ...brief,
    sections: { ...brief.sections, [update.section]: { ...update.value, handEdited: true, updatedAt: at } },
    proposals: brief.proposals.filter((proposal) => proposal.section !== update.section),
  };
}

/** The owner applies one of Veqi's proposals; the section stays flagged as the owner's. Undefined when the proposal is gone. */
export function applyBriefProposal(brief: ProjectBrief, proposalId: string, at: string): ProjectBrief | undefined {
  const proposal = brief.proposals.find((candidate) => candidate.id === proposalId);
  if (!proposal) return undefined;
  const value: BriefSectionValue = proposal.text !== undefined ? { text: proposal.text } : { items: proposal.items ?? [] };
  return {
    ...brief,
    sections: { ...brief.sections, [proposal.section]: { ...value, handEdited: true, updatedAt: at } },
    proposals: brief.proposals.filter((candidate) => candidate.id !== proposalId),
  };
}

/** Whether a section holds something: text, or at least one entry. */
export function isBriefSectionFilled(brief: ProjectBrief | undefined, key: BriefSectionKey): boolean {
  const state = brief?.sections[key];
  return Boolean(state?.text?.trim() || (state?.items && state.items.some((item) => item.trim())));
}

/** The sections "Brief ready" waits for. */
export const BRIEF_READY_SECTIONS: readonly BriefSectionKey[] = ["vision", "target", "mvpScope", "selectedScreens"];

/** "Brief ready": Vision, Target, MVP scope and at least one selected screen are all filled, and the owner validated the stack. */
export function isBriefReady(brief: ProjectBrief | undefined): boolean {
  return BRIEF_READY_SECTIONS.every((key) => isBriefSectionFilled(brief, key)) && isStackValidated(brief);
}

/** What "Brief ready" still waits for, by label: its empty sections, then 'Validated stack'. */
export function briefReadyMissing(brief: ProjectBrief | undefined): string[] {
  const missing = BRIEF_READY_SECTIONS.filter((key) => !isBriefSectionFilled(brief, key)).map((key) => briefSection(key).label);
  return isStackValidated(brief) ? missing : [...missing, "Validated stack"];
}

// ----- stack ---------------------------------------------------------------------------

/** The `propose_stack` tool as the model is offered it. */
export const PROPOSE_STACK_TOOL = "propose_stack";

/** Caps of a stack choice. */
export const STACK_NAME_CHARS = 60;
export const STACK_JUSTIFICATION_CHARS = 300;

/** The defaults Veqi starts from; any departure is justified. */
export const STACK_DEFAULTS: Record<Exclude<StackCategory, "payment">, string> = { framework: "Next.js", hosting: "Vercel", database: "Postgres (Neon)", authentication: "Auth.js or Neon Auth" };

/** The database rule of Veqi's stack proposal, quoted in its prompt. */
export const STACK_DATABASE_RULE = "Propose a database only if the MVP scope stores data (accounts, records, content users create, orders): a scope that stores no data, such as a showcase site, gets no database choice at all.";

export const PROPOSE_STACK_PARAMETERS = {
  type: "object",
  properties: {
    choices: {
      type: "array",
      minItems: STACK_REQUIRED_CATEGORIES.length,
      maxItems: STACK_CATEGORIES.length,
      description: "One choice per category, each category at most once",
      items: {
        type: "object",
        properties: {
          category: { type: "string", enum: [...STACK_CATEGORIES] },
          name: { type: "string", description: "The technology's name, without commas, e.g. Next.js" },
          justification: { type: "string", description: "One sentence tying the choice to the scope; says why when it departs from the default" },
        },
        required: ["category", "name", "justification"],
        additionalProperties: false,
      },
    },
  },
  required: ["choices"],
  additionalProperties: false,
} as const;

function oneSentence(value: unknown, what: string): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!text) throw new BriefValidationError(`${what} takes a non-empty one-sentence 'justification'`);
  if (text.length > STACK_JUSTIFICATION_CHARS) throw new BriefValidationError(`${what}: the justification is one sentence of at most ${STACK_JUSTIFICATION_CHARS} characters`);
  return text;
}

/** The arguments of a `propose_stack` call, validated; throws `BriefValidationError` with what to fix. */
export function parseProposeStack(args: unknown): StackChoice[] {
  const record = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  if (!Array.isArray(record.choices) || record.choices.length === 0) throw new BriefValidationError("'choices' must be a non-empty array of { category, name, justification }");
  const choices: StackChoice[] = [];
  for (const raw of record.choices as unknown[]) {
    const entry = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const { category } = entry;
    if (typeof category !== "string" || !(STACK_CATEGORIES as readonly string[]).includes(category)) throw new BriefValidationError(`Every choice's 'category' must be one of ${STACK_CATEGORIES.join(", ")}`);
    if (choices.some((choice) => choice.category === category)) throw new BriefValidationError(`'${category}' appears twice: give one choice per category`);
    const name = typeof entry.name === "string" ? entry.name.replace(/\s+/g, " ").trim() : "";
    if (!name) throw new BriefValidationError(`The ${category} choice takes a non-empty 'name'`);
    if (name.includes(",")) throw new BriefValidationError(`The ${category} choice's name may not contain a comma: name one technology`);
    if (name.length > STACK_NAME_CHARS) throw new BriefValidationError(`The ${category} choice's name takes at most ${STACK_NAME_CHARS} characters`);
    choices.push({ category: category as StackCategory, name, justification: oneSentence(entry.justification, `The ${category} choice`) });
  }
  const missing = STACK_REQUIRED_CATEGORIES.filter((category) => !choices.some((choice) => choice.category === category));
  if (missing.length > 0) throw new BriefValidationError(`The stack must cover ${missing.join(" and ")}`);
  return [...choices].sort((a, b) => STACK_CATEGORIES.indexOf(a.category) - STACK_CATEGORIES.indexOf(b.category));
}

/** Veqi's (new) stack proposal: it replaces the previous one, and waits for the owner's validation again when it differs. */
export function applyStackProposal(brief: ProjectBrief, choices: StackChoice[], at: string): { outcome: "applied" | "unchanged"; brief: ProjectBrief } {
  if (brief.stack && JSON.stringify(brief.stack.choices) === JSON.stringify(choices)) return { outcome: "unchanged", brief };
  return { outcome: "applied", brief: { ...brief, stack: { choices, validated: false, updatedAt: at } } };
}

/** 'Validate stack': the owner validates the proposed stack. Undefined when there is none to validate. */
export function validateBriefStack(brief: ProjectBrief, at: string): ProjectBrief | undefined {
  if (!brief.stack || brief.stack.choices.length === 0) return undefined;
  if (brief.stack.validated) return brief;
  return { ...brief, stack: { ...brief.stack, validated: true, validatedAt: at } };
}

export function isStackValidated(brief: ProjectBrief | undefined): boolean {
  return Boolean(brief?.stack?.validated && brief.stack.choices.length > 0);
}

/**
 * The project's Technology field at launch: the validated choices' names,
 * joined by commas (`ProjectInput.techStack`). Undefined while the stack is
 * not validated.
 */
export function briefTechStack(brief: ProjectBrief | undefined): string | undefined {
  if (!isStackValidated(brief)) return undefined;
  return brief!.stack!.choices.map((choice) => choice.name).join(",");
}

/** The sections still 'To discuss', in panel order. */
export function briefGaps(brief: ProjectBrief | undefined): BriefSectionKey[] {
  return BRIEF_SECTION_KEYS.filter((key) => !isBriefSectionFilled(brief, key));
}

/** A section as text: its paragraph, its entries one per line, or exactly 'To discuss'. */
export function briefSectionText(brief: ProjectBrief | undefined, key: BriefSectionKey): string {
  if (!isBriefSectionFilled(brief, key)) return BRIEF_EMPTY_LABEL;
  const state = brief?.sections[key];
  return state?.text ?? (state?.items ?? []).join("\n");
}

/** The brief as Veqi reads it in its prompt: each section's content, the hand-edited ones marked, the gaps listed. */
export function briefPromptSection(brief: ProjectBrief | undefined): string {
  const lines = BRIEF_SECTIONS.map(({ key, label }) => {
    const state = brief?.sections[key];
    const text = briefSectionText(brief, key).replace(/\n/g, " | ");
    return `- ${key} (${label})${state?.handEdited ? " [edited by the owner]" : ""}: ${text}`;
  });
  const gaps = briefGaps(brief);
  const stack = brief?.stack;
  const stackStatus = !stack ? "not proposed yet" : stack.validated ? "validated by the owner" : "proposed, waiting for the owner's 'Validate stack'";
  return [
    "Current brief:",
    ...lines,
    `- stack (Stack): ${stackStatus}`,
    ...(stack?.choices ?? []).map((choice) => `  - ${choice.category}: ${choice.name} (${choice.justification})`),
    gaps.length > 0 ? `Sections still '${BRIEF_EMPTY_LABEL}': ${gaps.join(", ")}. Steer your questions toward them, one or two at a time.` : "Every section of the brief is filled.",
  ].join("\n");
}
