/**
 * The Flags page of a project: the feature flags a managed app declares on
 * its repository, read on the default branch (QA) and on the production
 * branch, and the owner's toggle, a commit of the flag's file on the default
 * branch with only `enabled` changed: for one environment (`FlagValue`) when
 * the project has a production branch, for every environment otherwise.
 */
import { orderedFlagGroups } from "./domain/flag-groups";
import { enabledFieldOf, flagValueOf, type FlagEnvironment, type FlagValue } from "./domain/flag-value";
import { flagNameError, type FlagAdditionProposal, type FlagGroup, type FlagGroupProposal } from "./domain/types";
import { FEATURE_FLAGS_DIR, FEATURE_FLAGS_FILE, featureFlagPath } from "./feature-flag-check";
import type { GitHubPort } from "./github/port";
import { errorMessage } from "@/lib/error-message";

/** A flag's value on a branch; `absent` when the branch does not declare it. */
export type FlagState = "on" | "off" | "absent";

/**
 * A sub-option a flag declares in its `subOptions` field, one level deep
 * (`"subOptions": { "recurring-only": { "enabled": false, "description": "…" } }`):
 * its own `enabled`, read and toggled like a flag's.
 */
export interface FlagSubOption {
  name: string;
  value: FlagValue;
  description?: string;
}

/** What a flag's entry declares besides its file: its value, its description and its sub-options. */
export interface FlagDetails {
  value: FlagValue;
  description?: string;
  subOptions: FlagSubOption[];
}

/** A flag declared on a branch: its value in each environment, and the file that holds it. */
export interface BranchFlag extends FlagDetails {
  name: string;
  /** Its own `feature-flags/<name>.json`, or the legacy `feature-flags.json`. */
  path: string;
}

/** A GitHub read that failed, naming the file or the branch involved. */
export class FlagReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FlagReadError";
  }
}

function jsonObject(content: string, path: string): Record<string, unknown> {
  let parsed: unknown = {};
  if (content.trim() !== "") {
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error(`${path} is not valid JSON`);
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error(`${path} is not a JSON object`);
  return parsed as Record<string, unknown>;
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function descriptionOf(entry: Record<string, unknown>): { description?: string } {
  const description = typeof entry.description === "string" ? entry.description.trim() : "";
  return description ? { description } : {};
}

const byName = <T extends { name: string }>(a: T, b: T) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** A flag's entry (its own file, or its object in `feature-flags.json`): value, description, and sub-options with a valid flag name, sorted by name. */
export function flagDetailsOf(entry: Record<string, unknown>): FlagDetails {
  const subOptions = Object.entries(objectOf(entry.subOptions) ?? {})
    .filter(([name]) => !flagNameError(name, "A sub-option"))
    .map(([name, option]): FlagSubOption => {
      const object = objectOf(option) ?? {};
      return { name, value: flagValueOf(object.enabled), ...descriptionOf(object) };
    })
    .sort(byName);
  return { value: flagValueOf(entry.enabled), ...descriptionOf(entry), subOptions };
}

/** The value a flag's own file holds (`{ "enabled": true }`, or `{ "enabled": { "qa": true, "production": false } }`). */
export function parseFlagFile(content: string, path = "the flag file"): FlagValue {
  return parseFlagDetails(content, path).value;
}

/** Everything a flag's own file declares (`flagDetailsOf`). */
export function parseFlagDetails(content: string, path = "the flag file"): FlagDetails {
  return flagDetailsOf(jsonObject(content, path));
}

/** Everything each entry of the legacy `feature-flags.json` declares, by name (`flagDetailsOf`). */
export function parseLegacyRegistryDetails(content: string): Record<string, FlagDetails> {
  const entries = jsonObject(content, FEATURE_FLAGS_FILE);
  return Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, flagDetailsOf(objectOf(entry) ?? {})]));
}

/** The flag name of a `feature-flags/` entry, undefined for anything but a `.json` file. */
export function flagNameOfFile(fileName: string): string | undefined {
  return fileName.endsWith(".json") && fileName.length > ".json".length ? fileName.slice(0, -".json".length) : undefined;
}

/**
 * Every flag of a branch, sorted by name: its own files, then the legacy
 * registry's entries for the flags without one (an own file wins, as
 * `activateFlags` writes it first).
 */
export function mergeFlags(own: Record<string, FlagValue | FlagDetails>, legacy: Record<string, FlagValue | FlagDetails>): BranchFlag[] {
  const details = (entry: FlagValue | FlagDetails): FlagDetails => ("value" in entry ? entry : { value: entry, subOptions: [] });
  const flags = new Map<string, BranchFlag>();
  for (const [name, entry] of Object.entries(legacy)) flags.set(name, { name, ...details(entry), path: FEATURE_FLAGS_FILE });
  for (const [name, entry] of Object.entries(own)) flags.set(name, { name, ...details(entry), path: featureFlagPath(name) });
  return [...flags.values()].sort(byName);
}

