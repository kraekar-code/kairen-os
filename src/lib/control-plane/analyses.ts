import type { BlockerDossier } from "./blocker-dossier";
import type { AgentRun, AnalysisProposal, Exploration, ExplorationAnalysis, ExplorationMessage, Mission, Project } from "./domain/types";
import { UNBLOCK_ACTIONS, UNBLOCK_PLAN_FIELDS } from "./unblock-plan";
import { usageOfCall, type PriceTable, type RunUsage } from "./usage";

/**
 * Deep analyses: when a question deserves more than an answer, the Explorer
 * proposes one (`AnalysisProposal`), and the human launches it from the
 * exploration within ceilings they agree to. Claude Code then works on
 * Kairen's runner (.github/workflows/kairen-analysis.yml): it fetches the
 * task below from Kairen, reads the project's code with sub-agents, read-only,
 * and posts its report back, which lands in the conversation. The desk that
 * launches and records them is `ExplorationDesk`; these are its pure parts.
 */

/** Claude Code's turns for one analysis (its --max-turns); sub-agents' own turns do not count. */
export const ANALYSIS_MAX_TURNS = 120;
/** The ceiling in dollars the launch form starts from, and the most it accepts. */
export const ANALYSIS_DEFAULT_BUDGET_USD = 5;
export const ANALYSIS_MAX_BUDGET_USD = 200;
/** The ceiling and the turns a question's analysis starts from; an extension's kind brings its own. */
export const ANALYSIS_LIMITS = { defaultBudgetUsd: ANALYSIS_DEFAULT_BUDGET_USD, maxTurns: ANALYSIS_MAX_TURNS } as const;
/** Longer than any run lasts (the claude job's 170 minutes, the other jobs and a queue): past it, an analysis that never reported has failed. */
export const ANALYSIS_WINDOW_MS = 4 * 60 * 60_000;
/** Kairen finds an analysis's run among the runner's by its title, created from a little before the launch (clock skew) to this long after it. */
export const ANALYSIS_RUN_TOLERANCE_MS = 2 * 60_000;
export const ANALYSIS_RUN_WINDOW_MS = 10 * 60_000;
/** How long after its run completed a report still in flight may land before the analysis is failed. */
export const ANALYSIS_REPORT_GRACE_MS = 2 * 60_000;
/** Kairen asks GitHub about a running analysis's run at most this often. */
export const ANALYSIS_RUN_CHECK_MS = 60_000;
export const ANALYSIS_QUESTION_CHARS = 4000;
export const ANALYSIS_ANGLES = 8;
export const ANALYSIS_ANGLE_CHARS = 300;
/** What a report may hold, and a failure's reason: as the runner clips them (scripts/runner/report.sh). */
export const ANALYSIS_REPORT_CHARS = 60_000;
/**
 * What the report of an analysis that carries a payload (`AnalysisExtension`) may hold: its JSON takes far more than prose. The runner clips every report at this
 * (scripts/runner/report.sh) and Kairen clips the others to `ANALYSIS_REPORT_CHARS`.
 */
export const ANALYSIS_PAYLOAD_REPORT_CHARS = 400_000;
export const ANALYSIS_REASON_CHARS = 3000;
/**
 * Where Claude Code writes its complete final report on the runner (analysisBrief asks for it,
 * scripts/runner/run-claude.sh reads it first and falls back to the session's last message, and
 * the workflow's KAIREN_REPORT_FILE says the same). A late notification can make the last message
 * a one-liner; the file cannot be overwritten that way.
 */
export const ANALYSIS_REPORT_FILE = "/tmp/kairen-analysis-report.md";
/** The sections analysisBrief asks the report for, in order: the same list validates what comes back. */
export const ANALYSIS_REPORT_SECTIONS: ReadonlyArray<{ name: string; about: string }> = [
  { name: "Recommendation", about: "what to do, in a few sentences." },
  { name: "Why", about: "the reasons, each tied to what the code shows." },
  { name: "Alternatives set aside", about: "the other options you worked out, and why not them." },
  { name: "Where it is contested", about: "where the evidence or the options pull in different directions, and what would settle it." },
  { name: "Risks", about: "what could go wrong, and where." },
  { name: "Confidence", about: "high, medium or low, and what it rests on." },
  { name: "Next check", about: "the one thing to verify before deciding." },
];
/**
 * The eighth section a diagnosis's analysis adds (flag unblock-plan): the unblock plan as JSON,
 * which Kairen parses like the Explorer's (`parseUnblockPlan`). Other analyses never ask for it.
 */
