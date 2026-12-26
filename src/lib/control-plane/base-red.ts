import type { CheckState } from "./domain/types";
import type { GitHubFailedCheck } from "./github/port";

/**
 * Which of a pull request's failing checks already fail on its base branch:
 * a red base is not the mission's failure. Pure: the
 * orchestrator feeds it the pull request's failed checks and those of the
 * base branch's latest completed run.
 *
 * A check is identified by its name, and the tests it names by the
 * `path:line` of its error annotations (`listFailedChecks`' format,
 * `path:line: message`). A pull request's failing check is base-shared when
 * the base fails the same check and, if the pull request's annotations name
 * tests, the base's annotations name every one of them: a pull request that
 * breaks one more test in a check the base already fails stays the developer's.
 */

export interface CiFailureClassification {
  /** The pull request's failing checks the base branch fails too. */
  shared: GitHubFailedCheck[];
  /** The pull request's own failing checks. */
  specific: GitHubFailedCheck[];
}

const ANNOTATION_LOCATION = /^(\S.*?):(\d+): /;

/** The tests a failed check's annotations name, `path:line`, without duplicates. */
export function failingTests(check: Pick<GitHubFailedCheck, "annotations">): string[] {
  const tests = check.annotations.map((annotation) => ANNOTATION_LOCATION.exec(annotation)).filter((match): match is RegExpExecArray => Boolean(match));
  return [...new Set(tests.map((match) => `${match[1]}:${match[2]}`))];
}

function sharedWithBase(check: GitHubFailedCheck, base: readonly GitHubFailedCheck[]): boolean {
  const same = base.filter((failed) => failed.name.trim() === check.name.trim());
  if (same.length === 0) return false;
  const tests = failingTests(check);
  if (tests.length === 0) return true;
  const baseTests = new Set(same.flatMap(failingTests));
  return tests.every((test) => baseTests.has(test));
}

/** Splits the pull request's failing checks into those its base branch fails too and its own. */
export function classifyCiFailures(pullRequest: readonly GitHubFailedCheck[], base: readonly GitHubFailedCheck[]): CiFailureClassification {
  const shared: GitHubFailedCheck[] = [];
  const specific: GitHubFailedCheck[] = [];
  for (const check of pullRequest) (sharedWithBase(check, base) ? shared : specific).push(check);
  return { shared, specific };
}

/** Every failure of the pull request is the base branch's too, and there is at least one. */
export function onlyBaseFailures(classification: CiFailureClassification): boolean {
  return classification.shared.length > 0 && classification.specific.length === 0;
}

/** A failing check as the base-red notice names it: `e2e (tests/graph.spec.ts:45)`. */
export function failureLabel(check: GitHubFailedCheck): string {
  const tests = failingTests(check);
  return tests.length ? `${check.name} (${tests.join(", ")})` : check.name;
}

/** The findings that do not blame a check, or a test, the base branch fails: QA reports what the pull request breaks, not what was red before it. */
export function withoutBaseRedFindings(findings: readonly string[], base: readonly GitHubFailedCheck[]): string[] {
  const blamed = base.flatMap((check) => [check.name.trim(), ...failingTests(check)]).filter(Boolean);
  return findings.filter((finding) => !blamed.some((item) => finding.includes(item)));
}

const CI_FAILURE_CLAIM = /\b(CI|checks?)\b[^.\n]*\b(fail\w*|red)\b/i;

/**
 * The findings that do not claim CI fails, when it passes on the head under validation: QA and
 * review read the earlier rounds' findings too, and repeat a red CI the base has fixed since.
 */
export function withoutStaleCiFindings(findings: readonly string[], checks: CheckState): string[] {
  return checks === "passing" ? findings.filter((finding) => !CI_FAILURE_CLAIM.test(finding)) : [...findings];
}
