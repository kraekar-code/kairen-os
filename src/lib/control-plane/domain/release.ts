import { isIntegrated } from "./mission-machine";
import type { Deliverable, Mission, MissionType, Project, Release } from "./types";

/**
 * Release management kept intentionally simple (brief §17): a release is a
 * version and the missions it ships. Readiness is derived from the missions.
 * Production deploys when a mission merges (the base branch deploys); a
 * release tags and records what shipped, on the human's approval or
 * automatically (`autopilot.ts`).
 */

export type VersionBump = "major" | "minor" | "patch";

/** `0.8`, `v0.8.1` or `0.8.1-beta` → `[major, minor, patch]`, a missing or invalid part read as 0. */
function versionParts(version: string): [number, number, number] {
  const [major = 0, minor = 0, patch = 0] = version
    .trim()
    .replace(/^v/i, "")
    .split(/[-+]/)[0]
    .split(".")
    .map((part) => Number.parseInt(part, 10))
    .map((value) => (Number.isFinite(value) && value >= 0 ? value : 0));
  return [major, minor, patch];
}

/** `0.8`, `v0.8.1` or `0.8.1-beta` → the next version, without the prefix or suffix. */
export function bumpVersion(current: string, bump: VersionBump = "minor"): string {
  const [major, minor, patch] = versionParts(current);
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

/** `version`, or the next minor after `current` when `version` is below it (a patch). */
export function atLeastMinor(current: string, version: string): string {
  const minor = bumpVersion(current, "minor");
  const [major, next] = versionParts(version);
  const [floorMajor, floorMinor] = versionParts(minor);
  return major > floorMajor || (major === floorMajor && next >= floorMinor) ? version : minor;
}

/** The release flags no release has activated yet: the flags of deliverables still to ship. */
function activeFlags(releases: readonly Pick<Release, "activatedFlags">[]): Set<string> {
  return new Set(releases.flatMap((other) => other.activatedFlags ?? []));
}

/** A deliverable's known missions that still count: a number Kairen does not know and a cancelled mission are left out. */
function liveMembers(deliverable: Pick<Deliverable, "missionNumbers">, missions: readonly Mission[]): Mission[] {
  return deliverable.missionNumbers.flatMap((number) => missions.filter((mission) => mission.number === number && mission.status !== "cancelled").slice(0, 1));
}

/** Whether every mission number of the deliverable belongs to a mission Kairen knows: one still to be requested keeps it incomplete. */
function allMembersKnown(deliverable: Pick<Deliverable, "missionNumbers">, missions: readonly Mission[]): boolean {
  return deliverable.missionNumbers.every((number) => missions.some((mission) => mission.number === number));
}

/**
 * The deliverables whose release flag the next release activates: a flag no
 * release has activated yet, on a deliverable whose every mission is known
 * and whose live missions (cancelled ones aside, at least one) are all
 * integrated. In mission order, one per flag.
 */
export function completingDeliverables(missions: readonly Mission[], deliverables: readonly Deliverable[], releases: readonly Pick<Release, "activatedFlags">[]): Deliverable[] {
  const active = activeFlags(releases);
  const seen = new Set<string>();
  return [...deliverables]
    .sort((a, b) => (a.missionNumbers[0] ?? Infinity) - (b.missionNumbers[0] ?? Infinity))
    .filter((deliverable) => {
      const flag = deliverable.releaseFlag;
      if (!flag || active.has(flag) || seen.has(flag)) return false;
      const members = liveMembers(deliverable, missions);
      if (!allMembersKnown(deliverable, missions) || members.length === 0 || !members.every((mission) => isIntegrated(mission.status))) return false;
      seen.add(flag);
      return true;
    });
}

export interface DarkMissionGroup {
  flag: string;
  deliverableName: string;
  /** In mission order. */
  missions: Mission[];
}

/**
 * The missions `release` ships dark: those of a deliverable with a release
 * flag that is not activated yet and that this release does not complete
 * (`completingDeliverables`). Their code is merged behind the flag, so the
 * public notes leave them out. One group per deliverable, in mission order.
 */
export function darkMissionGroups(release: Pick<Release, "missionIds">, missions: readonly Mission[], deliverables: readonly Deliverable[], releases: readonly Pick<Release, "activatedFlags">[]): DarkMissionGroup[] {
  const active = activeFlags(releases);
  const completing = new Set(completingDeliverables(missions, deliverables, releases).map((deliverable) => deliverable.releaseFlag));
  return [...deliverables]
    .sort((a, b) => (a.missionNumbers[0] ?? Infinity) - (b.missionNumbers[0] ?? Infinity))
    .flatMap((deliverable) => {
      const flag = deliverable.releaseFlag;
      if (!flag || active.has(flag) || completing.has(flag)) return [];
      const dark = liveMembers(deliverable, missions)
        .filter((mission) => release.missionIds.includes(mission.id))
        .sort((a, b) => a.number - b.number);
      return dark.length > 0 ? [{ flag, deliverableName: deliverable.name, missions: dark }] : [];
    });
}

export interface ReleaseFlagPlan {
  /** The missions the release ships dark, by deliverable (`darkMissionGroups`). */
  dark: DarkMissionGroup[];
  /** The deliverables whose flag the release activates (`completingDeliverables`). */
  completing: Deliverable[];
  /** The release's missions the public notes and the Included list show: cancelled and dark ones aside, in release order. */
  published: Mission[];
}

/**
 * What `release` ships in the open and what it keeps behind a flag: the one
 * source the Releases page, the notes the Release Manager is given, the notes
 * stored on the release and the published GitHub release all derive from.
 * `releases` may hold `release` itself; it is left out.
 */
export function releaseFlagPlan(release: Pick<Release, "id" | "missionIds">, missions: readonly Mission[], deliverables: readonly Deliverable[], releases: readonly Pick<Release, "id" | "activatedFlags">[]): ReleaseFlagPlan {
  const others = releases.filter((other) => other.id !== release.id);
  const dark = darkMissionGroups(release, missions, deliverables, others);
  const hidden = new Set(dark.flatMap((group) => group.missions.map((mission) => mission.id)));
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const published = release.missionIds.map((id) => byId.get(id)).filter((mission): mission is Mission => mission !== undefined && mission.status !== "cancelled" && !hidden.has(mission.id));
  return { dark, completing: completingDeliverables(missions, deliverables, others), published };
}

/** `notes` fitted to `plan` (`publicReleaseNotes`): what a release stores, shows and publishes. */
export function fitReleaseNotes(notes: string, plan: Pick<ReleaseFlagPlan, "dark" | "completing">): string {
  return publicReleaseNotes(notes, plan.dark, plan.completing);
}

/**
 * The public notes of a release, whoever wrote `notes`: every line naming a
 * dark mission and every section titled with a dark deliverable's name are
 * removed, and each deliverable the release activates gets its `## <name>`
 * section (`withDeliverableSections`). A release with no dark mission keeps
 * its notes as written, and one with no flagged deliverable at all keeps
 * them untouched.
 */
export function publicReleaseNotes(notes: string, dark: readonly DarkMissionGroup[], completing: readonly Pick<Deliverable, "name" | "summary">[]): string {
  if (dark.length === 0) return completing.length === 0 ? notes : withDeliverableSections(notes, completing);
  const titles = dark.flatMap((group) => group.missions.map((mission) => mission.title.trim())).filter(Boolean);
  const darkNames = new Set(dark.map((group) => group.deliverableName.trim()));
  const kept: string[] = [];
  let skipping: number | undefined;
  for (const line of notes.split("\n")) {
    const level = headingLevel(line);
    if (skipping !== undefined && level !== undefined && level <= skipping) skipping = undefined;
    if (skipping !== undefined) continue;
    if (level !== undefined && darkNames.has(headingText(line))) {
      skipping = level;
      continue;
    }
    if (titles.some((title) => line.includes(title))) continue;
    kept.push(line);
  }
  return withDeliverableSections(kept.join("\n").replace(/\n{3,}/g, "\n\n").trim(), completing);
}

function headingLevel(line: string): number | undefined {
  return /^(#{1,6})\s/.exec(line)?.[1].length;
}

function headingText(line: string): string {
  return line.replace(/^#{1,6}\s+/, "").trim();
}

function hasSection(notes: string, name: string): boolean {
  return notes.split("\n").some((line) => headingLevel(line) !== undefined && headingText(line) === name.trim());
}

/** `notes` with a `## <name>` section (and the summary) appended for each deliverable it does not title yet. */
export function withDeliverableSections(notes: string, deliverables: readonly Pick<Deliverable, "name" | "summary">[]): string {
  const missing = deliverables.filter((deliverable) => !hasSection(notes, deliverable.name));
  if (missing.length === 0) return notes;
  const sections = missing.map((deliverable) => [`## ${deliverable.name}`, ...(deliverable.summary.trim() ? ["", deliverable.summary.trim()] : [])].join("\n"));
  return [notes.trimEnd(), ...sections].join("\n\n");
}

/**
 * A project's pending breaking flags: those of its merged breaking missions
 * that no release has activated yet, in mission order, without duplicates.
 * Restricted to `release`'s missions when one is given.
 */
export function pendingBreakingFlags(missions: readonly Mission[], releases: readonly Pick<Release, "activatedFlags">[], release?: Pick<Release, "missionIds">): string[] {
  const active = new Set(releases.flatMap((other) => other.activatedFlags ?? []));
  const flags = missions
    .filter((mission) => mission.spec?.breaking && mission.spec.flagName && isIntegrated(mission.status) && (!release || release.missionIds.includes(mission.id)))
    .sort((a, b) => a.number - b.number)
    .map((mission) => mission.spec!.flagName!)
    .filter((flag) => !active.has(flag));
  return [...new Set(flags)];
}

export interface ReleaseFlagActivation {
  /** The pending breaking flags the release activates: they make it a major (`isMajorRelease`). */
  breaking: string[];
  /** The release flags of the deliverables the release completes, breaking ones aside: at least a minor, never a major. */
  release: string[];
  /** What the release records in `activatedFlags`: the flags of both kinds no other release has activated, without duplicates. */
  activated: string[];
}

/**
 * The flags approving `release` turns on, split by kind: `breakingFlags`
 * (`pendingBreakingFlags`) and the release flags of `completing`
 * (`releaseFlagPlan`). Flags another release in `releases` has activated
 * already are left out of each, so `activated` holds only this release's own.
 */
export function releaseFlagActivation(
  release: Pick<Release, "id">,
  breakingFlags: readonly string[],
  completing: readonly Pick<Deliverable, "releaseFlag">[],
  releases: readonly Pick<Release, "id" | "activatedFlags">[],
): ReleaseFlagActivation {
  const active = activeFlags(releases.filter((other) => other.id !== release.id));
  const breaking = [...new Set(breakingFlags)].filter((flag) => !active.has(flag));
  const releaseFlags = [...new Set(completing.flatMap((deliverable) => (deliverable.releaseFlag ? [deliverable.releaseFlag] : [])))].filter((flag) => !active.has(flag) && !breaking.includes(flag));
  return { breaking, release: releaseFlags, activated: [...breaking, ...releaseFlags] };
}

/** The environment variable that overrides a flag over `feature-flags.json`: `FEATURE_FLAG_<NAME>`. */
export function flagOverrideVariable(flagName: string): string {
  return `FEATURE_FLAG_${flagName.toUpperCase().replace(/-/g, "_")}`;
}

/** A release holding at least one pending breaking flag is a major version. */
export function isMajorRelease(pendingFlags: readonly string[]): boolean {
  return pendingFlags.length > 0;
}

/**
 * `feature-flags.json`'s text with `enabled: true` for each of `flags`, every
 * other entry left as it is; a flag the file lacks is added. Returns
 * undefined when every flag is already enabled (nothing to write); throws
 * when the text is not a JSON object.
 */
export function enableFeatureFlags(content: string | undefined, flags: readonly string[]): string | undefined {
  let parsed: unknown = {};
  if (content !== undefined && content.trim() !== "") {
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error("feature-flags.json is not valid JSON");
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("feature-flags.json is not a JSON object");
  const entries = parsed as Record<string, unknown>;
  let changed = false;
  for (const flag of flags) {
    const entry = entries[flag];
    const object = typeof entry === "object" && entry !== null && !Array.isArray(entry) ? (entry as Record<string, unknown>) : {};
    if (object.enabled === true) continue;
    entries[flag] = { ...object, enabled: true };
    changed = true;
  }
  return changed ? `${JSON.stringify(entries, null, 2)}\n` : undefined;
}

/**
 * A flag's own file (`feature-flags/<flag-name>.json`) with `enabled: true`,
 * its other fields kept; a missing or empty file becomes `{ "enabled": true }`.
 * Undefined when the flag is enabled already; throws when the text is not a
 * JSON object.
 */
export function enableFeatureFlagFile(content: string | undefined): string | undefined {
  let parsed: unknown = {};
  if (content !== undefined && content.trim() !== "") {
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error("the flag file is not valid JSON");
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("the flag file is not a JSON object");
  const entry = parsed as Record<string, unknown>;
  return entry.enabled === true ? undefined : `${JSON.stringify({ ...entry, enabled: true }, null, 2)}\n`;
}

export function isValidVersion(value: string): boolean {
  return /^v?\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(value.trim());
}

export interface ReleaseBlocker {
  missionId: string;
  missionNumber: number;
  message: string;
}

export interface ReleaseReadiness {
  total: number;
  ready: number;
  blockers: ReleaseBlocker[];
  /** Everything included is merged, and there is something to ship. */
  canApprove: boolean;
}

function pendingMessage(mission: Mission): string {
  const ref = `Mission #${mission.number}`;
  switch (mission.status) {
    case "inbox":
    case "refining":
      return `${ref} is still being refined`;
    case "ready":
      return `${ref} has not started development`;
    case "in_progress":
      return `${ref} is in development`;
    case "testing":
      return `${ref} requires QA validation`;
    case "review":
      return `${ref} is in code review`;
    case "ready_to_merge":
      return `${ref} is waiting in the merge queue`;
    case "blocked":
      return `${ref} is blocked: ${mission.blocker?.message ?? "needs attention"}`;
    case "cancelled":
      return `${ref} was cancelled — remove it from the release`;
    default:
      return `${ref} is not merged`;
  }
}

export function releaseReadiness(release: Pick<Release, "missionIds">, missions: readonly Mission[]): ReleaseReadiness {
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const included = release.missionIds.map((id) => byId.get(id)).filter((mission): mission is Mission => Boolean(mission));
  const blockers = included
    .filter((mission) => !isIntegrated(mission.status))
    .sort((a, b) => a.number - b.number)
    .map((mission) => ({ missionId: mission.id, missionNumber: mission.number, message: pendingMessage(mission) }));
  const ready = included.length - blockers.length;
  return { total: included.length, ready, blockers, canApprove: included.length > 0 && blockers.length === 0 };
}

const SECTION: Record<MissionType, string> = {
  feature: "New",
  design: "Design",
  improvement: "Improvements",
  bug: "Fixes",
  chore: "Maintenance",
};

const SECTION_ORDER: MissionType[] = ["feature", "design", "improvement", "bug", "chore"];

/** The name of the deliverable a mission belongs to, if any. */
export function deliverableNameOf(mission: Pick<Mission, "number">, deliverables: readonly Deliverable[] = []): string | undefined {
  return deliverables.find((deliverable) => deliverable.missionNumbers.includes(mission.number))?.name;
}

/** The missions, each with the name of its deliverable (null outside any deliverable): the Release Manager's input. */
export function withDeliverableNames<M extends Pick<Mission, "number">>(missions: readonly M[], deliverables: readonly Deliverable[] = []): Array<M & { deliverableName: string | null }> {
  return missions.map((mission) => ({ ...mission, deliverableName: deliverableNameOf(mission, deliverables) ?? null }));
}

/**
 * Release notes from the missions: one section per deliverable the release
 * includes or activates (`announced`, deliverable ids), then the type
 * sections; no model needed.
 */
/**
 * The notes of a release that ships no mission, only commits made straight on
 * the default branch (a feature flag turned on or off from Kairen, a hand
 * edit): one line per commit, oldest first.
 */
export function commitReleaseNotes(project: Pick<Project, "name">, version: string, defaultBranch: string, commits: ReadonlyArray<{ message: string }>): string {
  return [`# ${project.name} ${version}`, "", `Ships ${commits.length} commit${commits.length === 1 ? "" : "s"} made on ${defaultBranch} outside any mission:`, "", ...commits.map((commit) => `- ${commit.message}`)].join("\n");
}

export function renderReleaseNotes(project: Pick<Project, "name">, release: Pick<Release, "version" | "missionIds">, missions: readonly Mission[], deliverables: readonly Deliverable[] = [], announced: readonly string[] = []): string {
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const included = release.missionIds.map((id) => byId.get(id)).filter((mission): mission is Mission => Boolean(mission) && mission!.status !== "cancelled");
  const lines = [`# ${project.name} ${release.version}`, ""];
  if (included.length === 0 && announced.length === 0) return [...lines, "No changes."].join("\n");
  for (const deliverable of [...deliverables].sort((a, b) => (a.missionNumbers[0] ?? Infinity) - (b.missionNumbers[0] ?? Infinity))) {
    const members = included.filter((mission) => deliverable.missionNumbers.includes(mission.number));
    if (members.length === 0 && !announced.includes(deliverable.id)) continue;
    lines.push(`## ${deliverable.name}`, "");
    if (deliverable.summary.trim()) lines.push(deliverable.summary.trim(), "");
  }
  for (const type of SECTION_ORDER) {
    const group = included.filter((mission) => mission.type === type).sort((a, b) => a.number - b.number);
    if (group.length === 0) continue;
    lines.push(`## ${SECTION[type]}`, "");
    for (const mission of group) {
      const pr = mission.pullRequest && !mission.pullRequest.simulated ? ` (#${mission.pullRequest.number})` : "";
      lines.push(`- ${mission.title}${pr}`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

/**
 * The deliverables `release` completes, in mission order: those the release
 * activates the flag of (`completing`), and those without a release flag
 * whose every mission is known and whose live missions (at least one, one of
 * them in the release) are all integrated. A deliverable not yet complete is
 * left out.
 */
export function completedReleaseDeliverables(release: Pick<Release, "missionIds">, missions: readonly Mission[], deliverables: readonly Deliverable[], completing: readonly Deliverable[] = []): Deliverable[] {
  const completingIds = new Set(completing.map((deliverable) => deliverable.id));
  return [...deliverables]
    .sort((a, b) => (a.missionNumbers[0] ?? Infinity) - (b.missionNumbers[0] ?? Infinity))
    .filter((deliverable) => {
      if (completingIds.has(deliverable.id)) return true;
      if (deliverable.releaseFlag) return false;
      const members = liveMembers(deliverable, missions);
      return allMembersKnown(deliverable, missions) && members.length > 0 && members.every((mission) => isIntegrated(mission.status)) && members.some((mission) => release.missionIds.includes(mission.id));
    });
}

const IMPROVEMENT_TYPES: readonly MissionType[] = ["feature", "improvement", "design"];

/**
 * The user-facing notes of a release (the "patch-release-cadence" flag): one
 * `## <name>` section per completed deliverable with its summary, then
 * `## Improvements` (feature, improvement and design missions outside those
 * deliverables) and `## Fixes` (bug missions outside them). Chore missions
 * are never listed: a final "Plus N maintenance changes." line counts them.
 */
export function buildReleaseNotes(project: Pick<Project, "name">, release: Pick<Release, "version" | "missionIds">, missions: readonly Mission[], completed: readonly Pick<Deliverable, "name" | "summary" | "missionNumbers">[] = []): string {
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const included = release.missionIds.map((id) => byId.get(id)).filter((mission): mission is Mission => Boolean(mission) && mission!.status !== "cancelled");
  const lines = [`# ${project.name} ${release.version}`, ""];
  if (included.length === 0 && completed.length === 0) return [...lines, "No changes."].join("\n");
  for (const deliverable of completed) {
    lines.push(`## ${deliverable.name}`, "");
    if (deliverable.summary.trim()) lines.push(deliverable.summary.trim(), "");
  }
  const covered = new Set(completed.flatMap((deliverable) => deliverable.missionNumbers));
  const listed = included.filter((mission) => !covered.has(mission.number)).sort((a, b) => a.number - b.number);
  const sections: Array<[string, Mission[]]> = [
    ["Improvements", listed.filter((mission) => IMPROVEMENT_TYPES.includes(mission.type))],
    ["Fixes", listed.filter((mission) => mission.type === "bug")],
  ];
  for (const [title, group] of sections) {
    if (group.length === 0) continue;
    lines.push(`## ${title}`, "");
    for (const mission of group) {
      const pr = mission.pullRequest && !mission.pullRequest.simulated ? ` (#${mission.pullRequest.number})` : "";
      lines.push(`- ${mission.title}${pr}`);
    }
    lines.push("");
  }
  const chores = included.filter((mission) => mission.type === "chore").length;
  if (chores > 0) lines.push(`Plus ${chores} maintenance changes.`);
  return lines.join("\n").trimEnd();
}
