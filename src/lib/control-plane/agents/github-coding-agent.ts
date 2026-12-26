import { attachmentsMarkdown, isHtmlAttachment } from "../domain/attachments";
import { flagOverrideVariable } from "../domain/release";
import type { DeveloperSetup } from "../github/developer-setup";
import { handOverComment } from "../github/observe";
import { GitHubError, missionMarker, withoutAgentMentions, type GitHubPort } from "../github/port";
import { runnerBilling, runnerChoice, runnerDispatchId, runnerDispatchRefusal, runnerFull, runnerLoad, runnerMaxBudget, runnerMaxTurns, runnerModel, runnerReadiness, type Runner, type RunnerInputs } from "../github/runner";
import { FEATURE_FLAGS_DIR, FEATURE_FLAGS_FILE, featureFlagPath } from "../feature-flag-check";
import { progressToken } from "../runner-progress";
import { MODEL_ID_PATTERN } from "./catalog";
import { marathonRules, reconciliationRules } from "../domain/marathon";
import type { TeamAssignment } from "../domain/types";
import type { AgentCallContext, AgentProvider, DevelopmentDispatch, DevelopmentInput } from "./contracts";
import { withSeatInstructions } from "./seat-instructions";

/**
 * Developer agents that already live on GitHub — Claude Code and Codex.
 * Kairen does not code; it writes the mission on its issue and observes the
 * pull request that comes back (architecture §D, "Why the Developer
 * dispatches instead of coding"). Either the project's repository answers a
 * mention (the Claude Code GitHub Action, Codex), or — Claude Code, when
 * Kairen has a runner (`github/runner.ts`) — Kairen starts its own runner on
 * the task, and the project's repository needs nothing.
 */

export class AgentUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentUnavailableError";
  }
}

function bullets(values: readonly string[]): string {
  // A finding's later lines (a CI log in a code block) stay inside its item.
  return values.map((value) => `- ${value.replace(/\n/g, "\n  ")}`).join("\n");
}

/**
 * How a project's flag helper reads a per-environment value: the rule of
 * `domain/flag-value.ts`, which the Flags page writes for projects with a
 * production branch.
 */
export const FLAG_HELPER_ENVIRONMENTS =
  'The helper also reads a value per environment: `"enabled": true` or `false` holds in every environment, `"enabled": { "qa": true, "production": false }` gives each its own, anything else is off. The environment is `KAIREN_ENVIRONMENT` (`qa` or `production`) when set, else `production` when `VERCEL_ENV` is `production`, else `qa`. If the project already has a flag helper that does not read per-environment values, extend it in this pull request.';

/** What the Developer must do for a breaking mission: gate the new behaviour behind its flag. */
function breakingSection(flagName: string): string {
  const variable = flagOverrideVariable(flagName);
  return `**Breaking change — feature flag \`${flagName}\`**
This mission changes behaviour existing customers rely on: gate the new behaviour behind the flag \`${flagName}\`.
- Register the flag in its own file \`${featureFlagPath(flagName)}\` at the repository root, holding \`{ "enabled": false }\`. Do not add it to \`${FEATURE_FLAGS_FILE}\`: one file per flag keeps pull requests from conflicting over it.
- Register it with \`"enabled": false\`: the flag is activated at release, not in this pull request.
- Read the flag through one helper that honours the environment override \`${variable}\` (\`true\` or \`false\`), which wins over the file; the helper reads \`${FEATURE_FLAGS_DIR}/<name>.json\`, then falls back to the entry of the legacy \`${FEATURE_FLAGS_FILE}\` for flags registered there.
- ${FLAG_HELPER_ENVIRONMENTS}
- Keep the old behaviour as the default: it runs whenever the flag is off, and the new behaviour runs only when it is on.
Kairen checks the pull request for the flag file and sends it back if it is missing or enabled.`;
}

/**
 * The most of the original request the Developer's task quotes. A request
 * drafted from an exploration can carry the whole conversation; past this,
 * the task points to the issue, which holds it whole, and stays well under
 * GitHub's 65 536-character comment limit with the specification.
 */
export const DEVELOPER_REQUEST_CHARS = 20_000;

