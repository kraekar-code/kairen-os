/**
 * The feature flag a breaking mission must register, checked deterministically
 * on the files of its pull request. A missing or enabled entry blocks the merge:
 * Code Review sends the pull request back with the remark.
 */
import type { DiffFile } from "./design-colors";
import type { Deliverable, Mission } from "./domain/types";

/** The legacy registry, at the repository root: `{ "<flag-name>": { "enabled": false } }`. Still read and written for the flags it holds. */
export const FEATURE_FLAGS_FILE = "feature-flags.json";

/** Where each flag is registered on its own, at the repository root: `feature-flags/<flag-name>.json` holding `{ "enabled": false }`. */
export const FEATURE_FLAGS_DIR = "feature-flags";

/**
 * A flag's own file. One file per flag means two pull requests that each add
 * a flag never touch the same file, so they cannot conflict over it.
 */
export function featureFlagPath(flagName: string): string {
  return `${FEATURE_FLAGS_DIR}/${flagName}.json`;
}

export interface FeatureFlagProblem {
  flagName: string;
  kind: "missing" | "enabled" | "unverified";
  /** `head`: judged on the registry read at the pull request head, its diff not touching it. Only an unverified remark reads differently. */
  at?: "head";
}

/** A registry file that could not be read at the pull request head (the GitHub read failed). */
export const UNREADABLE_AT_HEAD = { unreadable: true } as const;

/** A registry file's content at the pull request head: its text, undefined when it does not exist, or `UNREADABLE_AT_HEAD`. */
export type HeadFlagFile = string | undefined | typeof UNREADABLE_AT_HEAD;

/**
 * The flag a mission's change is gated behind: its own when it is breaking,
 * else the release flag of the deliverable it belongs to. Undefined: nothing
 * gates it. Shaped as a breaking spec, for `findFeatureFlagProblem` and
 * `unverifiedFeatureFlag`.
 */
export function missionFlagGate(
  mission: Pick<Mission, "number" | "spec">,
  deliverables: readonly Pick<Deliverable, "missionNumbers" | "releaseFlag">[],
): { breaking: true; flagName: string } | undefined {
  if (mission.spec?.breaking && mission.spec.flagName) return { breaking: true, flagName: mission.spec.flagName };
  const releaseFlag = deliverables.find((deliverable) => deliverable.releaseFlag && deliverable.missionNumbers.includes(mission.number))?.releaseFlag;
  return releaseFlag ? { breaking: true, flagName: releaseFlag } : undefined;
}

/** The problem for a breaking mission whose pull request files could not be fetched: the flag cannot be verified, so the gate stays closed. */
export function unverifiedFeatureFlag(mission: { breaking?: boolean; flagName?: string }): FeatureFlagProblem | undefined {
  return mission.breaking && mission.flagName ? { flagName: mission.flagName, kind: "unverified" } : undefined;
}

/** The lines of the file after the change that the patch shows: added and unchanged ones. */
function newSideOf(patch: string): string {
  return patch
    .split("\n")
    .filter((raw) => raw.startsWith("+") || raw.startsWith(" "))
    .map((raw) => raw.slice(1))
    .join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whether the pull request files register `flagName` with `enabled: false`,
 * in its own `feature-flags/<flag-name>.json` or as an entry of the legacy
 * `feature-flags.json`; undefined when they do. Only breaking missions are
 * checked: a non-breaking one (or one without a flag name) has no problem.
 */
export function findFeatureFlagProblem(files: readonly DiffFile[], mission: { breaking?: boolean; flagName?: string }): FeatureFlagProblem | undefined {
  if (!mission.breaking || !mission.flagName) return undefined;
  const flagName = mission.flagName;
  const verdict = (body: string): FeatureFlagProblem | undefined => disabledVerdict(flagName, body);
  const own = files.find((file) => file.filename === featureFlagPath(flagName) && file.patch);
  if (own) return verdict(newSideOf(own.patch!));
  const entry = new RegExp(`"${escapeRegExp(flagName)}"\\s*:\\s*\\{([^{}]*)\\}`);
  for (const file of files) {
    if (file.filename !== FEATURE_FLAGS_FILE || !file.patch) continue;
    const body = entry.exec(newSideOf(file.patch))?.[1];
    if (body === undefined) continue;
    return verdict(body);
  }
  return { flagName, kind: "missing" };
}

/** A registration's body judged: undefined when it holds `"enabled": false`, else the flag is enabled. */
function disabledVerdict(flagName: string, body: string): FeatureFlagProblem | undefined {
  return /"enabled"\s*:\s*false\b/.test(body) ? undefined : { flagName, kind: "enabled" };
}

/**
 * Whether the pull request files touch a registry `flagName` can be registered
 * in: its own file or the legacy `feature-flags.json`. When they do, the diff
 * decides (`findFeatureFlagProblem`); when they do not, the registry at the
 * pull request head does (`findHeadFeatureFlagProblem`).
 */
export function diffTouchesFlagRegistry(files: readonly DiffFile[], flagName: string): boolean {
  return files.some((file) => file.filename === FEATURE_FLAGS_FILE || file.filename === featureFlagPath(flagName));
}

/**
 * The same rules as `findFeatureFlagProblem`, on the registry at the pull
 * request head rather than on the diff: a flag registered by an earlier
 * mission of the branch is not in the diff of the next one. `legacy` is
 * `feature-flags.json` at the head, `own` the flag's own file there (checked
 * first, as on the diff). A registration with `enabled: false` passes, another
 * one is enabled; no entry, no file or malformed JSON is missing; a file that
 * could not be read leaves the flag unverified.
 */
export function findHeadFeatureFlagProblem(mission: { breaking?: boolean; flagName?: string }, legacy: HeadFlagFile, own?: HeadFlagFile): FeatureFlagProblem | undefined {
  if (!mission.breaking || !mission.flagName) return undefined;
  const flagName = mission.flagName;
  if (typeof own === "string") return disabledVerdict(flagName, own);
  if (own === UNREADABLE_AT_HEAD || legacy === UNREADABLE_AT_HEAD) return { flagName, kind: "unverified", at: "head" };
  let registry: unknown;
  try {
    registry = typeof legacy === "string" ? JSON.parse(legacy) : undefined;
  } catch {
    registry = undefined;
  }
  const entry = registry && typeof registry === "object" && !Array.isArray(registry) ? (registry as Record<string, unknown>)[flagName] : undefined;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return { flagName, kind: "missing" };
  return (entry as { enabled?: unknown }).enabled === false ? undefined : { flagName, kind: "enabled" };
}

/** The blocking remark Code Review sends the pull request back with. */
export function featureFlagRemark(problem: FeatureFlagProblem): string {
  if (problem.kind === "unverified" && problem.at === "head") {
    return `Feature flag \`${problem.flagName}\` could not be verified: ${FEATURE_FLAGS_FILE} could not be read at the pull request head on GitHub, so the merge stays blocked.`;
  }
  if (problem.kind === "unverified") {
    return `Feature flag \`${problem.flagName}\` could not be verified in ${featureFlagPath(problem.flagName)}: the pull request files could not be fetched from GitHub, so the merge stays blocked.`;
  }
  return problem.kind === "missing"
    ? `Feature flag \`${problem.flagName}\` is not registered: add \`${featureFlagPath(problem.flagName)}\` holding \`{ "enabled": false }\` and gate the breaking change behind it.`
    : `Feature flag \`${problem.flagName}\` is enabled in the pull request: register it with \`"enabled": false\`; the flag is activated at release.`;
}