export const ANALYSIS_UNBLOCK_SECTION: { name: string; about: string } = {
  name: "Unblock action",
  about: `the unblock plan, as one fenced \`\`\`json block holding an object with exactly the fields ${UNBLOCK_PLAN_FIELDS.join(", ")}: rootCause (the most likely root cause, 2-3 sentences), evidence (1 to 10 facts from the dossier and the code), confidence (high, medium or low), action (one of ${UNBLOCK_ACTIONS.join(", ")}), rationale (why this action rather than another), instructions (what the developer or the follow-up mission must do for another_round and follow_up_mission, "" otherwise), questions (what the owner has to settle for needs_human, [] otherwise).`,
};

/** What a report is checked against: `sections` is an extension's analysis's own list, whose last one holds its payload. */
export interface ReportShape {
  diagnosis?: boolean;
  sections?: ReadonlyArray<{ name: string; about: string }>;
}

/** The sections a report needs: the seven, and the unblock action for a diagnosis's analysis; an extension's analysis has its own. */
export function analysisReportSections(options: ReportShape = {}): ReadonlyArray<{ name: string; about: string }> {
  if (options.sections) return options.sections;
  return options.diagnosis ? [...ANALYSIS_REPORT_SECTIONS, ANALYSIS_UNBLOCK_SECTION] : ANALYSIS_REPORT_SECTIONS;
}
/** A report shorter than this (characters, once trimmed) is not one: seven sections take more. */
export const ANALYSIS_REPORT_MIN_CHARS = 600;
/** The conversation the task carries, most recent first until this many characters. */
const ANALYSIS_CONVERSATION_CHARS = 30_000;

export class AnalysisError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnalysisError";
  }
}