/**
 * The request the mission came from, under the specification: the Product
 * Owner's spec condenses it, and what the spec leaves out (a screen's
 * states, behaviour to keep, an edge case agreed in the exploration) would
 * otherwise never reach the Developer. The spec still sets the scope.
 */
function originalRequestSection(request: string, specSummary: string, issueNumber: number | undefined): string {
  const text = request.replace(/\r\n?/g, "\n").trim();
  if (!text || text === specSummary.trim()) return "";
  const cut = text.length > DEVELOPER_REQUEST_CHARS;
  const shown = cut ? `${text.slice(0, DEVELOPER_REQUEST_CHARS).trimEnd()}…` : text;
  const rest = cut ? `\n\nThe request is cut here; ${issueNumber ? `issue #${issueNumber} holds it whole, under “Original request”` : "the rest is left out"}.` : "";
  return `**Original request** — what the specification above was written from. The specification sets the scope and wins where they differ; use the request for the details it does not restate (states, edge cases, behaviour to keep unchanged), and build nothing it asks for outside the specification.\n> ${shown.replace(/\n/g, "\n> ")}${rest}`;
}

/**
 * `mention` opens the text: `@claude` for an agent answering mentions, a plain
 * `Claude Code:` for Kairen's runner. `runnerBranch`: the branch the runner
 * checks out, pushes and opens the pull request from itself. `seat`: the
 * Developer's seat, whose instructions follow the task.
 */
export function developmentInstructions(mention: string, input: DevelopmentInput, baseBranch: string, runnerBranch?: string, seat?: Pick<TeamAssignment, "role" | "agentId" | "instructions">): string {
  const { mission, spec } = input;
  const sections = [
    `${mention} Please implement **Kairen Mission #${mission.number}: ${mission.title}**.`,
    spec.summary,
    `**Acceptance criteria**\n${spec.acceptanceCriteria.map((criterion) => `- [ ] ${criterion}`).join("\n")}`,
  ];
  // The spec's files are where the run starts: without them it reads the repository to find its way, and every turn re-reads all it read.
  if (spec.impactedAreas.length > 0) {
    sections.push(
      `**Files to start from**: the specification names these files (a path ending in \`/\` is a directory where a new file goes). Read them first, and read beyond them only when the change needs it (an import to follow, a test to update, a caller to adapt); do not explore the repository at large.\n${bullets(spec.impactedAreas.map((area) => `\`${area}\``))}`,
    );
  }
  if (spec.strategy) sections.push(`**Approach**: ${spec.strategy}`);
  if (spec.designNotes) sections.push(`**Design notes**\n${spec.designNotes}`);
  if (input.launchAnswer) {
    sections.push(`**The owner's answer before launch**: Kairen asked “${input.launchAnswer.question}”. The owner answered:\n${input.launchAnswer.answer.split("\n").map((line) => `> ${line}`).join("\n")}\nTake it into account; where it differs from the specification, the answer wins.`);
  }
  if (mission.attachments?.length) {
    const htmlFiles = mission.attachments.filter(isHtmlAttachment);
    const mockups = htmlFiles.length
      ? ` UI reference files — read ${htmlFiles.map((attachment) => `“${attachment.name}”`).join(", ")} before implementing the UI. An HTML mockup is the source of a screen drawn and agreed during the exploration (the first one is the most recent) or built by the owner as a UI reference: build that screen with the project's own components and styles, matching its layout and content.`
      : "";
    sections.push(`**Attached files** — open each one before you start: they are part of the requirements.${mockups}\n${attachmentsMarkdown(mission.attachments)}`);
  }
  if (spec.outOfScope.length > 0) sections.push(`**Out of scope**\n${bullets(spec.outOfScope)}`);
  const flagName = input.flagName ?? (spec.breaking ? spec.flagName : undefined);
  if (flagName) sections.push(breakingSection(flagName));
  const request = originalRequestSection(mission.request, spec.summary, input.issueNumber);
  if (request) sections.push(request);
  const rules = runnerBranch
    ? [
        // The runner adds `Closes #n` and the marker to the pull request it opens.
        `- Kairen's runner works on the branch \`${runnerBranch}\` and opens the pull request against \`${baseBranch}\` itself: commit your work on that branch; do not push or open a pull request.`,
        "- Keep the change limited to this mission; add or update tests and run the project's checks.",
        // A run can stop at its turn or budget limit mid-work: the runner then commits what is left as it is.
        "- Commit each step once its checks pass, formatted with the project's formatter, rather than everything at the end. Delete probe and scratch files before you commit: the run can stop at its turn limit, and what is left uncommitted is delivered as it stands.",
      ]
    : [
        // No branch name is imposed: the GitHub Actions pick their own (claude/issue-<n>-…) and cannot
        // create another. Kairen finds the pull request by the marker below, whatever its branch.
        `- Work on a new branch (the one your runner provides is fine) and open a pull request against \`${baseBranch}\`.`,
        "- Keep the change limited to this mission; add or update tests and run the project's checks.",
        // A run can stop at its spending limit: only what is pushed is kept.
        "- Commit and push each step once its checks pass, rather than everything at the end: the run can stop at its spending limit, and only what is pushed is kept.",
        `- In the pull request description, include ${input.issueNumber ? `\`Closes #${input.issueNumber}\` and ` : ""}the line \`${missionMarker(mission.id)}\`.`,
      ];
  if (input.designSystem) {
    const { path } = input.designSystem;
    rules.push(`- The project has a design system: read \`${path}README.md\` and \`${path}responsive.md\` before any UI change, and use its tokens and components. Do not hardcode colors (hex, rgb() or hsl() values) outside \`${path}\`.`);
  }
  sections.push(["**Rules**", ...rules].join("\n"));
  return withSeatInstructions(sections.join("\n\n"), seat);
}

