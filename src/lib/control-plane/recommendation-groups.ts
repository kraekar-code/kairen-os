import { ROLE_INFO } from "./agents/catalog";
import type { AgentRole } from "./domain/types";
import { cheaperClaudeModel, HIGH_DEVELOPER_RUN_USD, type Recommendation, type RecommendationCategory } from "./recommendations";

/**
 * The Costs page's recommendations, grouped: the same finding made on several
 * missions — same category and subject, say "rework:rounds" — is one entry
 * with the missions it was seen on and what it could have saved on all of
 * them, and the entries come most money saved first. Each entry states the
 * one action to execute (`recommendationAction`), which also seeds the
 * exploration its "Explore" opens (`recommendationExplorationQuestion`).
 */

/** What grouping reads of a recommendation; the Costs page's items carry their project's slug and what was opened from them. */
export type GroupableRecommendation = Pick<Recommendation, "id" | "missionId" | "missionNumber" | "category" | "title" | "rationale" | "estimatedSavingsUsd"> & {
  projectSlug?: string;
  /** A mission created from it before recommendations opened explorations (#42). */
  createdMission?: { id: string; number: number; projectSlug: string };
  /** The exploration its "Explore" opened. */
  createdExploration?: { id: string; number: number; projectSlug: string };
};

export interface RecommendationGroup<T extends GroupableRecommendation = GroupableRecommendation> {
  /** `<category>:<subject>`: the same improvement whatever mission it was found on. */
  key: string;
  category: RecommendationCategory;
  title: string;
  /** The single concrete action to execute. */
  action: string;
  /** The recommendations grouped, most money saved first. */
  recommendations: T[];
  /** How many missions the finding was made on. */
  missionCount: number;
  /** What following it would have saved on all of them, in USD; absent when none could be computed. */
  totalSavingsUsd?: number;
  /** The recommendation "Explore" acts on: the one an exploration (or, earlier, a mission) was already opened from, else the one that saved the most. */
  lead: T;
}