function clean(text: string, max: number): string {
  const trimmed = text.replace(/\r\n?/g, "\n").trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1).trimEnd()}…` : trimmed;
}

/** A proposal the Explorer wrote, trimmed to what a launch accepts; undefined when it asks nothing. */
export function normalizeProposal(proposal: { question?: string; angles?: readonly string[] } | undefined): AnalysisProposal | undefined {
  const question = clean(proposal?.question ?? "", ANALYSIS_QUESTION_CHARS);
  if (!question) return undefined;
  return { question, angles: cleanAngles(proposal?.angles ?? []) };
}

export function cleanAngles(angles: readonly string[]): string[] {
  return angles
    .map((angle) => clean(angle.replace(/^\s*[-*•]\s*/, ""), ANALYSIS_ANGLE_CHARS))
    .filter(Boolean)
    .slice(0, ANALYSIS_ANGLES);
}

/** A quoted excerpt of untrusted text, on one line, within `max` characters. */
function quote(text: string, max = 160): string {
  const line = text.replace(/\s+/g, " ").trim();
  return `« ${line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line} »`;
}

/** Whether a pull request's file sits under one of the spec's impacted areas (a path or a path prefix). */
function inArea(file: string, area: string): boolean {
  const prefix = area.trim().replace(/^\.?\//, "");
  if (!prefix) return false;
  return file === prefix || file.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}

/**
 * The deep analysis a diagnosis proposes (flag unblock-plan): why the
 * mission is blocked at its pull request's head, its root cause and the
 * smallest step that unblocks it, from the angles the dossier holds. Pure:
 * no I/O; undefined when the mission has no pull request to analyse.
 */
export function diagnosisProposal(mission: Pick<Mission, "number" | "pullRequest" | "spec">, dossier: BlockerDossier): AnalysisProposal | undefined {
  const pr = mission.pullRequest;
  if (!pr?.headSha) return undefined;
  const kind = !("missing" in dossier.decision) ? dossier.decision.kind : !("missing" in dossier.blocker) ? dossier.blocker.kind : "inconnu";
  const angles: string[] = [];

  const rounds = dossier.corrections.rounds;
  const reviewFindings = dossier.verdicts.review?.verdict === "changes_requested" ? dossier.verdicts.review.findings : [];
  const finding = rounds.at(-1)?.findings.at(-1) ?? reviewFindings.at(-1);
  if (finding) angles.push(`Dernier constat de revue non résolu : ${quote(finding)}. Est-il réellement corrigé à la tête de la PR ?`);

  const reply = dossier.pullRequest.available ? dossier.pullRequest.correctionRound : undefined;
  if (reply) angles.push(`Réponse contestée du développeur (round ${reply.round}) : ${quote(reply.text)}. Le code lui donne-t-il raison ?`);

  const check = dossier.checks.failed[0];
  if (check) angles.push(`Check CI en échec : ${check.name}${check.conclusion ? ` (${check.conclusion})` : ""}${check.summary ? `, ${quote(check.summary, 120)}` : ""}. Quelle ligne du diff le casse ?`);

  const files = dossier.pullRequest.available ? dossier.pullRequest.files?.map((file) => file.filename) : undefined;
  const areas = (mission.spec?.impactedAreas ?? []).filter((area) => area.trim());
  if (files && areas.length) {
    const outside = files.filter((file) => !areas.some((area) => inArea(file, area)));
    const untouched = areas.filter((area) => !files.some((file) => inArea(file, area)));
    angles.push(
      `impactedAreas face aux fichiers du diff : ${files.length} fichier(s), ${outside.length} hors des zones prévues${outside.length ? ` (${outside.slice(0, 3).join(", ")})` : ""}, ${untouched.length} zone(s) non touchée(s)${untouched.length ? ` (${untouched.slice(0, 3).join(", ")})` : ""}.`,
    );
  }

  if (rounds.length) {
    const [previous, last] = [rounds.at(-2), rounds.at(-1)!];
    const repeated = previous ? last.findings.filter((item) => previous.findings.includes(item)).length : 0;
    angles.push(
      `Convergence des rounds : ${rounds.length} round(s) de correction, ${last.findings.length} constat(s) au dernier${previous ? `, dont ${repeated} déjà au round précédent` : ""}. La boucle converge-t-elle, ou tourne-t-elle sur le même point ?`,
    );
  }

  return normalizeProposal({
    question: `Mission #${mission.number} est bloquée (${kind}) sur PR #${pr.number} à ${pr.headSha}. Pourquoi, quelle cause racine, quel plus petit pas débloque ?`,
    angles,
  });
}

/** The analysis is still waiting for its report, within the time any run could take. */
export function analysisRunning(analysis: Pick<ExplorationAnalysis, "status" | "startedAt"> | undefined, now: string): boolean {
  return Boolean(analysis && analysis.status === "running" && Date.parse(now) - Date.parse(analysis.startedAt) < ANALYSIS_WINDOW_MS);
}

/** An analysis's own run among the project's: the Explorer's, run by Claude Code on the runner. */
export function isAnalysisRun(run: Pick<AgentRun, "role" | "agentId">): boolean {
  return (run.role === "explorer" || run.role === "architect") && run.agentId === "claude-code";
}

/**
 * Where the analysed commit goes in the task: the runner's prepare job replaces it with the
 * commit it packed (scripts/runner/prepare-analysis.sh) before Claude Code reads the task.
 */
export const ANALYSIS_COMMIT_PLACEHOLDER = "@@KAIREN_COMMIT@@";
// ----- the estimate -----------------------------------------------------------------

/**
 * What an analysis may cost, shown before the human launches it: what the
 * project's earlier analyses cost (their median), else a rough range from
 * the model's list price for a typical analysis. Always beside the ceiling,
 * which is the only promise.
 */
export interface AnalysisEstimate {
  past?: { medianUsd: number; count: number };
  range?: { lowUsd: number; highUsd: number };
}

/**
 * A typical analysis's tokens, from the runs this was written against: a
 * few million, most of them read back from the prompt cache as Claude Code
 * and its sub-agents re-read their growing context every turn.
 */
const TYPICAL_TOKENS = { low: 1_500_000, high: 6_000_000 };
const TYPICAL_BLEND = { cacheRead: 0.85, cacheWrite: 0.08, input: 0.04, output: 0.03 };

