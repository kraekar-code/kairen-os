/**
 * Acceptance criteria are what QA and review judge a pull request against,
 * and what they cite to send it back (`[AC2] …`): a criterion that names no
 * observable value, state or threshold gives them nothing to check, and the
 * correction rounds chase opinions instead.
 */

/** Words that name a quality instead of an observable value, state or threshold (English and French). */
const VAGUE_WORDS = [
  "works well",
  "work well",
  "works correctly",
  "work correctly",
  "properly",
  "as expected",
  "is fast",
  "quickly",
  "robust",
  "clean",
  "user-friendly",
  "intuitive",
  "seamless",
  "seamlessly",
  "nice",
  "appropriate",
  "appropriately",
  "correctement",
  "fonctionne bien",
  "comme prévu",
  "rapide",
  "robuste",
  "propre",
  "intuitif",
  "intuitive",
  "fluide",
];

export interface VagueCriterion {
  /** 0-based position in the list. */
  index: number;
  criterion: string;
  /** The vague words found, in list order. */
  words: string[];
}

function escape(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PATTERNS = VAGUE_WORDS.map((word) => ({
  word,
  pattern: new RegExp(
    `(?<![\\p{L}\\p{N}-])${escape(word)}(?![\\p{L}\\p{N}-])`,
    "iu",
  ),
}));

/** The criteria that rest on a vague word, with the words found; [] when every criterion names something observable. */
export function vagueCriteria(criteria: readonly string[]): VagueCriterion[] {
  return criteria.flatMap((criterion, index) => {
    const words = PATTERNS.filter(({ pattern }) => pattern.test(criterion)).map(
      ({ word }) => word,
    );
    return words.length ? [{ index, criterion, words }] : [];
  });
}

/** What the Product Owner is told when its criteria rest on vague words, so it rewrites them once. */
export function vagueCriteriaNote(vague: readonly VagueCriterion[]): string {
  return [
    "## Rewrite these acceptance criteria",
    "Each of them rests on a word that names no observable value, state or threshold. Rewrite them so a test or a short manual check can confirm or refute each one (a page shows X, a command exits with Y, an API returns Z), and keep the rest of your answer as it was.",
    ...vague.map(
      (item) =>
        `- "${item.criterion}" (${item.words.map((word) => `“${word}”`).join(", ")})`,
    ),
  ].join("\n");
}

/**
 * The acceptance criteria an exploration agreed on, as its mission's request
 * lists them under "Acceptance criteria agreed in Exploration #n:"
 * (`explorationRequest`), in order; [] when the request lists none. A line
 * that does not open a new item continues the one before it.
 */
export function agreedCriteria(request: string): string[] {
  const lines = request.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^Acceptance criteria agreed in Exploration #\d+:\s*$/.test(line.trim()));
  if (start < 0) return [];
  const items: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) break;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item) items.push(item[1].trim());
    else if (items.length) items[items.length - 1] = `${items[items.length - 1]} ${line.trim()}`;
    else break;
  }
  return items.filter(Boolean);
}

export interface UncoveredCriterion {
  /** 0-based position among the agreed criteria. */
  index: number;
  criterion: string;
}

/**
 * The agreed criteria the specification does not carry, by the Product
 * Owner's own account: `carriedBy[k]` is the 1-based number of the
 * specification's criterion that carries agreed criterion k. One with no
 * entry, a number outside the list, or a criterion already claimed by an
 * earlier agreed one (two merged into one) is uncovered.
 */
export function uncoveredAgreedCriteria(agreed: readonly string[], carriedBy: readonly number[], criteriaCount: number): UncoveredCriterion[] {
  const claimed = new Set<number>();
  return agreed.flatMap((criterion, index) => {
    const number = carriedBy[index];
    const valid = Number.isInteger(number) && number >= 1 && number <= criteriaCount && !claimed.has(number);
    if (valid) claimed.add(number);
    return valid ? [] : [{ index, criterion }];
  });
}

/** What the Product Owner is told when its specification leaves out agreed criteria, so it puts them back once. */
export function uncoveredAgreedCriteriaNote(uncovered: readonly UncoveredCriterion[]): string {
  return [
    "## Keep these agreed acceptance criteria",
    "The exploration agreed on these criteria, and your specification does not carry each of them as a criterion of its own (agreedCriteria gives none, an invalid number, or one already given to another). Add each one, reworded only to make it testable, give its number in agreedCriteria, and keep the rest of your answer as it was.",
    ...uncovered.map((item) => `- Agreed criterion ${item.index + 1}: "${item.criterion}"`),
  ].join("\n");
}