/** A made-up mission the Developer's task template is shown with on its agent page. */
const SAMPLE_DEVELOPMENT: DevelopmentInput = {
  mission: { id: "sample", number: 42, title: "Add a password reset link to the sign-in page", request: "Users who forgot their password cannot get back in.", type: "feature", corrections: 0 },
  spec: {
    summary: "Add a “Forgot your password?” link under the sign-in form that sends a reset email and lets the user choose a new password.",
    acceptanceCriteria: ["The sign-in page shows a “Forgot your password?” link.", "Submitting a known email sends one reset email.", "A reset link older than one hour is refused."],
    impactedAreas: ["src/app/login/page.tsx", "src/lib/auth/"],
    designRequired: false,
    strategy: "Reuse the existing email sender and store a hashed, expiring token.",
    outOfScope: ["Changing the sign-in form's layout."],
  },
  branch: "kairen/mission-42-add-a-password-reset-link",
  feedback: [],
  issueNumber: 128,
};

/**
 * The task the Developer receives on a first round, written from a sample
 * mission by the same `developmentInstructions`, with Kairen's runner and
 * without seat instructions.
 */
export function developerTaskPreview(): string {
  return developmentInstructions("Claude Code:", SAMPLE_DEVELOPMENT, "main", SAMPLE_DEVELOPMENT.branch);
}

/** Files listed in a round's context; a longer list ends with how many more there are. */
const CONTEXT_FILES = 40;

/**
 * Where a correction or conflict round starts from: what the pull request
 * is for, the files it changes and what the last run reported. The agent
 * starts on a fresh checkout, with no memory of the last run and, in
 * Kairen's runner, no access to the issue: without this it spends its first
 * turns reading the repository to find out what the pull request was about.
 */
export function roundContext(input: DevelopmentInput, baseBranch: string): string {
  const { spec, pullRequest } = input;
  const lines = ["**Where this pull request stands**"];
  if (spec.summary) lines.push(`It implements: ${spec.summary}`);
  if (spec.acceptanceCriteria.length > 0) lines.push(`Acceptance criteria:\n${bullets(spec.acceptanceCriteria)}`);
  const files = pullRequest?.files ?? [];
  if (files.length > 0) {
    const more = files.length > CONTEXT_FILES ? ` and ${files.length - CONTEXT_FILES} more` : "";
    lines.push(`Files it changes: ${files.slice(0, CONTEXT_FILES).map((file) => `\`${file}\``).join(", ")}${more}.`);
  }
  if (input.previousRun) lines.push(`What the last run reported:\n${input.previousRun.split("\n").map((line) => `> ${line}`).join("\n")}`);
  lines.push(`Start from these files and \`git diff origin/${baseBranch}...HEAD\`, which show everything this pull request did, rather than exploring the repository again.`);
  return lines.join("\n\n");
}

