/**
 * The owner's "Refresh feature flags" on the Flags page: the Release
 * Manager's proposal of flags to add (a new `feature-flags/<name>.json`) or
 * to extend with sub-options (in the file that holds the flag), judged by a
 * strict parser, and the file contents and macro-feature groups an accepted
 * proposal writes. Nothing here reads or writes GitHub.
 */
import { FLAG_GROUP_NAME_MAX_LENGTH, orderedFlagGroups } from "./domain/flag-groups";
import { flagNameError, type FlagGroup, type ProposedFlagChange } from "./domain/types";
import { FEATURE_FLAGS_FILE, featureFlagPath } from "./feature-flag-check";

/** Changes a proposal holds at most: past that, the analysis is rejected rather than trimmed. */
export const FLAG_ADDITION_MAX_CHANGES = 20;
/** Sub-options one change adds at most. */
export const FLAG_ADDITION_MAX_SUB_OPTIONS = 10;
const DESCRIPTION_MAX_LENGTH = 300;
const RATIONALE_MAX_LENGTH = 400;

/** What the parser checks a change against: the flags the default branch declares, each with the file holding it and its sub-options. */
export interface DeclaredFlag {
  name: string;
  path: string;
  subOptions: ReadonlyArray<{ name: string }>;
}

export type FlagAdditionProposalResult = { ok: true; changes: ProposedFlagChange[]; rationale: string } | { ok: false; reason: string };

const clean = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

const recordOf = (value: unknown): Record<string, unknown> | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);

/**
 * Judges the Release Manager's proposal (or a stored one, again before it is
 * applied) against the declared flags, and rejects it whole on the first
 * fault: an unknown kind, an invalid flag or sub-option name, an addition of
 * a flag already declared, a modification of one that is not, a sub-option
 * the flag already has, a file other than the one the change must write, a
 * flag named twice, or more than `FLAG_ADDITION_MAX_CHANGES` changes. No
 * change at all is a valid answer: nothing is missing.
 */
export function parseFlagAdditionProposal(value: unknown, declared: readonly DeclaredFlag[]): FlagAdditionProposalResult {
  const reject = (reason: string): FlagAdditionProposalResult => ({ ok: false, reason });
  const source = recordOf(value);
  if (!source || !Array.isArray(source.changes)) return reject("changes must be a list");
  if (source.changes.length > FLAG_ADDITION_MAX_CHANGES) return reject(`more than ${FLAG_ADDITION_MAX_CHANGES} changes`);
  const byName = new Map(declared.map((flag) => [flag.name, flag]));
  const seen = new Set<string>();
  const changes: ProposedFlagChange[] = [];
  for (const [index, raw] of source.changes.entries()) {
    const entry = recordOf(raw);
    if (!entry) return reject(`change ${index + 1} is not an object`);
    const { kind, flag, file } = entry;
    if (kind !== "add" && kind !== "modify") return reject(`change ${index + 1} has an unknown kind ${String(kind)}`);
    const invalid = flagNameError(flag, `Change ${index + 1}'s flag`);
    if (invalid) return reject(invalid);
    const name = flag as string;
    if (seen.has(name)) return reject(`flag ${name} is changed twice`);
    seen.add(name);
    const current = byName.get(name);
    if (kind === "add" && current) return reject(`flag ${name} is already declared in ${current.path}`);
    if (kind === "modify" && !current) return reject(`flag ${name} is not declared on the default branch`);
    const expected = current ? current.path : featureFlagPath(name);
    if (file !== expected) return reject(`change of ${name} writes ${String(file)}, not ${expected}`);
    if (!Array.isArray(entry.subOptions)) return reject(`change of ${name} has no sub-option list`);
    if (entry.subOptions.length > FLAG_ADDITION_MAX_SUB_OPTIONS) return reject(`change of ${name} adds more than ${FLAG_ADDITION_MAX_SUB_OPTIONS} sub-options`);
    const subOptions: ProposedFlagChange["subOptions"] = [];
    for (const rawOption of entry.subOptions) {
      const option = recordOf(rawOption);
      const optionInvalid = flagNameError(option?.name, `A sub-option of ${name}`);
      if (!option || optionInvalid) return reject(optionInvalid ?? `a sub-option of ${name} is not an object`);
      const optionName = option.name as string;
      if (subOptions.some((candidate) => candidate.name === optionName)) return reject(`sub-option ${name}/${optionName} is proposed twice`);
      if (current?.subOptions.some((candidate) => candidate.name === optionName)) return reject(`sub-option ${name}/${optionName} is already declared`);
      subOptions.push({ name: optionName, description: clean(option.description).slice(0, DESCRIPTION_MAX_LENGTH) });
    }
    if (kind === "modify" && subOptions.length === 0) return reject(`change of ${name} adds no sub-option`);
    const description = kind === "add" ? clean(entry.description).slice(0, DESCRIPTION_MAX_LENGTH) : "";
    if (kind === "add" && !description) return reject(`added flag ${name} has no description`);
    const group = kind === "add" ? clean(entry.group) : "";
    if (group.length > FLAG_GROUP_NAME_MAX_LENGTH) return reject(`added flag ${name} names a group longer than ${FLAG_GROUP_NAME_MAX_LENGTH} characters`);
    changes.push({ kind, flag: name, file: expected, description, subOptions, group });
  }
  const why = clean(source.rationale);
  return { ok: true, changes, rationale: why.length > RATIONALE_MAX_LENGTH ? `${why.slice(0, RATIONALE_MAX_LENGTH - 1).trimEnd()}…` : why };
}