function typicalCost(model: string, tokens: number, prices: PriceTable): number | undefined {
  const part = (share: number) => Math.round(tokens * share);
  return usageOfCall(
    { provider: "anthropic", model, inputTokens: part(TYPICAL_BLEND.input), outputTokens: part(TYPICAL_BLEND.output), cachedInputTokens: part(TYPICAL_BLEND.cacheRead), cacheWriteInputTokens: part(TYPICAL_BLEND.cacheWrite) },
    prices,
  ).costUsd;
}

export function analysisEstimate(runs: readonly Pick<RunUsage, "role" | "agentId" | "usage">[], model: string, prices: PriceTable): AnalysisEstimate {
  const costs = runs
    .filter(isAnalysisRun)
    .map((run) => run.usage?.costUsd)
    .filter((cost): cost is number => typeof cost === "number")
    .sort((a, b) => a - b);
  if (costs.length > 0) {
    const middle = Math.floor(costs.length / 2);
    const median = costs.length % 2 ? costs[middle] : (costs[middle - 1] + costs[middle]) / 2;
    return { past: { medianUsd: Math.round(median * 100) / 100, count: costs.length } };
  }
  const low = typicalCost(model, TYPICAL_TOKENS.low, prices);
  const high = typicalCost(model, TYPICAL_TOKENS.high, prices);
  return low !== undefined && high !== undefined ? { range: { lowUsd: low, highUsd: high } } : {};
}

// ----- the task ---------------------------------------------------------------------

/**
 * What Claude Code receives: the question and what to cover, the project,
 * the conversation it comes from (most recent first until the limit, in
 * order), and the report Kairen expects. The analysis's own rules (read-only,
 * sub-agents, the ceilings) are the runner's (scripts/runner/run-claude.sh).
 */
export function analysisBrief(
  project: Pick<Project, "name" | "brief" | "repository">,
  exploration: Pick<Exploration, "number" | "title">,
  analysis: Pick<ExplorationAnalysis, "question" | "angles" | "diagnosis">,
  conversation: ReadonlyArray<Pick<ExplorationMessage, "author" | "content"> & { analysis?: unknown }>,
): string {
  const kept: string[] = [];
  let size = 0;
  for (const message of [...conversation].reverse()) {
    const who = message.author === "human" ? "The human" : message.analysis ? "An earlier deep analysis" : "The Explorer";
    const entry = `### ${who}\n${message.content.trim()}`;
    if (size + entry.length > ANALYSIS_CONVERSATION_CHARS && kept.length > 0) break;
    kept.unshift(entry.slice(0, ANALYSIS_CONVERSATION_CHARS));
    size += entry.length;
  }
  const repository = project.repository ? ` (${project.repository.owner}/${project.repository.name})` : "";
  return [
    `# Deep analysis for Exploration #${exploration.number}${exploration.title ? `: ${exploration.title}` : ""}`,
    `Project: ${project.name}${repository}.${project.brief?.trim() ? `\n\n${project.brief.trim()}` : ""}`,
    `## The question\n${analysis.question}`,
    analysis.angles.length ? `## What to cover\n${analysis.angles.map((angle) => `- ${angle}`).join("\n")}` : "",
    kept.length ? `## The conversation it comes from\n${kept.length < conversation.length ? "(its earlier part is left out)\n\n" : ""}${kept.join("\n\n")}` : "",
    `## The report
Write it in the language the human writes in, in Markdown, under these headings (keep the headings themselves exactly as written, in English):
${analysisReportSections({ diagnosis: Boolean(analysis.diagnosis) }).map((section, index) => `${index + 1}. **${section.name}**: ${section.about}`).join("\n")}
Name the files (with lines where it helps) every claim about the code rests on. Keep it under 4,000 words: the human reads it in the conversation.
Write the complete final report to the file ${ANALYSIS_REPORT_FILE} (with the Write tool) before you finish: Kairen posts that file. Your last message may then be a short note; the file is the report, whole.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}


// ----- the report -------------------------------------------------------------------

/** What the runner posts when an analysis ends (scripts/runner/report.sh). */
export interface AnalysisReport {
  explorationId: string;
  dispatchId: string;
  outcome: "succeeded" | "failed";
  /** Markdown, when it succeeded. */
  report?: string;
  /** Why there is no report, when it failed. */
  reason?: string;
  /** The runner's usage line, unchecked (usage.ts checks it). */
  usage?: unknown;
  runUrl?: string;
  /** The commit the analysis read, as the runner's prepare job resolved it; absent from runners that predate it. */
  commitSha?: string;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DISPATCH_ID = /^[A-Za-z0-9-]{8,64}$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const RUN_URL = /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}\/actions\/runs\/[0-9]{1,20}$/;

/** The requested sections a report lacks: a heading line (any Markdown marks and numbering before it) starting with the name. */
function sectionHeading(name: string, flags: string): RegExp {
  return new RegExp(`^[^\\p{L}\\p{N}\\n]*(?:\\d+[.)]\\s*)?[^\\p{L}\\p{N}\\n]*${name}(?![\\p{L}\\p{N}])`, flags);
}

/** The requested sections a report lacks: a heading line (any Markdown marks and numbering before it) starting with the name. */
export function missingReportSections(report: string, options: ReportShape = {}): string[] {
  return analysisReportSections(options)
    .map((section) => section.name)
    .filter((name) => !sectionHeading(name, "imu").test(report));
}

/** Why a report is not one (too short, or lacking sections), or undefined when it is valid. A diagnosis's also needs its unblock action. */
export function invalidReportReason(report: string, options: ReportShape = {}): string | undefined {
  if (report.length < ANALYSIS_REPORT_MIN_CHARS) {
    return `The report is too short (${report.length} characters, at least ${ANALYSIS_REPORT_MIN_CHARS} expected): Claude Code's last message was posted instead of its full report.`;
  }
  const missing = missingReportSections(report, options);
  return missing.length ? `The report lacks the requested sections: ${missing.join(", ")}.` : undefined;
}