export function correctionInstructions(mention: string, input: DevelopmentInput, runnerBranch?: string, baseBranch = "main"): string {
  return [
    `${mention} Kairen's validation requested corrections for **Mission #${input.mission.number}: ${input.mission.title}** (round ${input.mission.corrections}).`,
    `**Please fix**\n${bullets(input.feedback)}`,
    runnerBranch
      ? `Commit the fixes on this pull request's branch \`${runnerBranch}\`, which Kairen's runner has checked out and pushes itself, and keep the change within the mission's scope.`
      : "Push the fixes to this pull request's branch and keep the change within the mission's scope.",
    `Update the pull request description with a "## Correction round ${input.mission.corrections}" section: one line per item above, marked \`fixed\` (the file and the commit), \`already met\` (the existing file that meets it) or \`disputed\` (why). Delete any paragraph of the description that this round made false.`,
    roundContext(input, baseBranch),
  ].join("\n\n");
}

export function conflictInstructions(mention: string, input: DevelopmentInput, runnerBranch?: string): string {
  const conflict = input.conflict!;
  const cause = conflict.causedBy.length
    ? ` after ${conflict.causedBy.map((number) => `#${number}`).join(", ")} ${conflict.causedBy.length === 1 ? "was" : "were"} merged`
    : "";
  const sections = [
    `${mention} This pull request for **Mission #${input.mission.number}: ${input.mission.title}** no longer merges into \`${conflict.baseBranch}\`${cause}.`,
    [
      "**Please resolve the conflict**",
      `- Merge \`${conflict.baseBranch}\` into this branch and resolve every conflict.`,
      "- Keep both sides' intent: the behaviour this mission adds and the changes already merged. Do not revert merged work.",
      runnerBranch
        ? // A run can stop at its turn limit: a merge left unfinished cannot be delivered, a committed one can, and the next round continues it.
          `- Commit the merge as soon as every conflict is resolved, before anything else. Then run the project's checks and tests, and commit what they needed: Kairen's runner has checked out \`${runnerBranch}\` and pushes it itself.`
        : "- Run the project's checks and tests, then push to this pull request's branch.",
    ].join("\n"),
  ];
  if (conflict.files.length > 0) sections.push(`**Files changed on both sides**: ${conflict.files.map((file) => `\`${file}\``).join(", ")}`);
  const other = input.feedback.filter((item) => !item.startsWith("Merge conflict:"));
  if (other.length > 0) sections.push(`**Also address**\n${bullets(other)}`);
  sections.push(roundContext(input, conflict.baseBranch));
  sections.push("Kairen revalidates the pull request (QA and review) before it goes back into the merge queue.");
  return sections.join("\n\n");
}

/**
 * A marathon's instructions: the brief is the specification, committed on
 * the branch; the rules say how to work through it and how Kairen tells it
 * is finished. A continuation starts by merging the base branch in, so the
 * marathon absorbs what merged meanwhile, then picks up from PROGRESS.md.
 */
export function marathonInstructions(mention: string, input: DevelopmentInput, baseBranch: string, runnerBranch?: string): string {
  const marathon = input.marathon!;
  const { mission } = input;
  if (marathon.reconciliation) {
    const delivery = runnerBranch
      ? `Kairen's runner works on the branch \`${runnerBranch}\` and updates the pull request itself: commit your work on that branch; do not push.`
      : "Push to this pull request's branch.";
    return [
      `${mention} The marathon **Kairen Mission #${mission.number}: ${mission.title}** is done. Reconcile it with \`${baseBranch}\` before it merges: \`${baseBranch}\` moved while it ran.`,
      bullets([...reconciliationRules(marathon.paths, baseBranch), delivery]),
      marathon.reconciliation.context,
    ].join("\n\n");
  }
  const continuing = marathon.continuation;
  const opening = continuing
    ? `${mention} Continue the marathon **Kairen Mission #${mission.number}: ${mission.title}** (continuation ${continuing.number} of at most ${continuing.of}).`
    : `${mention} Build the marathon **Kairen Mission #${mission.number}: ${mission.title}**, from its brief.`;
  const start = continuing
    ? [
        `Merge \`${baseBranch}\` into this branch first and resolve any conflict, keeping both sides' intent; commit the merge before anything else.`,
        `Then read \`${marathon.paths.progress}\` and \`${marathon.paths.plan}\`, and continue from the first milestone that is not done.`,
      ]
    : [`The brief is committed on this branch at \`${marathon.paths.brief}\`: ${input.spec.summary}`];
  const delivery = runnerBranch
    ? `Kairen's runner works on the branch \`${runnerBranch}\` and opens or updates the pull request against \`${baseBranch}\` itself: commit your work on that branch; do not push or open a pull request.`
    : `Work on the branch \`${input.branch}\` and open a pull request against \`${baseBranch}\` with ${input.issueNumber ? `\`Closes #${input.issueNumber}\` and ` : ""}the line \`${missionMarker(mission.id)}\` in its description.`;
  return [opening, bullets([...start, ...marathonRules(marathon.paths, baseBranch), delivery])].join("\n\n");
}

