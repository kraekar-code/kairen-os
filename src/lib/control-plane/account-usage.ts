import { isTerminal } from "./domain/mission-machine";
import type { ControlStore } from "./store/store";

/** The account's missions neither released nor cancelled, over every project, archived ones included. */
export async function openMissions(store: Pick<ControlStore, "listProjects" | "countMissionsByStatus">, ownerId: string): Promise<number> {
  const ids = (await store.listProjects(ownerId)).map(({ id }) => id);
  if (ids.length === 0) return 0;
  return (await store.countMissionsByStatus(ids)).reduce((total, { status, count }) => (isTerminal(status) ? total : total + count), 0);
}
