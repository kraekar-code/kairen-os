import type { MissionPriority, MissionType } from "./types";

/**
 * What Kairen does with a sentence typed (or dictated) into "What do you want
 * to work on?" before any model is involved: route it, and give it a
 * provisional title and type the Product Owner will refine. Also the basis
 * of duplicate detection, which must work without a model too.
 */

export type RequestKind = "mission" | "release";

export interface RequestClassification {
  kind: RequestKind;
  type: MissionType;
  priority: MissionPriority;
  title: string;
}

/**
 * A release request is a short command ("prepare the next release", "ship
 * it"): one sentence on one line, at most this long. A longer request that
 * only mentions a release ("Ship incomplete deliverables dark behind a release
 * flag", then its details) is a mission.
 */
const RELEASE_REQUEST_MAX_LENGTH = 120;

const RELEASE_PATTERNS = [
  /\b(prepare|plan|cut|ship|publish|create|start|do)\b[^.?!]{0,40}\b(release|version)\b/i,
  /\brelease\s+v?\d+(\.\d+)*\b/i,
  /^\s*(release|ship it)\b/i,
  /\b(deploy|ship|push)\b[^.?!]{0,30}\bto production\b/i,
];

const TYPE_PATTERNS: Array<[MissionType, RegExp]> = [
  ["bug", /\b(bug|fix|broken|crash(es|ing)?|error|fails?|failing|cannot|can't|can not|doesn't|does not|won't|regression|wrong)\b/i],
  ["design", /\b(redesign|ux|ui|layout|visual|look and feel|navigation|confusing)\b/i],
  ["improvement", /\b(improve|faster|slow|performance|optimi[sz]e|refactor|clean ?up|simplif(y|ied)|better)\b/i],
  ["chore", /\b(upgrade|bump|dependenc(y|ies)|ci|lint|docs?|documentation|readme)\b/i],
];

export function isReleaseRequest(text: string): boolean {
  const command = text.trim();
  // A line break, or a sentence end followed by more text, makes it more than one sentence.
  if (command.length > RELEASE_REQUEST_MAX_LENGTH || /\n|[.!?]\s+\S/.test(command)) return false;
  return RELEASE_PATTERNS.some((pattern) => pattern.test(command));
}

export function guessMissionType(text: string): MissionType {
  for (const [type, pattern] of TYPE_PATTERNS) if (pattern.test(text)) return type;
  return "feature";
}

export function guessPriority(text: string, type: MissionType): MissionPriority {
  if (/\b(urgent|asap|critical|blocker|outage|production is down|immediately)\b/i.test(text)) return "urgent";
  if (type === "bug") return "high";
  if (/\b(when you can|eventually|someday|low priority|nice to have)\b/i.test(text)) return "low";
  return "normal";
}

/** First sentence, trimmed to a readable title. */
export function draftTitle(text: string, maxLength = 80): string {
  const firstSentence = text.trim().split(/(?<=[.!?])\s+|\n/)[0] ?? "";
  let title = firstSentence.replace(/[.!?\s]+$/, "").replace(/\s+/g, " ").trim();
  if (title.length > maxLength) {
    const cut = title.slice(0, maxLength);
    const space = cut.lastIndexOf(" ");
    title = `${(space > maxLength / 2 ? cut.slice(0, space) : cut).trim()}…`;
  }
  return title ? title.charAt(0).toUpperCase() + title.slice(1) : "Untitled request";
}

export function classifyRequest(text: string): RequestClassification {
  const type = guessMissionType(text);
  return {
    kind: isReleaseRequest(text) ? "release" : "mission",
    type,
    priority: guessPriority(text, type),
    title: draftTitle(text),
  };
}

// ----- similarity ----------------------------------------------------------

const STOPWORDS = new Set(
  "a an and are as at be but by can could do does for from has have i in into is it its make me my of on or our please should so that the their them then there these this to up us want we when where which will with would you your users user".split(
    " ",
  ),
);

/** Lower-cased content words, crudely singularised so "screenshots" matches "screenshot". */
export function contentTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of text.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue;
    tokens.add(raw.length > 4 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw);
  }
  return tokens;
}

/** Jaccard similarity of the content words, 0..1. */
export function similarity(a: string, b: string): number {
  const left = contentTokens(a);
  const right = contentTokens(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

export interface SimilarItem<T> {
  item: T;
  score: number;
}

/** Candidates at least `threshold` similar to `text`, best first. */
export function findSimilar<T>(text: string, candidates: ReadonlyArray<{ text: string; item: T }>, threshold = 0.45, limit = 3): SimilarItem<T>[] {
  return candidates
    .map(({ text: candidate, item }) => ({ item, score: similarity(text, candidate) }))
    .filter(({ score }) => score >= threshold)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