/**
 * The entry of a flag or sub-option the analysis found already implemented:
 * on, so declaring it changes nothing for the product's users.
 */
function newEntry(description: string): Record<string, unknown> {
  return { enabled: true, ...(description ? { description } : {}) };
}

function withSubOptions(entry: Record<string, unknown>, subOptions: ProposedFlagChange["subOptions"]): Record<string, unknown> {
  if (subOptions.length === 0) return entry;
  const existing = recordOf(entry.subOptions) ?? {};
  return { ...entry, subOptions: { ...existing, ...Object.fromEntries(subOptions.map((option) => [option.name, newEntry(option.description)])) } };
}

function jsonObjectOf(content: string, path: string): Record<string, unknown> {
  let parsed: unknown = {};
  try {
    parsed = content.trim() === "" ? {} : JSON.parse(content);
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
  const object = recordOf(parsed);
  if (!object) throw new Error(`${path} is not a JSON object`);
  return object;
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * The next content of `file` after the changes that write it: a new flag
 * file for an addition (`current` undefined), or the flag's file, or
 * `feature-flags.json`, with the proposed sub-options added and every other
 * field and entry kept.
 */
export function flagChangeContent(file: string, current: string | undefined, changes: readonly ProposedFlagChange[]): string {
  if (file === FEATURE_FLAGS_FILE) {
    const entries = jsonObjectOf(current ?? "", file);
    for (const change of changes) entries[change.flag] = withSubOptions(recordOf(entries[change.flag]) ?? {}, change.subOptions);
    return json(entries);
  }
  const [change] = changes;
  if (change.kind === "add") return json(withSubOptions(newEntry(change.description), change.subOptions));
  return json(withSubOptions(jsonObjectOf(current ?? "", file), change.subOptions));
}

/** The commit message of the changes writing one file: `Add feature flag billing-export` or `Add sub-options csv, pdf to billing-export`. */
export function flagChangeCommitMessage(changes: readonly ProposedFlagChange[]): string {
  if (changes.length === 1) {
    const [change] = changes;
    if (change.kind === "add") return `Add feature flag ${change.flag}`;
    return `Add ${change.subOptions.length === 1 ? "sub-option" : "sub-options"} ${change.subOptions.map((option) => option.name).join(", ")} to ${change.flag}`;
  }
  return `Add sub-options to ${changes.map((change) => change.flag).join(", ")}`;
}

/** The changes grouped by the file each writes, in the proposal's order. */
export function changesByFile(changes: readonly ProposedFlagChange[]): Map<string, ProposedFlagChange[]> {
  const files = new Map<string, ProposedFlagChange[]>();
  for (const change of changes) files.set(change.file, [...(files.get(change.file) ?? []), change]);
  return files;
}

/**
 * The macro-feature groups once the added flags are in the group their
 * change names (case aside), last in it; a group no one has yet is created,
 * last in the order. A flag already in a group stays where it is.
 */
export function groupsWithAddedFlags(groups: readonly FlagGroup[], changes: readonly ProposedFlagChange[], newId: () => string): FlagGroup[] {
  const next = orderedFlagGroups(groups).map((group) => ({ ...group, flags: [...group.flags] }));
  for (const change of changes) {
    if (change.kind !== "add" || !change.group || next.some((group) => group.flags.includes(change.flag))) continue;
    const target = next.find((group) => group.name.toLowerCase() === change.group.toLowerCase());
    if (target) target.flags.push(change.flag);
    else next.push({ id: newId(), name: change.group, order: next.length, flags: [change.flag] });
  }
  return next;
}
