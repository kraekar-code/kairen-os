import { isMerged } from "../ai-usage";
import type { ISODateTime, Mission, RunArticle } from "../domain/types";
import { developmentRounds, isSendBackRound } from "../usage";

/**
 * Whether a skill or a knowledge article helps: the missions its agent worked
 * on with it, against the ones just before. The measure is the same for every
 * agent, how many merged missions QA or Code Review sent back at least once.
 * It compares, it does not prove: whatever else changed in between counts too.
 */

/** Merged missions needed on each side before the two are compared. */
export const EFFECT_MIN_MISSIONS = 5;

/** One run of a role on a mission, with the articles it carried. */
export interface ArticleRun {
  missionId: string;
  startedAt: ISODateTime;
  articles: RunArticle[];
}

export interface SentBack {
  sentBack: number;
  missions: number;
}

export interface ArticleEffect {
  /** Missions whose first run carried the article, merged or not. */
  used: number;
  /** Of these, the merged ones. */
  with: SentBack;
  /** The merged missions just before the article's first use, at most as many as `with` (and at least `EFFECT_MIN_MISSIONS` when there are). */
  before: SentBack;
  /** Both sides reach `EFFECT_MIN_MISSIONS`. */
  comparable: boolean;
}

function sentBack(missions: readonly Mission[]): SentBack {
  return { sentBack: missions.filter((mission) => developmentRounds(mission.history).some(isSendBackRound)).length, missions: missions.length };
}

/**
 * One article's effect, from its role's runs. A mission counts on the side of
 * its first run: one already under way when the article was given belongs to
 * neither.
 */
export function articleEffect(articleId: string, runs: readonly ArticleRun[], missions: readonly Mission[]): ArticleEffect {
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const ordered = [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const carries = (run: ArticleRun) => run.articles.some((article) => article.id === articleId);
  const firstUse = ordered.find(carries)?.startedAt;
  const first = new Map<string, ArticleRun>();
  const touched = new Set<string>();
  for (const run of ordered) {
    if (!first.has(run.missionId)) first.set(run.missionId, run);
    if (carries(run)) touched.add(run.missionId);
  }
  const merged = (run: ArticleRun): Mission[] => {
    const mission = byId.get(run.missionId);
    return mission && isMerged(mission) ? [mission] : [];
  };
  const using = [...first.values()].filter(carries);
  const withIt = using.flatMap(merged);
  const earlier = firstUse ? [...first.values()].filter((run) => run.startedAt < firstUse && !touched.has(run.missionId)).flatMap(merged) : [];
  const before = earlier.slice(-Math.max(withIt.length, EFFECT_MIN_MISSIONS));
  return { used: using.length, with: sentBack(withIt), before: sentBack(before), comparable: withIt.length >= EFFECT_MIN_MISSIONS && before.length >= EFFECT_MIN_MISSIONS };
}

export function articleEffects(ids: readonly string[], runs: readonly ArticleRun[], missions: readonly Mission[]): Record<string, ArticleEffect> {
  return Object.fromEntries(ids.map((id) => [id, articleEffect(id, runs, missions)]));
}

/** The effect in words, and which way it went; no direction until the two sides can be compared. */
export function effectLine(effect: ArticleEffect): { text: string; trend?: "better" | "worse" | "same" } {
  const { used, with: now, before, comparable } = effect;
  if (used === 0) return { text: "Not used on a mission yet" };
  if (!comparable) {
    if (now.missions < EFFECT_MIN_MISSIONS) return { text: `Too early to tell: ${now.missions} of the ${EFFECT_MIN_MISSIONS} merged missions needed` };
    return { text: `${now.sentBack} of ${now.missions} missions sent back by QA or review, too few missions before it to compare` };
  }
  const gap = now.sentBack / now.missions - before.sentBack / before.missions;
  return {
    text: `${now.sentBack} of ${now.missions} missions sent back by QA or review, ${before.sentBack} of ${before.missions} before it`,
    trend: Math.abs(gap) < 0.05 ? "same" : gap < 0 ? "better" : "worse",
  };
}
