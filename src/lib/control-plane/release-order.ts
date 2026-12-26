import type { Mission, Release } from "./domain/types";

type OrderedMission = Pick<Mission, "id" | "number" | "status" | "releaseId">;
type OrderedRelease = Pick<Release, "id" | "missionIds" | "releasedAt">;

/**
 * The missions list's order (Mission #59): missions not released yet first,
 * then released ones by the date of their release, most recent first; within
 * each, the highest number first. A released mission whose release is missing
 * or undated goes after every mission with a dated release.
 */
export function sortByLatestRelease<M extends OrderedMission>(missions: readonly M[], releases: readonly OrderedRelease[]): M[] {
  const byId = new Map(releases.map((release) => [release.id, release]));
  const byMission = new Map<string, OrderedRelease>();
  for (const release of releases) {
    for (const missionId of release.missionIds) if (!byMission.has(missionId)) byMission.set(missionId, release);
  }
  // 0: not released, 1: dated release, 2: released without a dated release.
  const key = (mission: M): { rank: number; time: number } => {
    if (mission.status !== "released") return { rank: 0, time: 0 };
    const release = (mission.releaseId ? byId.get(mission.releaseId) : undefined) ?? byMission.get(mission.id);
    const time = release?.releasedAt ? Date.parse(release.releasedAt) : NaN;
    return Number.isNaN(time) ? { rank: 2, time: 0 } : { rank: 1, time };
  };
  const keys = new Map(missions.map((mission) => [mission, key(mission)]));
  return [...missions].sort((a, b) => {
    const ka = keys.get(a)!;
    const kb = keys.get(b)!;
    return ka.rank - kb.rank || kb.time - ka.time || b.number - a.number;
  });
}