/**
 * The JSON a diagnosis's report holds under 'Unblock action': its first
 * fenced block, else the text from its first `{` to its last `}`, up to the
 * next Markdown heading. Undefined when there is no such section or its JSON
 * does not parse; `parseUnblockPlan` checks what it holds.
 */
export function reportUnblockPlanJson(report: string): unknown {
  return reportSectionJson(report, ANALYSIS_UNBLOCK_SECTION.name);
}

/**
 * The line where the payload section `name` starts in a report's lines, or -1: the last line
 * outside a fenced block that holds the heading alone (Markdown marks, numbering and a colon
 * around it), so that neither a component named like the section in the prose before it nor a
 * string in the JSON counts.
 */
function sectionStart(lines: readonly string[], name: string): number {
  const heading = new RegExp(`^\\s{0,3}(?:#{1,6}\\s*)?(?:\\*\\*|__)?\\s*(?:\\d+[.)]\\s*)?(?:\\*\\*|__)?\\s*${name}\\s*(?:\\*\\*|__)?\\s*:?\\s*(?:\\*\\*|__)?\\s*$`, "iu");
  let fenced = false;
  let found = -1;
  lines.forEach((line, index) => {
    if (/^\s{0,3}```/.test(line)) fenced = !fenced;
    else if (!fenced && heading.test(line)) found = index;
  });
  return found;
}

/**
 * The JSON a report holds under the section `name`, read as `reportUnblockPlanJson` reads the
 * unblock plan: the section's first fenced block, else its text from the first `{` to the last
 * `}`. Undefined when there is no such section or its JSON does not parse.
 */
export function reportSectionJson(report: string, name: string): unknown {
  const lines = report.replace(/\r\n?/g, "\n").split("\n");
  const start = name === ANALYSIS_UNBLOCK_SECTION.name ? lines.findIndex((line) => sectionHeading(name, "iu").test(line)) : sectionStart(lines, name);
  if (start < 0) return undefined;
  const rest = lines.slice(start + 1).join("\n");
  const fenced = /```[A-Za-z]*[ \t]*\n([\s\S]*?)\n[ \t]*```/.exec(rest);
  let text = fenced?.[1];
  if (text === undefined) {
    const end = rest.search(/^#{1,6}\s/m);
    const body = end < 0 ? rest : rest.slice(0, end);
    const open = body.indexOf("{");
    const close = body.lastIndexOf("}");
    if (open < 0 || close < open) return undefined;
    text = body.slice(open, close + 1);
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The report with the payload section's JSON replaced by `summary`: what the conversation shows,
 * the payload itself being kept on the analysis. The report as it is when the section has none.
 */
export function reportWithoutPayload(report: string, name: string, summary: string): string {
  const lines = report.replace(/\r\n?/g, "\n").split("\n");
  const start = sectionStart(lines, name);
  if (start < 0) return report;
  const head = lines.slice(0, start + 1).join("\n");
  const rest = lines.slice(start + 1).join("\n");
  const fenced = /```[A-Za-z]*[ \t]*\n[\s\S]*?\n[ \t]*```/.exec(rest);
  if (fenced) return `${head}\n${rest.slice(0, fenced.index)}${summary}${rest.slice(fenced.index + fenced[0].length)}`;
  const open = rest.indexOf("{");
  const close = rest.lastIndexOf("}");
  return open < 0 || close < open ? report : `${head}\n${rest.slice(0, open)}${summary}${rest.slice(close + 1)}`;
}

/**
 * The runner's POST body, checked; throws `AnalysisError` for a body that is
 * not one. The report is clipped at the most any analysis may write
 * (`ANALYSIS_PAYLOAD_REPORT_CHARS`) and not yet validated: what it must hold
 * depends on the analysis (`checkedAnalysisReport`). The text is what Claude
 * read the repository to write: Kairen shows it, and nothing else.
 */
export function parseAnalysisReportBody(body: unknown): AnalysisReport {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new AnalysisError("Expected a JSON object");
  const raw = body as Record<string, unknown>;
  const explorationId = typeof raw.exploration_id === "string" && ID.test(raw.exploration_id) ? raw.exploration_id : undefined;
  const dispatchId = typeof raw.dispatch_id === "string" && DISPATCH_ID.test(raw.dispatch_id) ? raw.dispatch_id : undefined;
  if (!explorationId || !dispatchId) throw new AnalysisError("exploration_id and dispatch_id are required");
  const runUrl = typeof raw.run_url === "string" && RUN_URL.test(raw.run_url) ? raw.run_url : undefined;
  const commitSha = typeof raw.commit_sha === "string" && COMMIT_SHA.test(raw.commit_sha) ? raw.commit_sha : undefined;
  const base = { explorationId, dispatchId, ...(raw.usage !== undefined ? { usage: raw.usage } : {}), ...(runUrl ? { runUrl } : {}), ...(commitSha ? { commitSha } : {}) };
  if (raw.outcome === "succeeded") {
    const report = typeof raw.report === "string" ? clean(raw.report, ANALYSIS_PAYLOAD_REPORT_CHARS) : "";
    if (!report) throw new AnalysisError("A report that succeeded carries its report");
    return { ...base, outcome: "succeeded", report };
  }
  if (raw.outcome === "failed") {
    const reason = typeof raw.reason === "string" ? clean(raw.reason.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " "), ANALYSIS_REASON_CHARS) : "";
    return { ...base, outcome: "failed", reason: reason || "The runner gave no reason." };
  }
  throw new AnalysisError("outcome is succeeded or failed");
}

/**
 * A report as the analysis it answers takes it: clipped to `ANALYSIS_REPORT_CHARS` unless it
 * carries a payload, and failed, with the reason, when it lacks what that analysis
 * asks for (`invalidReportReason`). A report that failed is returned as it is.
 */
export function checkedAnalysisReport(report: AnalysisReport, options: ReportShape = {}): AnalysisReport {
  if (report.outcome !== "succeeded" || report.report === undefined) return report;
  const text = options.sections ? report.report : clean(report.report, ANALYSIS_REPORT_CHARS);
  const invalid = invalidReportReason(text, options);
  if (invalid) {
    const { report: _dropped, ...rest } = report;
    return { ...rest, outcome: "failed", reason: invalid };
  }
  return { ...report, report: text };
}

/** The runner's POST body for an analysis that asks the seven sections: `parseAnalysisReportBody`, then `checkedAnalysisReport`. */
export function parseAnalysisReport(body: unknown): AnalysisReport {
  return checkedAnalysisReport(parseAnalysisReportBody(body));
}
