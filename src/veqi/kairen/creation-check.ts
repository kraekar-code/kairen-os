import { EXECUTE_CREATE_MISSION_TOOL } from "@/lib/control-plane/assistant";

/**
 * What a turn's `execute_create_mission` calls returned, to check the answer
 * against: Veqi must never tell the owner a mission was created when no call
 * of this turn created it (Mission #430 was announced, number and title, while
 * nothing was stored).
 */
export interface CreationLedger {
  /** Mission numbers a call returned as `done` or `already_handled`. */
  numbers: Set<number>;
  /** The messages of the calls that failed, in order. */
  failures: string[];
}

export function emptyCreationLedger(): CreationLedger {
  return { numbers: new Set(), failures: [] };
}

/** Records one tool call's outcome; only `execute_create_mission` counts. */
export function recordCreation(ledger: CreationLedger, name: string, outcome: { kind: "result"; content: unknown } | { kind: "error"; message: string } | { kind: "card" }): void {
  if (name !== EXECUTE_CREATE_MISSION_TOOL) return;
  if (outcome.kind === "error") {
    ledger.failures.push(outcome.message);
    return;
  }
  if (outcome.kind !== "result") return;
  const result = (outcome.content ?? {}) as { status?: unknown; message?: unknown; number?: unknown };
  if ((result.status === "done" || result.status === "already_handled") && typeof result.number === "number") ledger.numbers.add(result.number);
  else if (result.status === "error") ledger.failures.push(typeof result.message === "string" ? result.message : "unknown error");
}

const MISSION_NUMBER = /\bmission\s*(?:n°|no\.?|num[ée]ro|number)?\s*#?\s*(\d{1,6})\b/gi;
const CREATED = /(?<!\p{L})(cr[ée]{2}e?s?|created|creating|cr[ée]ation|lanc[ée]e?s?|launched|ajout[ée]e?s?|added|enregistr[ée]e?s?|opened|ouverte?s?)(?!\p{L})/iu;

/** The mission numbers the answer says were created: a "mission #N" in a sentence that also says created, launched, added or opened. */
export function claimedCreations(answer: string): number[] {
  const claimed = new Set<number>();
  for (const sentence of answer.split(/(?<=[.!?\n])\s+/)) {
    if (!CREATED.test(sentence)) continue;
    for (const match of sentence.matchAll(MISSION_NUMBER)) claimed.add(Number(match[1]));
  }
  return [...claimed];
}

/**
 * The warning to append to an answer that says more than the turn did, or
 * undefined when it holds: a mission announced as created that no call of
 * this turn returned, and that `exists` does not find, or a failed creation
 * the answer does not mention. `exists` answers undefined when it cannot tell;
 * such a number is then only flagged if a creation failed this turn.
 */
export async function creationWarning(answer: string, ledger: CreationLedger, exists: (number: number) => Promise<boolean | undefined>): Promise<string | undefined> {
  const unverified: number[] = [];
  for (const number of claimedCreations(answer)) {
    if (ledger.numbers.has(number)) continue;
    const found = await exists(number).catch(() => undefined);
    if (found === false || (found === undefined && ledger.failures.length > 0)) unverified.push(number);
  }
  const failure = ledger.failures.at(-1);
  if (unverified.length > 0) {
    const list = unverified.map((number) => `#${number}`).join(", ");
    const missing = unverified.length > 1 ? `missions ${list} do not exist` : `mission ${list} does not exist`;
    return `⚠️ Check: ${missing}, nothing was created${failure ? ` (the creation failed: ${failure})` : ""}. Try again, or create it from "+ New mission".`;
  }
  if (failure && ledger.numbers.size === 0 && !/(échou|erreur|error|failed|impossible|pas pu|n'a pas)/i.test(answer)) {
    return `⚠️ Check: creating the mission failed (${failure}), nothing was created. Try again, or create it from "+ New mission".`;
  }
  return undefined;
}
