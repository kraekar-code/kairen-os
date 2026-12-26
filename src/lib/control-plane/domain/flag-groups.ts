import { isIntegrated } from "./mission-machine";
import { flagNameError, type Deliverable, type FlagGroup, type Mission, type Release } from "./types";

/**
 * The owner's macro-feature groups of feature flags: pure edits over a
 * project's `flagGroups`, each returning the groups to store (numbered 0 to
 * n-1 in `order`) or why the edit is refused. A flag in no group is Ungrouped.
 */

export const FLAG_GROUP_NAME_MAX_LENGTH = 80;

export type FlagGroupEdit = { ok: true; groups: FlagGroup[] } | { ok: false; error: string; field: "name" | "group" | "flag" };

/** The groups in their order (`order`, then as stored), renumbered 0 to n-1. */
export function orderedFlagGroups(groups: readonly FlagGroup[] = []): FlagGroup[] {
  return groups
    .map((group, index) => ({ group, index }))
    .sort((a, b) => a.group.order - b.group.order || a.index - b.index)
    .map(({ group }, order) => ({ ...group, order }));
}

/** The group `flag` belongs to, if any. */
export function flagGroupOf(groups: readonly FlagGroup[], flag: string): FlagGroup | undefined {
  return groups.find((group) => group.flags.includes(flag));
}

/** The trimmed name, or why it is refused: empty, too long, or already the name of another group (case aside). */
function groupName(groups: readonly FlagGroup[], name: string, except?: string): { name: string } | { error: string } {
  const trimmed = name.replace(/\s+/g, " ").trim();
  if (!trimmed) return { error: "Give the macro-feature group a name" };
  if (trimmed.length > FLAG_GROUP_NAME_MAX_LENGTH) return { error: `A macro-feature group name has at most ${FLAG_GROUP_NAME_MAX_LENGTH} characters` };
  if (groups.some((group) => group.id !== except && group.name.toLowerCase() === trimmed.toLowerCase())) return { error: `A macro-feature group is already named ${trimmed}` };
  return { name: trimmed };
}

/** Adds an empty group named `name`, last in the order. */
export function createFlagGroup(groups: readonly FlagGroup[], id: string, name: string): FlagGroupEdit {
  const checked = groupName(groups, name);
  if ("error" in checked) return { ok: false, error: checked.error, field: "name" };
  const ordered = orderedFlagGroups(groups);
  return { ok: true, groups: [...ordered, { id, name: checked.name, order: ordered.length, flags: [] }] };
}

/** Renames group `id`; its flags and place stay. */
export function renameFlagGroup(groups: readonly FlagGroup[], id: string, name: string): FlagGroupEdit {
  if (!groups.some((group) => group.id === id)) return { ok: false, error: "This macro-feature group no longer exists: reload the page", field: "group" };
  const checked = groupName(groups, name, id);
  if ("error" in checked) return { ok: false, error: checked.error, field: "name" };
  return { ok: true, groups: orderedFlagGroups(groups).map((group) => (group.id === id ? { ...group, name: checked.name } : group)) };
}

/** Puts the groups in the order of `ids`, which must name every group once. */
export function reorderFlagGroups(groups: readonly FlagGroup[], ids: readonly string[]): FlagGroupEdit {
  const byId = new Map(groups.map((group) => [group.id, group]));
  if (ids.length !== groups.length || new Set(ids).size !== ids.length || ids.some((id) => !byId.has(id))) {
    return { ok: false, error: "The macro-feature groups were changed since this page was loaded: reload the page and try again", field: "group" };
  }
  return { ok: true, groups: ids.map((id, order) => ({ ...byId.get(id)!, order })) };
}

/**
 * Removes group `id`: its flags become Ungrouped, never deleted (they live in
 * the repository's files). Refused while one of them is `locked` (`lockedFlags`).
 */