/** A task handed over again says so right after the mention, so the agent starts afresh from this comment. */
export function withHandOverNote(instructions: string, handOver: DevelopmentInput["handOver"]): string {
  if (!handOver) return instructions;
  const [first, ...rest] = instructions.split("\n\n");
  const note = `_Handed over again (attempt ${handOver.attempt}): ${handOver.reason}. Start from this comment._`;
  return [first, note, ...rest].join("\n\n");
}

/**
 * The seat's model, on a line of its own that the repository's workflow
 * reads to start the agent on it (docs/control-center/configuration.md).
 * Without a model the workflow's own default applies.
 */
export function withModelLine(instructions: string, model: string | undefined): string {
  return model && MODEL_ID_PATTERN.test(model) ? `${instructions}\n\nKairen-Model: ${model}` : instructions;
}

/**
 * What the run may spend, on a line the workflow Kairen writes reads: the
 * runner's own ceilings. A marathon has none, as on the runner. Only Claude
 * Code's action takes one.
 */
export function withBudgetLine(instructions: string, input: Pick<DevelopmentInput, "spec" | "marathon" | "feedback">): string {
  return input.marathon ? instructions : `${instructions}\n\nKairen-Budget: ${runnerMaxBudget(input.spec.size, input.feedback.length > 0)}`;
}

/**
 * A hand-over by mention: its opening mention calls the agent, and any other
 * in the text (a spec quoting "@codex") would call another agent the
 * repository has on top of it.
 */
/** A model id the runner accepts, else "" (the CLI's default). */
function runModel(model: string | undefined): string {
  return model && MODEL_ID_PATTERN.test(model) ? model : "";
}

function mentioning(mention: string, text: string): string {
  return text.startsWith(mention) ? `${mention}${withoutAgentMentions(text.slice(mention.length))}` : withoutAgentMentions(text);
}

/** Hand-overs this instance just started, until GitHub lists their runs (`runnerLoad`). */
type RecentDispatches = Map<string, { at: number; overflow: boolean }>;

/** The overflow runner when the primary one is full; a failed count keeps the primary one, as without a limit. */
async function chooseRunner(runner: Runner, recent: RecentDispatches): Promise<"overflow" | undefined> {
  if (!runner.limits?.primaryRuns) return undefined;
  try {
    return runnerChoice(runner, await runnerLoad(runner, Date.now(), recent));
  } catch {
    return undefined;
  }
}

/**
 * The hand-over to Kairen's runner: the instructions as a comment, on the
 * issue or on the pull request for corrections, then the runner's workflow
 * started on them. A refused start withdraws the comment, so that the thread
 * never shows a task nobody works on, and says what to fix on the runner.
 */