/** A flag's value in `environment` among a branch's flags. */
export function flagState(flags: readonly BranchFlag[], name: string, environment: FlagEnvironment): FlagState {
  const flag = flags.find((candidate) => candidate.name === name);
  return flag ? (flag.value[environment] ? "on" : "off") : "absent";
}

/**
 * Reads every flag `branch` declares, in `feature-flags/*.json` and in
 * `feature-flags.json`. A branch without either declares none. Rejects with a
 * FlagReadError naming the file or the branch when GitHub fails or a file is
 * not a JSON object.
 */
export async function readBranchFlags(github: GitHubPort, branch: string): Promise<BranchFlag[]> {
  return (await readBranchFlagFiles(github, branch)).flags;
}

/** `readBranchFlags`, with the raw content of every flag file read (`feature-flags/*.json`, then `feature-flags.json`). */
export async function readBranchFlagFiles(github: GitHubPort, branch: string): Promise<{ flags: BranchFlag[]; files: Array<{ path: string; content: string }> }> {
  const files: Array<{ path: string; content: string }> = [];
  const read = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      throw new FlagReadError(`Could not read ${what} on ${branch}: ${errorMessage(error)}`);
    }
  };
  const entries = await read(`${FEATURE_FLAGS_DIR}/`, () => github.listDirectory(FEATURE_FLAGS_DIR, branch));
  const own: Record<string, FlagDetails> = {};
  for (const entry of entries) {
    const name = flagNameOfFile(entry);
    if (!name) continue;
    const path = featureFlagPath(name);
    const file = await read(path, () => github.getFile(path, branch));
    if (file) {
      own[name] = await read(path, async () => parseFlagDetails(file.content, path));
      files.push({ path, content: file.content });
    }
  }
  const registry = await read(FEATURE_FLAGS_FILE, () => github.getFile(FEATURE_FLAGS_FILE, branch));
  const legacy = registry ? await read(FEATURE_FLAGS_FILE, async () => parseLegacyRegistryDetails(registry.content)) : {};
  if (registry) files.push({ path: FEATURE_FLAGS_FILE, content: registry.content });
  return { flags: mergeFlags(own, legacy), files };
}

/** The value after a toggle to `enabled`: in `environment` only, or in every environment without one. */
export function toggledValue(value: FlagValue, enabled: boolean, environment?: FlagEnvironment): FlagValue {
  return environment ? { ...value, [environment]: enabled } : { qa: enabled, production: enabled };
}

/** A flag's entry with `enabled` set to `value`, or only sub-option `option`'s `enabled`: every other field kept. */
function toggledEntry(entry: Record<string, unknown>, value: FlagValue, option?: string): Record<string, unknown> {
  if (option === undefined) return { ...entry, enabled: enabledFieldOf(value) };
  const options = objectOf(entry.subOptions) ?? {};
  return { ...entry, subOptions: { ...options, [option]: { ...objectOf(options[option]), enabled: enabledFieldOf(value) } } };
}

/** A flag's own file with `enabled` set to `value` (`enabledFieldOf`), or sub-option `option`'s, every other field kept. */
export function toggledFlagFile(content: string, value: FlagValue, option?: string): string {
  return `${JSON.stringify(toggledEntry(jsonObject(content, "the flag file"), value, option), null, 2)}\n`;
}

/** `feature-flags.json` with `enabled` set to `value` on `flag`'s entry (or its sub-option `option`), its other fields and every other entry kept. */
export function toggledLegacyRegistry(content: string, flag: string, value: FlagValue, option?: string): string {
  const entries = jsonObject(content, FEATURE_FLAGS_FILE);
  return `${JSON.stringify({ ...entries, [flag]: toggledEntry(objectOf(entries[flag]) ?? {}, value, option) }, null, 2)}\n`;
}

/** How a toggle names a sub-option in its commit and activity: `billing-invoicing/recurring-only`. */
export function subOptionLabel(flag: string, option: string): string {
  return `${flag}/${option}`;
}

const ENVIRONMENT_LABEL: Record<FlagEnvironment, string> = { qa: "QA", production: "production" };

/** The commit message of a toggle: `Turn footage-edit on`, or `Turn footage-edit on in QA` for one environment. */
export function toggleCommitMessage(flag: string, enabled: boolean, environment?: FlagEnvironment): string {
  return `Turn ${flag} ${enabled ? "on" : "off"}${environment ? ` in ${ENVIRONMENT_LABEL[environment]}` : ""}`;
}

/** The activity line of a toggle, with who did it: `Turned footage-edit on in QA — by Ada`. */
export function toggleActivityMessage(flag: string, enabled: boolean, by: string, environment?: FlagEnvironment): string {
  return `Turned ${flag} ${enabled ? "on" : "off"}${environment ? ` in ${ENVIRONMENT_LABEL[environment]}` : ""} — by ${by}`;
}

/** The next content of the file holding `flag`, for its value (or its sub-option `option`'s) to become `value`. */
export function toggledContent(flag: BranchFlag, content: string, value: FlagValue, option?: string): string {
  return flag.path === FEATURE_FLAGS_FILE ? toggledLegacyRegistry(content, flag.name, value, option) : toggledFlagFile(content, value, option);
}

