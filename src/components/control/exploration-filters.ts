import type { ExplorationActivity, ExplorationNextAction } from "@/lib/control-plane/explorations";
import type { Exploration, ExplorationListing } from "@/lib/control-plane/domain/types";

export const EXPLORATION_FILTERS = [
  { id: "open", label: "Open" },
  { id: "yours", label: "Mine" },
  { id: "converted", label: "Converted" },
  { id: "archived", label: "Set aside" },
] as const;

export type ExplorationFilter = (typeof EXPLORATION_FILTERS)[number]["id"];

/** An exploration as the list shows it: plain data, so a server page can hand it to the client list. */
export interface ExplorationRow {
  id: string;
  number: number;
  title: string;
  status: Exploration["status"];
  updatedAt: string;
  questions: number;
  mission?: { number: number };
  activity?: ExplorationActivity;
  nextAction?: ExplorationNextAction;
  href: string;
  /** Set on the cross-project list, where the project is not implied. */
  projectName?: string;
}

/** What a row calls the exploration: its title, else the start of its first question. */
export function explorationLabel(exploration: { title: string; messages: ReadonlyArray<{ content: string }> }): string {
  return exploration.title || exploration.messages[0]?.content.slice(0, 80) || "Question with images";
}

export function explorationRow(
  exploration: Pick<ExplorationListing, "id" | "number" | "title" | "status" | "updatedAt" | "mission"> & { messages: ReadonlyArray<{ author: string; content: string }> },
  extra: { href: string; activity?: ExplorationActivity; nextAction?: ExplorationNextAction; projectName?: string },
): ExplorationRow {
  return {
    id: exploration.id,
    number: exploration.number,
    title: explorationLabel(exploration),
    status: exploration.status,
    updatedAt: exploration.updatedAt,
    questions: exploration.messages.filter((message) => message.author === "human").length,
    ...(exploration.mission ? { mission: { number: exploration.mission.number } } : {}),
    ...extra,
  };
}

/** Whether a row belongs under a tab: "Mine" is the open explorations waiting for the owner's reply. */
export function matchesFilter(row: Pick<ExplorationRow, "status" | "nextAction">, filter: ExplorationFilter): boolean {
  switch (filter) {
    case "open":
      return row.status === "open";
    case "yours":
      return row.status === "open" && row.nextAction === "Your turn";
    case "converted":
      return row.status === "converted";
    case "archived":
      return row.status === "archived";
  }
}

/** The rows under a tab whose title contains the search (case and accents aside), in the order given. */
export function filterExplorations<T extends Pick<ExplorationRow, "status" | "nextAction" | "title">>(rows: readonly T[], filter: ExplorationFilter, search: string): T[] {
  const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const needle = fold(search.trim());
  return rows.filter((row) => matchesFilter(row, filter) && (!needle || fold(row.title).includes(needle)));
}