async function handToRunner(runner: Runner, label: string, github: GitHubPort, context: AgentCallContext, input: DevelopmentInput, recent: RecentDispatches): Promise<DevelopmentDispatch> {
  const who = `${label} (Kairen runner)`;
  const base = input.mission.baseBranch ?? context.project.repository?.defaultBranch ?? github.repository.defaultBranch;
  const pr = input.feedback.length > 0 && input.pullRequest && !input.pullRequest.simulated ? input.pullRequest : undefined;
  if (!pr && !input.issueNumber) throw new AgentUnavailableError(`${label} needs the mission's GitHub issue to work from`);
  const thread = pr ? pr.number : input.issueNumber!;
  // Corrections go on the pull request's own branch, whatever its name; a first round on the mission's.
  const branch = pr ? pr.branch : input.branch;
  const opening = `${label}:`;
  const text =
    input.marathon && (!pr || ((input.marathon.continuation || input.marathon.reconciliation) && !input.conflict))
      ? marathonInstructions(opening, input, base, branch)
      : pr
        ? input.conflict
          ? conflictInstructions(opening, input, branch)
          : correctionInstructions(opening, input, branch, base)
        : developmentInstructions(opening, input, base, branch, context.assignment);
  // No mention at all: the project's repository may still have an agent workflow, which would start beside the runner.
  const { url } = await github.comment(thread, withoutAgentMentions(withHandOverNote(text, input.handOver)));

  const posted = handOverComment(url);
  const { config } = runner;
  const dispatchId = runnerDispatchId(input.mission.number);
  const progress = runner.progressUrl ? progressToken() : undefined;
  const choice = await chooseRunner(runner, recent);
  try {
    if (!posted) throw new Error(`GitHub gave no comment id for the instructions (${url})`);
    const inputs: RunnerInputs = {
      dispatch_id: dispatchId,
      repository: `${github.repository.owner}/${github.repository.name}`,
      base,
      branch,
      thread: String(thread),
      comment_id: String(posted.commentId),
      issue: input.issueNumber ? String(input.issueNumber) : "",
      pull_request: pr ? String(pr.number) : "",
      mission_id: input.mission.id,
      // One line: the runner refuses control characters, and a model's title may carry a newline or a tab.
      title: `Kairen Mission #${input.mission.number}: ${input.mission.title}`.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim(),
      // A marathon keeps the model it was started on; a mission's run takes one fit for its size.
      model: input.marathon ? runModel(input.marathon.model ?? context.model) : runnerModel(runModel(context.model), input.spec.size),
      progress_url: progress ? runner.progressUrl! : "",
      progress_token: progress?.token ?? "",
      billing: runnerBilling(runner, context.project),
      max_turns: String(input.marathon?.maxTurns ?? runnerMaxTurns(input.spec.size, Boolean(pr))),
      ...(input.marathon?.maxMinutes ? { max_minutes: String(input.marathon.maxMinutes) } : {}),
      ...(input.marathon ? {} : { max_budget: String(runnerMaxBudget(input.spec.size, Boolean(pr))) }),
      ...(input.mission.allowWorkflowChanges === true ? { allow_workflow_changes: "true" as const } : {}),
      ...(choice ? { runner: choice } : {}),
    };
    await runner.github.dispatchWorkflow(config.workflow, config.ref, inputs);
    const now = Date.now();
    for (const [id, { at }] of recent) if (now - at > 10 * 60_000) recent.delete(id);
    recent.set(dispatchId, { at: now, overflow: choice === "overflow" });
  } catch (error) {
    if (posted) await github.deleteComment(posted.commentId).catch(() => undefined);
    const refusal = error instanceof GitHubError ? runnerDispatchRefusal(config, error) : undefined;
    throw refusal ? new AgentUnavailableError(refusal) : error;
  }

  const where = choice === "overflow" ? ", on the overflow runner" : "";
  const message = pr
    ? `${input.conflict ? "Conflict resolution" : "Corrections"} requested from ${who} on PR #${pr.number}${where}`
    : `Task handed to ${who} on issue #${thread}${where}`;
  return {
    mode: "external",
    message,
    externalUrl: url,
    runner: { repository: `${config.repository.owner}/${config.repository.name}`, workflow: config.workflow, ref: config.ref, dispatchId, branch, ...(progress ? { progressTokenHash: progress.hash } : {}) },
  };
}

