import { readFileSync } from "node:fs";
import path from "node:path";
import { flagEnabledIn } from "./domain/flag-value";

/** Kairen's own feature flags, registered in `feature-flags.json` at the repository root. */
export type KairenFeatureFlag = "patch-release-cadence";

type FlagFile = Record<string, { enabled?: unknown } | undefined>;

let cached: FlagFile | undefined;

function flagFile(): FlagFile {
  if (cached) return cached;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(process.cwd(), "feature-flags.json"), "utf8"));
    cached = typeof parsed === "object" && parsed !== null ? (parsed as FlagFile) : {};
  } catch {
    // A missing or unreadable file leaves every flag off.
    cached = {};
  }
  return cached;
}

/** `FEATURE_FLAG_PATCH_RELEASE_CADENCE` for `patch-release-cadence`. */
export function featureFlagEnvName(flag: string): string {
  return `FEATURE_FLAG_${flag.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

/**
 * Whether one of Kairen's feature flags is on: the environment override
 * (`FEATURE_FLAG_<NAME>`, `true` or `false`) wins over `feature-flags.json`,
 * read for the environment Kairen runs in (`runtimeFlagEnvironment`); a flag
 * registered nowhere is off. `env` and `flags` are for tests.
 */
export function isFeatureEnabled(flag: KairenFeatureFlag, options: { env?: Readonly<Record<string, string | undefined>>; flags?: FlagFile } = {}): boolean {
  const override = (options.env ?? process.env)[featureFlagEnvName(flag)]?.trim().toLowerCase();
  if (override === "true") return true;
  if (override === "false") return false;
  return flagEnabledIn((options.flags ?? flagFile())[flag]?.enabled, options.env ?? process.env);
}
