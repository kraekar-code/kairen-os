import { randomBytes } from "node:crypto";
import { parseQaOutput, parseReviewOutput, validationPrompt, verdictInstructions } from "./agents/language-model";
import type { QaOutput, ReviewOutput, ValidationInput } from "./agents/contracts";
import { ANALYSIS_REPORT_FILE } from "./analyses";
import { withSeatInstructions } from "./agents/seat-instructions";
import type { PendingVerdict, TeamAssignment } from "./domain/types";

/**
 * QA and Code Review on Claude Code, on Kairen's runner. The seat is the
 * same as on the API (same instructions, same verdict, applied the same
 * way), but the call is not: Kairen dispatches a read-only run of
 * kairen-analysis.yml on the pull request's head, Claude Code reads the
 * change with the whole repository around it, and writes its verdict as one
 * JSON object, which the runner posts to `/api/runner/verdict`. The mission
 * waits meanwhile (`waiting.reason: "verdict"`), and its next pass applies
 * the verdict. The run is billed as the project's Claude Code billing says:
 * on the Claude plan when it is `plan`, never on the API key.
 */

export type VerdictRole = PendingVerdict["role"];

/** A verdict reads one pull request: a few dozen turns and a few dollars are plenty. */
export const VERDICT_MAX_TURNS = 40;
export const VERDICT_MAX_BUDGET_USD = 5;
/** QA that also starts the application and uses it: each click and each page is a turn. */
export const LIVE_QA_MAX_TURNS = 100;
export const LIVE_QA_MAX_BUDGET_USD = 12;
/** A verdict that has not come back in this time never will: the mission stops waiting for it. */
export const VERDICT_WINDOW_MS = 2 * 60 * 60_000;

/** Unique per verdict, and what its run's title carries: `q<mission>-<8 hex>` for QA, `r…` for review. */
export function verdictDispatchId(role: VerdictRole, missionNumber: number): string {
  return `${role === "qa" ? "q" : "r"}${missionNumber}-${randomBytes(4).toString("hex")}`;
}

/** Where the runner fetches the task and posts the verdict: beside the analyses' endpoint. */
export function verdictUrl(analysisUrl: string): string {
  return analysisUrl.replace(/\/api\/runner\/analysis\/?$/, "/api/runner/verdict");
}

/** How QA uses the application, when the project's setting asks for it. */
const LIVE_QA = `- You also use the application. Read the change first, then start the project, open it in the browser and go through each acceptance criterion a person could see on screen: do what the criterion describes, look at the result, and try the obvious wrong inputs around it.
- Take a screenshot of what each criterion comes to, the ones that fail first, and name its file after what it shows: the owner reads the file's name as its caption.
- A finding from the application says what you did, what you expected and what happened, then the file and line where the code causes it when you found it.
- Begin your summary with what you did in the application, in one sentence, or with why it could not be opened here. An application that cannot start on this machine for want of a secret, a database or a service is not a finding: put it in the notes, and judge that part by reading the code.
- CI's status is given below: do not run the project's tests again.`;

/** The task Claude Code gets: the seat's instructions, how to read the change here, the mission, and the one JSON object to write. */
export function verdictBrief(role: VerdictRole, input: ValidationInput, baseBranch: string, seat?: TeamAssignment, live = false): string {
  const { system, schema } = verdictInstructions(role);
  const label = role === "qa" ? "QA" : "Code Review";
  return [
    withSeatInstructions(system, seat),
    `## How you work here
- You are Kairen's ${label} agent, running as Claude Code on ${live ? "a" : "a read-only"} checkout of pull request #${input.pullRequest.number}'s head. Its base is \`origin/${baseBranch}\`: \`git diff origin/${baseBranch}...HEAD\` shows what the pull request changes, and \`git log origin/${baseBranch}..HEAD\` its commits.
- Unlike a reviewer who only sees the diff, you can read the code around it: check what the change calls and what calls it before you conclude. Ground each finding in the file and line it is about.
${live ? LIVE_QA : "- Nothing of the project is installed and nothing runs here: CI's status is given below, and you judge the code."}
- Your answer is your verdict and nothing else: one JSON object matching this schema, every key present (an empty string or list when there is nothing to say):
\`\`\`json
${JSON.stringify(schema)}
\`\`\`
- Write that JSON object, alone, to the file ${ANALYSIS_REPORT_FILE} with the Write tool before you finish. Kairen reads the file as your verdict; your last message may be short.`,
    validationPrompt({ ...input, diff: `Read it in the checkout: \`git diff origin/${baseBranch}...HEAD\`.` }),
  ].join("\n\n");
}

/** The JSON object in a report: the last fenced block that parses, else the report from its first `{` to its last `}`. */
function reportJson(report: string): unknown {
  const fenced = [...report.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)].map((match) => match[1]).reverse();
  for (const candidate of [...fenced, report.slice(report.indexOf("{"), report.lastIndexOf("}") + 1)]) {
    if (!candidate.trim()) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // The next candidate.
    }
  }
  throw new Error("The report holds no JSON verdict");
}

/** Claude Code's report as the seat's verdict, checked as the API seat's is; throws when it holds none. */
export function parseVerdictReport(role: "qa", report: string): QaOutput;
export function parseVerdictReport(role: "code_review", report: string): ReviewOutput;
export function parseVerdictReport(role: VerdictRole, report: string): QaOutput | ReviewOutput;
export function parseVerdictReport(role: VerdictRole, report: string): QaOutput | ReviewOutput {
  const value = reportJson(report);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The verdict is not a JSON object");
  const verdict = (value as Record<string, unknown>).verdict;
  const allowed = role === "qa" ? ["pass", "fail"] : ["approve", "changes_requested"];
  if (typeof verdict !== "string" || !allowed.includes(verdict)) throw new Error(`The verdict is not one of ${allowed.join(" or ")}`);
  return role === "qa" ? parseQaOutput(value) : parseReviewOutput(value);
}

/** Whether the verdict can still come back: dispatched less than `VERDICT_WINDOW_MS` ago, with no report yet. */
export function verdictRunning(pending: Pick<PendingVerdict, "startedAt" | "output" | "failure">, now: string): boolean {
  return !pending.output && !pending.failure && Date.parse(now) - Date.parse(pending.startedAt) < VERDICT_WINDOW_MS;
}