export function ungroupFlagGroup(groups: readonly FlagGroup[], id: string, locked: ReadonlyMap<string, Pick<Deliverable, "name">> = new Map()): FlagGroupEdit {
  const group = groups.find((candidate) => candidate.id === id);
  if (!group) return { ok: false, error: "This macro-feature group no longer exists: reload the page", field: "group" };
  const held = group.flags.find((flag) => locked.has(flag));
  if (held) return { ok: false, error: lockedFlagError(held, locked.get(held)!), field: "flag" };
  return { ok: true, groups: orderedFlagGroups(groups.filter((candidate) => candidate.id !== id)) };
}

/**
 * Moves `flag` into group `targetId` (last in it), or to Ungrouped (null),
 * out of the group it was in. Refused for a `locked` flag (`lockedFlags`).
 */
export function moveFlagToGroup(groups: readonly FlagGroup[], flag: string, targetId: string | null, locked: ReadonlyMap<string, Pick<Deliverable, "name">> = new Map()): FlagGroupEdit {
  const invalid = flagNameError(flag, "A flag");
  if (invalid) return { ok: false, error: invalid, field: "flag" };
  if (targetId !== null && !groups.some((group) => group.id === targetId)) return { ok: false, error: "This macro-feature group no longer exists: reload the page", field: "group" };
  if (flagGroupOf(groups, flag)?.id === (targetId ?? undefined)) return { ok: true, groups: orderedFlagGroups(groups) };
  const deliverable = locked.get(flag);
  if (deliverable) return { ok: false, error: lockedFlagError(flag, deliverable), field: "flag" };
  return {
    ok: true,
    groups: orderedFlagGroups(groups).map((group) => {
      const flags = group.flags.filter((candidate) => candidate !== flag);
      return { ...group, flags: group.id === targetId ? [...flags, flag] : flags };
    }),
  };
}

export type FlagGroupProposalResult = { ok: true; groups: Array<{ name: string; flags: string[] }>; rationale: string } | { ok: false; reason: string };

export const FLAG_GROUP_RATIONALE_MAX_LENGTH = 400;

/**
 * Strictly parses the Release Manager's proposed grouping of the flags:
 * `{ groups: [{ name, flags }], rationale }`. The whole proposal is rejected
 * when anything is off: no group, a group without a name, with a name too
 * long or already given to another proposed group (case aside), without
 * flags, a flag that is not in `known` (the flags the default branch
 * declares), or a flag in two groups (or twice in one). Pure.
 */
export function parseFlagGroupProposal(value: unknown, known: ReadonlySet<string>): FlagGroupProposalResult {
  const reject = (reason: string): FlagGroupProposalResult => ({ ok: false, reason });
  if (typeof value !== "object" || value === null || !Array.isArray((value as { groups?: unknown }).groups)) return reject("groups must be a list");
  const entries = (value as { groups: unknown[] }).groups;
  if (entries.length === 0) return reject("the proposal has no group");
  const seen = new Set<string>();
  const names = new Set<string>();
  const groups: Array<{ name: string; flags: string[] }> = [];
  for (const [index, entry] of entries.entries()) {
    if (typeof entry !== "object" || entry === null) return reject(`group ${index + 1} is not an object`);
    const { name, flags } = entry as Record<string, unknown>;
    const trimmed = typeof name === "string" ? name.replace(/\s+/g, " ").trim() : "";
    if (!trimmed) return reject(`group ${index + 1} has no name`);
    if (trimmed.length > FLAG_GROUP_NAME_MAX_LENGTH) return reject(`group ${index + 1} has a name longer than ${FLAG_GROUP_NAME_MAX_LENGTH} characters`);
    if (names.has(trimmed.toLowerCase())) return reject(`two groups are named ${trimmed}`);
    names.add(trimmed.toLowerCase());
    if (!Array.isArray(flags) || flags.length === 0) return reject(`group ${trimmed} has no flags`);
    for (const flag of flags) {
      if (typeof flag !== "string" || !known.has(flag)) return reject(`flag ${String(flag)} is not declared on the default branch`);
      if (seen.has(flag)) return reject(`flag ${flag} is in more than one group`);
      seen.add(flag);
    }
    groups.push({ name: trimmed, flags: [...(flags as string[])] });
  }
  const { rationale } = value as { rationale?: unknown };
  const why = typeof rationale === "string" ? rationale.replace(/\s+/g, " ").trim() : "";
  return { ok: true, groups, rationale: why.length > FLAG_GROUP_RATIONALE_MAX_LENGTH ? `${why.slice(0, FLAG_GROUP_RATIONALE_MAX_LENGTH - 1).trimEnd()}…` : why };
}