/** What a toggle checks the page was loaded against: the repository and its default branch, `acme/storefront@main`. */
export function featureFlagsRepositoryKey(repository: { owner: string; name: string; defaultBranch: string }): string {
  return `${repository.owner}/${repository.name}@${repository.defaultBranch}`;
}

/** What the Flags page shows of a flag or a sub-option: its values on each branch. */
export interface FlagStateRow {
  name: string;
  /** The `description` its entry declares. */
  description?: string;
  /** Its QA value, on the default branch. */
  qa: "on" | "off";
  /** Only with a production branch: what production runs, the production value on the production branch. */
  production?: FlagState;
  /** Only with a production branch: the production value on the default branch, which production gets at the next release. */
  plannedProduction?: "on" | "off";
  /** A production branch exists and the next release changes what production runs. */
  pendingRelease: boolean;
}

/** One row of the Flags page: a flag, with its sub-options nested under it. */
export interface FeatureFlagRow extends FlagStateRow {
  /** The deliverable whose release flag it is. */
  deliverable?: string;
  /** It is the release flag of a complete deliverable no release has activated yet (`pendingActivationFlags`). */
  pendingActivation?: boolean;
  subOptions: FlagStateRow[];
}

export type FeatureFlagsView =
  | { status: "no-repository" }
  | { status: "error"; message: string }
  | {
      status: "ok";
      repository: string;
      defaultBranch: string;
      productionBranch?: string;
      rows: FeatureFlagRow[];
      /** The owner's macro-feature groups (`Project.flagGroups`), in their order. */
      groups: FlagGroup[];
      /** The Release Manager's pending regrouping (`Project.flagGroupProposal`), only while it still names flags the default branch declares, each in one group. */
      proposal?: FlagGroupProposal;
      /** The Release Manager's pending flag additions from "Refresh feature flags" (`Project.flagAdditionProposal`), only while it still fits the flags the default branch declares (`parseFlagAdditionProposal`). */
      additionProposal?: FlagAdditionProposal;
      /** The project revision the page was loaded at, which a group edit is checked against. */
      revision: number;
    };

function stateRow(name: string, value: FlagValue, description: string | undefined, production: FlagState | undefined): FlagStateRow {
  const planned = value.production ? "on" : "off";
  return {
    name,
    ...(description ? { description } : {}),
    qa: value.qa ? "on" : "off",
    ...(production ? { production, plannedProduction: planned } : {}),
    pendingRelease: production !== undefined && production !== planned,
  };
}

/**
 * The Flags page's rows: the default branch's flags and their sub-options,
 * their production value, the deliverable each gates, and whether it waits
 * for the next release to be activated (`pendingActivation`, flag names).
 */
export function featureFlagRows(qa: readonly BranchFlag[], production: readonly BranchFlag[] | undefined, deliverables: ReadonlyArray<{ name: string; releaseFlag?: string | null }>, pendingActivation: ReadonlySet<string> = new Set()): FeatureFlagRow[] {
  return qa.map((flag) => {
    const onProduction = production?.find((candidate) => candidate.name === flag.name);
    const deliverable = deliverables.find((candidate) => candidate.releaseFlag === flag.name)?.name;
    const subOptions = flag.subOptions.map((option) => {
      const prod = production ? onProduction?.subOptions.find((candidate) => candidate.name === option.name) : undefined;
      return stateRow(option.name, option.value, option.description, production ? (prod ? (prod.value.production ? "on" : "off") : "absent") : undefined);
    });
    return {
      ...stateRow(flag.name, flag.value, flag.description, production ? flagState(production, flag.name, "production") : undefined),
      ...(deliverable ? { deliverable } : {}),
      ...(pendingActivation.has(flag.name) ? { pendingActivation: true } : {}),
      subOptions,
    };
  });
}

/** The Flags page's registry: each macro-feature group with its flags the default branch declares, then the Ungrouped flags. */
export interface FlagRegistry {
  groups: Array<{ group: FlagGroup; rows: FeatureFlagRow[] }>;
  ungrouped: FeatureFlagRow[];
}

/**
 * Sorts the rows into the owner's groups, in the groups' order and each
 * group's own; a flag a group names that the default branch does not declare
 * is left out, and a flag in no group is Ungrouped (in the rows' order).
 */
export function flagRegistry(rows: readonly FeatureFlagRow[], groups: readonly FlagGroup[]): FlagRegistry {
  const byFlag = new Map(rows.map((row) => [row.name, row]));
  const grouped = new Set<string>();
  return {
    groups: orderedFlagGroups(groups).map((group) => ({
      group,
      rows: group.flags.flatMap((name) => {
        const row = byFlag.get(name);
        if (!row || grouped.has(name)) return [];
        grouped.add(name);
        return [row];
      }),
    })),
    ungrouped: rows.filter((row) => !grouped.has(row.name)),
  };
}