function usd(value: number): string {
  return `$${value.toFixed(2)}`;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The finding's subject: its id is `<mission id>:<category>:<subject>`. */
export function recommendationSubject(recommendation: Pick<Recommendation, "id" | "missionId" | "category">): string {
  const prefix = `${recommendation.missionId}:${recommendation.category}:`;
  return recommendation.id.startsWith(prefix) ? recommendation.id.slice(prefix.length) : recommendation.id;
}

/** The key the same improvement shares across missions. */
export function recommendationKey(recommendation: Pick<Recommendation, "id" | "missionId" | "category">): string {
  return `${recommendation.category}:${recommendationSubject(recommendation)}`;
}

function roleLabel(role: string): string | undefined {
  return (ROLE_INFO as Record<string, { label: string } | undefined>)[role as AgentRole]?.label;
}

/** The one thing to do about a finding, stated as an instruction; undefined for a subject it does not know. */
export function recommendationAction(category: RecommendationCategory, subject: string): string | undefined {
  switch (category) {
    case "rework":
      return "Require testable acceptance criteria in every mission specification, and have the developer run the project's tests, lint, type-check and build, and fix what fails, before handing a pull request over to QA and review.";
    case "model_choice": {
      const separator = subject.indexOf(":");
      const role = roleLabel(subject.slice(0, separator));
      const model = subject.slice(separator + 1);
      const cheaper = separator > 0 ? cheaperClaudeModel(model) : undefined;
      if (!role || !cheaper) return undefined;
      return `Switch the ${role} from ${model} to ${cheaper.model} (${cheaper.label}) in the team's model settings, then check its verdicts on the next missions.`;
    }
    case "run_cost": {
      if (subject === "developer") {
        return `Split work whose developer runs cost ${usd(HIGH_DEVELOPER_RUN_USD)} or more into smaller missions, and name the files to change in each specification, so every run reads less context.`;
      }
      const role = roleLabel(subject);
      if (!role) return undefined;
      return `Cut what the ${role} sends per model call: pass it only the relevant diff and a short history, and keep the stable part of its prompt cacheable.`;
    }
    case "timeline":
      return "Settle scope, limits and open decisions in the specification before a mission starts, so it does not stop to wait for an answer.";
    case "seat_effort": {
      const role = roleLabel(subject);
      if (!role) return undefined;
      return `Lower the ${role} seat's effort from high to medium in the team settings, then check its verdicts on the next missions.`;
    }
    case "send_backs":
      return "Add instructions to the Developer's seat to check every acceptance criterion and run the project's tests, lint, type-check and build before handing over, or move the seat to a stronger model.";
    case "agent_rework": {
      const role = roleLabel(subject);
      if (!role) return undefined;
      return `Tune the ${role} seat — its instructions, model or effort — so its first pass holds up and fewer of its runs are repeated after a return to development.`;
    }
  }
}

function bySavings(a: GroupableRecommendation, b: GroupableRecommendation): number {
  return (b.estimatedSavingsUsd ?? -1) - (a.estimatedSavingsUsd ?? -1) || b.missionNumber - a.missionNumber || a.id.localeCompare(b.id);
}

/**
 * The recommendations grouped by the improvement they stand for, the one
 * that saves the most first: by total saving, then by how many missions it
 * was seen on. Entries with no estimated saving come last.
 */
export function groupRecommendations<T extends GroupableRecommendation>(recommendations: readonly T[]): RecommendationGroup<T>[] {
  const byKey = new Map<string, T[]>();
  for (const recommendation of recommendations) {
    const key = recommendationKey(recommendation);
    byKey.set(key, [...(byKey.get(key) ?? []), recommendation]);
  }
  const groups = [...byKey].map(([key, members]): RecommendationGroup<T> => {
    const sorted = [...members].sort(bySavings);
    const first = sorted[0];
    const savings = sorted.flatMap((member) => (member.estimatedSavingsUsd !== undefined ? [member.estimatedSavingsUsd] : []));
    return {
      key,
      category: first.category,
      title: first.title,
      action: recommendationAction(first.category, recommendationSubject(first)) ?? first.title,
      recommendations: sorted,
      missionCount: new Set(sorted.map((member) => member.missionId)).size,
      ...(savings.length ? { totalSavingsUsd: round(savings.reduce((sum, value) => sum + value, 0)) } : {}),
      lead: sorted.find((member) => member.createdExploration) ?? sorted.find((member) => member.createdMission) ?? first,
    };
  });
  return groups.sort(
    (a, b) => (b.totalSavingsUsd ?? -1) - (a.totalSavingsUsd ?? -1) || b.missionCount - a.missionCount || a.key.localeCompare(b.key),
  );
}

/** Why, with the rationale seen on each mission, and where it came from. */
function recommendationEvidence(group: Pick<RecommendationGroup, "recommendations" | "missionCount" | "totalSavingsUsd">): [string, string] {
  const count = group.missionCount;
  const saving = group.totalSavingsUsd !== undefined ? `, where it could have saved ${usd(group.totalSavingsUsd)} in total` : "";
  const evidence = group.recommendations.map((member) => `- Mission #${member.missionNumber}${member.projectSlug ? ` (${member.projectSlug})` : ""}: ${member.rationale.trim()}`);
  const numbers = group.recommendations.map((member) => `#${member.missionNumber}`).join(", ");
  return [
    `Why: Kairen found this on ${count} merged mission${count === 1 ? "" : "s"}${saving}.\n${evidence.join("\n")}`,
    `From Kairen's cost recommendation on Mission${group.recommendations.length === 1 ? "" : "s"} ${numbers}.`,
  ];
}

/**
 * The first message of the exploration a grouped recommendation opens (the
 * Costs page's "Explore"): the recommendation — title, suggested change,
 * rationale on each mission — and what to discuss about it, within `max`
 * characters (the evidence is cut first).
 */
export function recommendationExplorationQuestion(group: Pick<RecommendationGroup, "title" | "action" | "recommendations" | "missionCount" | "totalSavingsUsd">, max: number): string {
  const intro = "Kairen made this cost recommendation. Let's discuss whether and how to apply it to Kairen before any mission is created: is it still worth doing, what would change, and what could go wrong?";
  const suggested = `Suggested change: ${group.action.trim()}`;
  const whole = [intro, `Recommendation: ${group.title.trim()}`, suggested, ...recommendationEvidence(group)].join("\n\n");
  return whole.length > max ? `${whole.slice(0, max - 1).trimEnd()}…` : whole;
}
