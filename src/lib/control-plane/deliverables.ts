import { isFlagName, type Deliverable, type DeliverableSource, type ISODateTime, type Mission } from "./domain/types";

/** Feature and design missions are deliverables on their own; bugs, improvements and chores ride along with a linked one or ship with none. */
const STANDALONE_TYPES: ReadonlySet<Mission["type"]> = new Set(["feature", "design"]);

export interface DeriveDeliverablesInput {
  projectId: string;
  /** Every mission of the project, released ones included (a split's parent may be released). */
  missions: readonly Mission[];
  /** Exploration titles by exploration id. A mission whose exploration is missing falls back to its own title. */
  explorationTitles?: ReadonlyMap<string, string>;
  /** The deliverables stored so far: their owner pins are kept, their ids and creation dates are reused. */
  existing?: readonly Deliverable[];
  now: ISODateTime;
}

/** One deliverable of a regrouping the Release Manager proposes. */
export interface ProposedDeliverable {
  name: string;
  /** One sentence, written for the product's users. */
  summary: string;
  /** Ascending. */
  missionNumbers: number[];
  /** A release flag the Release Manager proposes for the deliverable, already checked by `releaseFlagProposalFor`. */
  proposedReleaseFlag?: string;
}

export type DeliverableProposalResult = { ok: true; deliverables: ProposedDeliverable[] } | { ok: false; reason: string };

/**
 * Whether a deliverable of these missions may get a release flag proposed:
 * two or more missions, at least one of them a feature or design mission.
 */
export function canProposeReleaseFlag(missionNumbers: readonly number[], types: ReadonlyMap<number, Mission["type"]>): boolean {
  return missionNumbers.length >= 2 && missionNumbers.some((number) => STANDALONE_TYPES.has(types.get(number)!));
}

/** The release flag proposed for a deliverable of `missionNumbers`, or undefined when there is none or it does not qualify (`canProposeReleaseFlag`, `isFlagName`). */
function releaseFlagProposalFor(value: unknown, missionNumbers: readonly number[], types: ReadonlyMap<number, Mission["type"]>): string | undefined {
  const flag = typeof value === "string" ? value.trim() : "";
  return flag && isFlagName(flag) && canProposeReleaseFlag(missionNumbers, types) ? flag : undefined;
}

/**
 * Strictly parses the Release Manager's regrouping: `{ deliverables: [{ name,
 * summary, missionNumbers, proposeReleaseFlag? }] }`. The whole proposal is
 * rejected when anything is off: a mission that is not in `allowed` (unknown,
 * released, cancelled or pinned by the owner), a mission in two deliverables
 * (or twice in one), an empty deliverable, a missing name or summary. A
 * proposed release flag that does not qualify (a deliverable of fewer than two
 * missions or without a feature or design mission per `types`, an invalid flag
 * name) is ignored on its own. Pure.
 */
export function parseDeliverableProposal(value: unknown, allowed: ReadonlySet<number>, types: ReadonlyMap<number, Mission["type"]> = new Map()): DeliverableProposalResult {
  const reject = (reason: string): DeliverableProposalResult => ({ ok: false, reason });
  if (typeof value !== "object" || value === null || !Array.isArray((value as { deliverables?: unknown }).deliverables)) return reject("deliverables must be a list");
  const seen = new Set<number>();
  const deliverables: ProposedDeliverable[] = [];
  for (const [index, entry] of ((value as { deliverables: unknown[] }).deliverables).entries()) {
    if (typeof entry !== "object" || entry === null) return reject(`deliverable ${index + 1} is not an object`);
    const { name, summary, missionNumbers, proposeReleaseFlag } = entry as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim()) return reject(`deliverable ${index + 1} has no name`);
    if (typeof summary !== "string" || !summary.trim()) return reject(`deliverable ${index + 1} has no summary`);
    if (!Array.isArray(missionNumbers) || missionNumbers.length === 0) return reject(`deliverable ${index + 1} has no missions`);
    for (const number of missionNumbers) {
      if (typeof number !== "number" || !Number.isInteger(number) || !allowed.has(number)) return reject(`mission ${String(number)} is unknown, released or pinned by the owner`);
      if (seen.has(number)) return reject(`mission ${number} is in more than one deliverable`);
      seen.add(number);
    }
    const numbers = [...(missionNumbers as number[])].sort((a, b) => a - b);
    const proposedReleaseFlag = releaseFlagProposalFor(proposeReleaseFlag, numbers, types);
    deliverables.push({ name: name.trim(), summary: summary.trim(), missionNumbers: numbers, ...(proposedReleaseFlag ? { proposedReleaseFlag } : {}) });
  }
  return { ok: true, deliverables };
}