/**
 * `prepare`, when given, makes the repository ready for the agent (its
 * workflow) and runs before every hand-over: a mention the repository cannot
 * answer would otherwise leave the mission waiting on nothing. With `runner`,
 * Kairen's runner does the work instead of the repository: `prepare` is then
 * the runner's own readiness, and the project's repository is left alone.
 */
export function createGitHubCodingAgent(
  mention: "@claude" | "@codex",
  label: string,
  options: { prepare?: (github: GitHubPort) => Promise<DeveloperSetup>; setup?: AgentProvider["setup"]; runner?: Runner } = {},
): AgentProvider {
  const runner = options.runner;
  const prepare = runner ? () => runnerReadiness(runner) : options.prepare;
  const recent: RecentDispatches = new Map();
  const limited = mention === "@claude" ? withBudgetLine : (text: string) => text;
  return {
    ...(runner?.limits?.maxRuns
      ? {
          // A failed count lets the hand-over start, as without a limit: GitHub queues what its machines cannot take.
          async capacity() {
            try {
              return runnerFull(runner, await runnerLoad(runner, Date.now(), recent));
            } catch {
              return undefined;
            }
          },
        }
      : {}),
    ...(options.setup && !runner ? { setup: options.setup } : {}),
    ...(prepare
      ? {
          async prepare(context) {
            if (!context.github) return { status: "blocked", message: `${label} works through GitHub, and this project's repository is not reachable` };
            return prepare(context.github);
          },
        }
      : {}),
    async develop(context, input) {
      const github = context.github;
      const instructions = (text: string) => mentioning(mention, withModelLine(limited(withHandOverNote(text, input.handOver), input), context.model));
      if (!github) throw new AgentUnavailableError(`${label} works through GitHub, and this project's repository is not reachable`);
      const setup = prepare ? await prepare(github) : undefined;
      if (setup?.status === "blocked") throw new AgentUnavailableError(setup.message);
      if (runner) return handToRunner(runner, label, github, context, input, recent);
      const note = setup?.status === "installed" ? ` (${setup.message})` : "";
      const correcting = input.feedback.length > 0 && input.pullRequest && !input.pullRequest.simulated;
      if (input.marathon && (!correcting || ((input.marathon.continuation || input.marathon.reconciliation) && !input.conflict))) {
        const base = input.mission.baseBranch ?? context.project.repository?.defaultBranch ?? github.repository.defaultBranch;
        const thread = correcting ? input.pullRequest!.number : input.issueNumber;
        if (!thread) throw new AgentUnavailableError(`${label} needs the mission's GitHub issue to work from`);
        const { url } = await github.comment(thread, mentioning(mention, withModelLine(withHandOverNote(marathonInstructions(mention, input, base), input.handOver), input.marathon.model ?? context.model)));
        return { mode: "external", message: `Marathon ${input.marathon.reconciliation ? "reconciliation" : input.marathon.continuation ? `continuation ${input.marathon.continuation.number}` : "run"} handed to ${label} on ${correcting ? "PR" : "issue"} #${thread}${note}`, externalUrl: url };
      }
      if (correcting && input.conflict) {
        const { url } = await github.comment(input.pullRequest!.number, instructions(conflictInstructions(mention, input)));
        return { mode: "external", message: `Conflict resolution requested from ${label} on PR #${input.pullRequest!.number}${note}`, externalUrl: url };
      }
      if (correcting) {
        const base = input.mission.baseBranch ?? context.project.repository?.defaultBranch ?? github.repository.defaultBranch;
        const { url } = await github.comment(input.pullRequest!.number, instructions(correctionInstructions(mention, input, undefined, base)));
        return { mode: "external", message: `Corrections requested from ${label} on PR #${input.pullRequest!.number}${note}`, externalUrl: url };
      }
      if (!input.issueNumber) throw new AgentUnavailableError(`${label} needs the mission's GitHub issue to work from`);
      const { url } = await github.comment(input.issueNumber, instructions(developmentInstructions(mention, input, input.mission.baseBranch ?? context.project.repository?.defaultBranch ?? "main", undefined, context.assignment)));
      return { mode: "external", message: `Task handed to ${label} on issue #${input.issueNumber}${note}`, externalUrl: url };
    },
  };
}
