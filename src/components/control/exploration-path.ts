// No "use client": the exploration page, a Server Component, calls explorationPath() while rendering, and a function exported from a client module cannot be called on the server.

/** The two ways out of an exploration: one mission, reviewed at each step, or a marathon, built alone over long runs. */
export type ExplorationPath = "mission" | "marathon";

/** The path the exploration already took, from what it holds: the most recent of a draft or plan (mission) and a marathon brief. */
export function explorationPath({ draft, plan, marathon }: { draft?: { at: string }; plan?: { at: string }; marathon?: { at: string } }): ExplorationPath | undefined {
  const mission = [draft?.at, plan?.at].filter((at): at is string => Boolean(at)).sort().at(-1);
  if (!marathon) return mission ? "mission" : undefined;
  return mission && mission > marathon.at ? "mission" : "marathon";
}