export interface ApplyDeliverableProposalInput {
  projectId: string;
  /** The result of `deriveDeliverables`. */
  derived: readonly Deliverable[];
  proposal: readonly ProposedDeliverable[];
  /** The deliverables stored so far: ids, creation dates and name pins are inherited from them. */
  existing?: readonly Deliverable[];
  now: ISODateTime;
  /**
   * A proposed deliverable identical to the stored one it matches is that
   * stored deliverable, `updatedAt` included, so a project pass that changes
   * nothing does not move the revision the Releases page sends back
   * (`patch-release-cadence`). Off: every proposed deliverable gets `now`.
   */
  keepUnchanged?: boolean;
}

/**
 * Replaces the derived grouping with an accepted proposal. Deliverables with
 * pinned members are untouched. A derived deliverable loses the missions the
 * proposal regroups and stays for the rest. A proposed deliverable that shares
 * the most missions with a stored one inherits its id and creation date, and
 * keeps its name when the owner pinned it. Its release flag stays the owner's:
 * an accepted flag is kept and never proposed again. Pure.
 */
export function applyDeliverableProposal(input: ApplyDeliverableProposalInput): Deliverable[] {
  const { projectId, now } = input;
  const existing = [...(input.existing ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  // The missions of a deliverable the Release Manager may not regroup (pinned, or with an accepted release flag) are never taken by a proposal.
  const kept = new Set(input.derived.filter((deliverable) => !isOfferedToReleaseManager(deliverable)).flatMap((deliverable) => deliverable.missionNumbers));
  // A release flag already accepted on a deliverable is not proposed again for another.
  const accepted = new Set([...input.derived, ...existing].flatMap((deliverable) => (deliverable.releaseFlag ? [deliverable.releaseFlag] : [])));
  const offeredProposal = input.proposal.flatMap((group): ProposedDeliverable[] => {
    const missionNumbers = group.missionNumbers.filter((number) => !kept.has(number));
    if (missionNumbers.length === 0) return [];
    const { proposedReleaseFlag, ...rest } = group;
    return [{ ...rest, missionNumbers, ...(proposedReleaseFlag && !accepted.has(proposedReleaseFlag) ? { proposedReleaseFlag } : {}) }];
  });
  const pins = existing.filter((stored) => stored.namePinned && !stored.membersPinned);
  // A proposed group that would merge several name-pinned deliverables is split back along their boundaries, so every pinned name survives.
  const proposal = offeredProposal.flatMap((group): ProposedDeliverable[] => {
    const touched = pins.filter((pin) => overlapOf(pin, group) > 0);
    if (touched.length < 2) return [group];
    const parts = touched.map((pin) => ({ ...group, missionNumbers: group.missionNumbers.filter((number) => pin.missionNumbers.includes(number)) }));
    for (const number of group.missionNumbers) {
      if (!touched.some((pin) => pin.missionNumbers.includes(number))) parts[0].missionNumbers.push(number);
    }
    return parts.map((part) => ({ ...part, missionNumbers: part.missionNumbers.sort((a, b) => a - b) }));
  });
  const proposed = new Set(proposal.flatMap((group) => group.missionNumbers));
  const result: Deliverable[] = [];
  const claimed = new Set<string>();
  for (const deliverable of input.derived) {
    if (!isOfferedToReleaseManager(deliverable)) {
      result.push(deliverable);
      claimed.add(deliverable.id);
    }
  }
  for (const deliverable of input.derived) {
    if (claimed.has(deliverable.id)) continue;
    const rest = deliverable.missionNumbers.filter((number) => !proposed.has(number));
    if (rest.length === 0) continue;
    claimed.add(deliverable.id);
    result.push(rest.length === deliverable.missionNumbers.length ? deliverable : { ...deliverable, missionNumbers: rest, updatedAt: now });
  }
  for (const group of proposal) {
    let match: Deliverable | undefined;
    let best = 0;
    for (const stored of existing) {
      if (claimed.has(stored.id) || stored.membersPinned) continue;
      const overlap = stored.missionNumbers.filter((number) => group.missionNumbers.includes(number)).length;
      if (overlap > best) [match, best] = [stored, overlap];
    }
    // A pinned name follows the stored deliverable that shares the most missions, even one the derivation already claimed.
    const pinned = [...pins].sort((a, b) => overlapOf(b, group) - overlapOf(a, group))[0];
    const namePin = pinned && overlapOf(pinned, group) > 0 ? pinned : undefined;
    if (match) claimed.add(match.id);
    let id = match?.id;
    if (!id) {
      const base = `deliverable-${projectId}-${group.missionNumbers[0]}`;
      id = base;
      for (let n = 2; claimed.has(id) || existing.some((stored) => stored.id === id) || result.some((other) => other.id === id); n += 1) id = `${base}-${n}`;
      claimed.add(id);
    }
    const next: Deliverable = {
      id,
      projectId,
      name: namePin ? namePin.name : group.name,
      summary: group.summary,
      missionNumbers: group.missionNumbers,
      source: "dependency",
      ...(namePin ? { namePinned: true } : {}),
      ...releaseFlagFields(match, group.proposedReleaseFlag),
      createdAt: match?.createdAt ?? now,
      updatedAt: now,
    };
    result.push(input.keepUnchanged && match && sameDeliverable(match, { ...next, regroupedFor: match.regroupedFor }) ? match : next);
  }
  const first = (deliverable: Deliverable) => deliverable.missionNumbers[0] ?? Infinity;
  return result.sort((a, b) => (first(a) === first(b) ? a.id.localeCompare(b.id) : first(a) < first(b) ? -1 : 1));
}

/**
 * Whether the Release Manager may regroup the deliverable and propose a
 * release flag for it: not when the owner pinned its members or made it, nor
 * once a release flag is set, so an accepted flag is never proposed again.
 */
export function isOfferedToReleaseManager(deliverable: Pick<Deliverable, "membersPinned" | "source" | "releaseFlag">): boolean {
  return !deliverable.membersPinned && deliverable.source !== "owner" && !deliverable.releaseFlag;
}

/** The owner renames a deliverable: the name is pinned, so derivation and proposals keep it. Pure; throws when the deliverable is unknown or the name empty. */
export function renameDeliverable(stored: readonly Deliverable[], id: string, name: string, now: ISODateTime): Deliverable[] {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("A deliverable needs a name");
  if (!stored.some((deliverable) => deliverable.id === id)) throw new Error("Deliverable not found");
  return stored.map((deliverable) => (deliverable.id === id && (deliverable.name !== trimmed || !deliverable.namePinned) ? { ...deliverable, name: trimmed, namePinned: true, updatedAt: now } : deliverable));
}

/**
 * The owner moves an unreleased mission into the deliverable `targetId`, or out
 * of every deliverable (`null`). Each deliverable the move changes gets its
 * membership pinned, so derivation keeps the result; a mission moved out of
 * all of them is excluded, so derivation never puts it back. Pure; throws when
 * the target is unknown.
 */
export function moveMissionToDeliverable(stored: readonly Deliverable[], missionNumber: number, targetId: string | null, now: ISODateTime): Deliverable[] {
  if (targetId !== null && !stored.some((deliverable) => deliverable.id === targetId)) throw new Error("Deliverable not found");
  return stored.map((deliverable): Deliverable => {
    const member = deliverable.missionNumbers.includes(missionNumber);
    const excluded = (deliverable.excludedNumbers ?? []).includes(missionNumber);
    const target = deliverable.id === targetId;
    if (target ? member && deliverable.membersPinned : !member && !(excluded && targetId !== null)) return deliverable;
    const { excludedNumbers: _previous, ...rest } = deliverable;
    const kept = (deliverable.excludedNumbers ?? []).filter((number) => number !== missionNumber);
    const missionNumbers = target ? [...new Set([...deliverable.missionNumbers, missionNumber])].sort((a, b) => a - b) : deliverable.missionNumbers.filter((number) => number !== missionNumber);
    const exclusions = targetId === null && member ? [...kept, missionNumber].sort((a, b) => a - b) : kept;
    return { ...rest, missionNumbers, ...(exclusions.length > 0 ? { excludedNumbers: exclusions } : {}), membersPinned: true, source: "owner", updatedAt: now };
  });
}

/** The owner sets the release flag of a deliverable, or removes it (`null`); setting one settles a pending proposal. Pure; throws when the deliverable is unknown. Validation and the merged-mission refusal are the service's. */
export function setDeliverableReleaseFlag(stored: readonly Deliverable[], id: string, flag: string | null, now: ISODateTime): Deliverable[] {
  if (!stored.some((deliverable) => deliverable.id === id)) throw new Error("Deliverable not found");
  return stored.map((deliverable): Deliverable => {
    if (deliverable.id !== id || ((deliverable.releaseFlag ?? null) === flag && !(flag && deliverable.proposedReleaseFlag))) return deliverable;
    const { releaseFlag: _previous, proposedReleaseFlag, ...rest } = deliverable;
    return { ...rest, ...(flag ? { releaseFlag: flag } : proposedReleaseFlag ? { proposedReleaseFlag } : {}), updatedAt: now };
  });
}

function overlapOf(stored: Deliverable, group: ProposedDeliverable): number {
  return stored.missionNumbers.filter((number) => group.missionNumbers.includes(number)).length;
}

/** Whether two lists hold the same deliverables in the same order, revisions (`updatedAt`) included; the order of their keys does not matter, unlike `JSON.stringify`. Pure. */
export function sameDeliverables(a: readonly Deliverable[], b: readonly Deliverable[]): boolean {
  return a.length === b.length && a.every((deliverable, index) => deliverable.id === b[index].id && deliverable.updatedAt === b[index].updatedAt && deliverable.createdAt === b[index].createdAt && deliverable.regroupedFor === b[index].regroupedFor && sameDeliverable(deliverable, b[index]));
}

function sameDeliverable(a: Deliverable, b: Deliverable): boolean {
  return (
    a.name === b.name &&
    a.summary === b.summary &&
    a.source === b.source &&
    !!a.namePinned === !!b.namePinned &&
    !!a.membersPinned === !!b.membersPinned &&
    a.missionNumbers.length === b.missionNumbers.length &&
    a.missionNumbers.every((number, index) => number === b.missionNumbers[index]) &&
    (a.excludedNumbers ?? []).join() === (b.excludedNumbers ?? []).join() &&
    a.releaseFlag === b.releaseFlag &&
    a.proposedReleaseFlag === b.proposedReleaseFlag &&
    a.dismissedReleaseFlag === b.dismissedReleaseFlag
  );
}

/**
 * The release flag fields a regrouped or re-derived deliverable inherits from
 * the stored one it matches: its release flag, its dismissed proposal and its
 * pending proposal, which `proposed` (a fresh one from the Release Manager)
 * replaces unless the owner dismissed that very name. A deliverable with a
 * release flag has no proposal.
 */
function releaseFlagFields(match: Deliverable | undefined, proposed?: string): Pick<Deliverable, "releaseFlag" | "proposedReleaseFlag" | "dismissedReleaseFlag"> {
  const pending = proposed && proposed !== match?.dismissedReleaseFlag ? proposed : match?.proposedReleaseFlag;
  return {
    ...(match?.releaseFlag ? { releaseFlag: match.releaseFlag } : pending ? { proposedReleaseFlag: pending } : {}),
    ...(match?.dismissedReleaseFlag ? { dismissedReleaseFlag: match.dismissedReleaseFlag } : {}),
  };
}

/** Drops the pending release flag proposals of deliverables that no longer qualify (`canProposeReleaseFlag`), after a regrouping or a mission changed type. Pure. */
export function dropIneligibleReleaseFlagProposals(deliverables: readonly Deliverable[], missions: readonly Pick<Mission, "number" | "type">[]): Deliverable[] {
  const types = new Map(missions.map((mission) => [mission.number, mission.type]));
  return deliverables.map((deliverable) => {
    if (!deliverable.proposedReleaseFlag || canProposeReleaseFlag(deliverable.missionNumbers, types)) return deliverable;
    const { proposedReleaseFlag: _dropped, ...rest } = deliverable;
    return rest;
  });
}

/** The owner dismisses the release flag the Release Manager proposed: the proposal goes and the same name is not proposed again. Pure; throws when the deliverable is unknown or has no proposal. */
export function dismissReleaseFlagProposal(stored: readonly Deliverable[], id: string, now: ISODateTime): Deliverable[] {
  const target = stored.find((deliverable) => deliverable.id === id);
  if (!target) throw new Error("Deliverable not found");
  if (!target.proposedReleaseFlag) throw new Error("The deliverable has no proposed release flag");
  return stored.map((deliverable): Deliverable => {
    if (deliverable.id !== id) return deliverable;
    const { proposedReleaseFlag, ...rest } = deliverable;
    return { ...rest, dismissedReleaseFlag: proposedReleaseFlag, updatedAt: now };
  });
}

function summarize(members: readonly Mission[]): string {
  return members.map((mission) => mission.title).join("; ");
}

/**
 * The deliverables of a project: unreleased missions linked by
 * `Mission.exploration`, `Mission.splitFrom` or `dependsOn` share one; an
 * unlinked feature or design mission is its own; an unlinked bug,
 * improvement or chore belongs to none. Released and cancelled missions are
 * never included. Pure and deterministic: the same input gives the same
 * deliverables, ordered by their lowest mission number.
 *
 * Owner pins win. A deliverable with pinned members keeps exactly the
 * members of it that are still unreleased, and those missions leave
 * derivation. A pinned name goes to the derived group that shares the most
 * missions with the pinned deliverable, and is dropped when none does.
 *
 * A deliverable with an accepted release flag likewise keeps its unreleased
 * members (those an owner pin has not taken), its name, summary and flag, so
 * neither derivation nor a later proposal regroups it.
 */
export function deriveDeliverables(input: DeriveDeliverablesInput): Deliverable[] {
  const { projectId, now } = input;
  const existing = [...(input.existing ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  const byId = new Map(input.missions.map((mission) => [mission.id, mission]));
  const open = input.missions.filter((mission) => mission.status !== "released" && mission.status !== "cancelled");
  const openByNumber = new Map(open.map((mission) => [mission.number, mission]));

  const usedIds = new Set<string>();
  const result: Deliverable[] = [];

  // 1. Pinned memberships, then those of deliverables with an accepted release flag.
  const pinnedNumbers = new Set<number>();
  const excludedNumbers = new Set<number>();
  for (const stored of [...existing.filter((entry) => entry.membersPinned), ...existing.filter((entry) => !entry.membersPinned)]) {
    if (!stored.membersPinned && !stored.releaseFlag) continue;
    if (!stored.membersPinned) {
      const members = [...new Set(stored.missionNumbers)].filter((number) => openByNumber.has(number) && !pinnedNumbers.has(number)).sort((a, b) => a - b);
      if (members.length === 0) continue;
      for (const number of members) pinnedNumbers.add(number);
      usedIds.add(stored.id);
      const next: Deliverable = { ...stored, missionNumbers: members, updatedAt: now };
      result.push(sameDeliverable(stored, next) ? stored : next);
      continue;
    }
    const members = [...new Set(stored.missionNumbers)].filter((number) => openByNumber.has(number) && !pinnedNumbers.has(number)).sort((a, b) => a - b);
    // Owner exclusions are kept while the mission is still open; a released mission never comes back.
    const excluded = [...new Set(stored.excludedNumbers ?? [])].filter((number) => openByNumber.has(number)).sort((a, b) => a - b);
    if (members.length === 0 && excluded.length === 0) continue;
    for (const number of members) pinnedNumbers.add(number);
    for (const number of excluded) excludedNumbers.add(number);
    usedIds.add(stored.id);
    const { excludedNumbers: _previous, ...rest } = stored;
    const next: Deliverable = { ...rest, missionNumbers: members, ...(excluded.length > 0 ? { excludedNumbers: excluded } : {}), source: "owner", updatedAt: now };
    result.push(sameDeliverable(stored, next) ? stored : next);
  }

  // 2. Union-find over the links between the remaining missions. A mission pinned to a deliverable stays there even if another one excludes it.
  const free = open.filter((mission) => !pinnedNumbers.has(mission.number) && !excludedNumbers.has(mission.number));
  const freeIds = new Set(free.map((mission) => mission.id));
  const parent = new Map(free.map((mission) => [mission.id, mission.id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    while (parent.get(id) !== root) {
      const next = parent.get(id)!;
      parent.set(id, root);
      id = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    const [rootA, rootB] = [find(a), find(b)];
    if (rootA !== rootB) parent.set(rootA > rootB ? rootA : rootB, rootA > rootB ? rootB : rootA);
  };
  const linked = new Set<string>();
  const link = (a: string, b: string) => {
    if (!freeIds.has(a) || !freeIds.has(b) || a === b) return;
    union(a, b);
    linked.add(a);
    linked.add(b);
  };
  const firstByKey = new Map<string, string>();
  for (const mission of free) {
    for (const key of [mission.exploration && `e:${mission.exploration.id}`, mission.splitFrom && `s:${mission.splitFrom.id}`]) {
      if (!key) continue;
      const first = firstByKey.get(key);
      if (first) link(first, mission.id);
      else firstByKey.set(key, mission.id);
      // A mission that came out of an exploration or a split is linked even when it is alone in it.
      linked.add(mission.id);
    }
    // The parent of a split joins its parts when it is still unreleased.
    if (mission.splitFrom) link(mission.splitFrom.id, mission.id);
    for (const dependency of mission.dependsOn) link(dependency, mission.id);
  }

  const groups = new Map<string, Mission[]>();
  for (const mission of free) {
    if (!linked.has(mission.id) && !STANDALONE_TYPES.has(mission.type)) continue;
    const root = find(mission.id);
    groups.set(root, [...(groups.get(root) ?? []), mission]);
  }

  // 3. Name each group, then match it with a stored deliverable to inherit its id, creation date and name pin.
  const derived = [...groups.values()]
    .map((members) => members.sort((a, b) => a.number - b.number))
    .sort((a, b) => a[0].number - b[0].number)
    .map((members) => {
      const explored = members.find((mission) => mission.exploration);
      const parts = members.find((mission) => mission.splitFrom);
      let source: DeliverableSource = "mission";
      let name = members[0].title;
      if (explored) {
        source = "exploration";
        name = input.explorationTitles?.get(explored.exploration!.id) ?? name;
      } else if (parts) {
        source = "split";
        name = byId.get(parts.splitFrom!.id)?.title ?? name;
      } else if (members.length > 1) {
        source = "dependency";
      }
      return { members, source, name };
    });

  const claimed = new Set<string>(usedIds);
  for (const group of derived) {
    const numbers = group.members.map((mission) => mission.number);
    let match: Deliverable | undefined;
    let best = 0;
    for (const stored of existing) {
      if (claimed.has(stored.id) || stored.membersPinned) continue;
      const overlap = stored.missionNumbers.filter((number) => numbers.includes(number)).length;
      if (overlap > best) [match, best] = [stored, overlap];
    }
    if (match) claimed.add(match.id);
    let id = match?.id;
    if (!id) {
      const base = `deliverable-${projectId}-${numbers[0]}`;
      id = base;
      for (let n = 2; claimed.has(id) || existing.some((stored) => stored.id === id); n += 1) id = `${base}-${n}`;
      claimed.add(id);
    }
    const next: Deliverable = {
      id,
      projectId,
      name: match?.namePinned ? match.name : group.name,
      summary: summarize(group.members),
      missionNumbers: numbers,
      source: group.source,
      ...(match?.namePinned ? { namePinned: true } : {}),
      ...releaseFlagFields(match),
      createdAt: match?.createdAt ?? now,
      updatedAt: now,
    };
    result.push(match && sameDeliverable(match, next) ? match : next);
  }

  // A pinned deliverable emptied by the owner only holds exclusions: it sorts last.
  const first = (deliverable: Deliverable) => deliverable.missionNumbers[0] ?? Infinity;
  return result.sort((a, b) => (first(a) === first(b) ? a.id.localeCompare(b.id) : first(a) < first(b) ? -1 : 1));
}