/** Whether `proposed` is the grouping `groups` already have: the same names, in the same order, with the same flags. */
export function sameFlagGrouping(groups: readonly FlagGroup[], proposed: ReadonlyArray<{ name: string; flags: readonly string[] }>): boolean {
  const current = orderedFlagGroups(groups).filter((group) => group.flags.length > 0);
  return current.length === proposed.length && current.every((group, index) => group.name === proposed[index].name && group.flags.join("\n") === proposed[index].flags.join("\n"));
}

/**
 * Applies an accepted proposal: its groups, in its order, become the
 * project's groups (a group keeps the id of the current group of the same
 * name, case aside), and every flag it leaves out is Ungrouped. Refused when
 * it would change the group of a `locked` flag (`lockedFlags`).
 */
export function applyFlagGroupProposal(groups: readonly FlagGroup[], proposed: ReadonlyArray<{ name: string; flags: readonly string[] }>, newId: () => string, locked: ReadonlyMap<string, Pick<Deliverable, "name">> = new Map()): FlagGroupEdit {
  const byName = new Map(groups.map((group) => [group.name.toLowerCase(), group]));
  const next = proposed.map((group, order) => ({ id: byName.get(group.name.toLowerCase())?.id ?? newId(), name: group.name, order, flags: [...group.flags] }));
  for (const [flag, deliverable] of locked) {
    if (flagGroupOf(groups, flag)?.id !== flagGroupOf(next, flag)?.id) return { ok: false, error: lockedFlagError(flag, deliverable), field: "flag" };
  }
  return { ok: true, groups: next };
}

function lockedFlagError(flag: string, deliverable: Pick<Deliverable, "name">): string {
  return `${flag} is the release flag of the deliverable "${deliverable.name}", which is not complete yet: its group cannot change until every mission of that deliverable is merged`;
}

/**
 * The flags whose group cannot change, each with its deliverable: the release
 * flag of a deliverable no release has activated yet whose missions are not
 * all merged (a mission Kairen does not know yet keeps it incomplete; a
 * cancelled one does not count). A deliverable whose missions are all
 * cancelled locks nothing.
 */
export function lockedFlags(missions: readonly Pick<Mission, "number" | "status">[], deliverables: readonly Deliverable[], releases: readonly Pick<Release, "activatedFlags">[]): Map<string, Deliverable> {
  const activated = new Set(releases.flatMap((release) => release.activatedFlags ?? []));
  const locked = new Map<string, Deliverable>();
  for (const deliverable of deliverables) {
    const flag = deliverable.releaseFlag;
    if (!flag || activated.has(flag) || locked.has(flag)) continue;
    const members = deliverable.missionNumbers.map((number) => missions.find((mission) => mission.number === number));
    if (members.length > 0 && members.every((mission) => mission?.status === "cancelled")) continue;
    if (members.some((mission) => !mission || (mission.status !== "cancelled" && !isIntegrated(mission.status)))) locked.set(flag, deliverable);
  }
  return locked;
}

/**
 * The release flags pending activation on the next release: the release flag
 * of a complete deliverable (every mission merged, not all cancelled) that no
 * release has activated yet.
 */
export function pendingActivationFlags(missions: readonly Pick<Mission, "number" | "status">[], deliverables: readonly Deliverable[], releases: readonly Pick<Release, "activatedFlags">[]): Set<string> {
  const activated = new Set(releases.flatMap((release) => release.activatedFlags ?? []));
  const locked = lockedFlags(missions, deliverables, releases);
  const pending = new Set<string>();
  for (const deliverable of deliverables) {
    const flag = deliverable.releaseFlag;
    if (!flag || activated.has(flag) || locked.has(flag)) continue;
    const members = deliverable.missionNumbers.map((number) => missions.find((mission) => mission.number === number));
    if (members.some((mission) => mission && mission.status !== "cancelled")) pending.add(flag);
  }
  return pending;
}
