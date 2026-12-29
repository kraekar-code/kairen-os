import { CLAUDE_HAIKU } from "../agents/catalog";
import { writeManagedFile } from "./managed-file";
import { GitHubError, type GitHubPort } from "./port";
import { errorMessage } from "@/lib/error-message";

/**
 * Makes a repository ready for Claude Code as the Developer, so that no
 * project needs setting up by hand: Kairen hands a mission over by
 * mentioning @claude, and that mention does nothing unless the default
 * branch has a workflow running the Claude Code GitHub Action that accepts
 * Kairen's bot and has an Anthropic credential among its Actions secrets.
 *
 * The workflow Kairen writes itself (marked, kept up to date). A workflow of
 * the repository's own is left alone and only checked. The credential is
 * only checked: a missing one is reported at once, not two hours later by
 * the Coordinator finding no sign of the agent.
 */

export const WORKFLOWS_DIR = ".github/workflows";
/** The first line of the workflow Kairen writes, so it recognises it as its own to update. */
export const MANAGED_MARKER = "# Managed by Kairen";
export const SETUP_BRANCH = "kairen/claude-code-setup";
const ACTION = "anthropics/claude-code-action";
/** The secrets the workflow Kairen writes reads its Anthropic credential from: either will do. */
export const CLAUDE_SECRETS = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"] as const;

/** The repository variable that names another machine than GitHub's for Claude Code's jobs. */
export const RUNS_ON_VARIABLE = "KAIREN_RUNS_ON";
const RUNS_ON = `\${{ vars.${RUNS_ON_VARIABLE} || 'ubuntu-latest' }}`;

/** What the check job's steps are called: a failed one says what is missing (setup-check.ts). */
export const CHECK_STEPS = {
  secret: "The Anthropic secret is there",
  key: "Anthropic accepts the key",
  claude: "Claude Code starts in this repository",
  answer: "Claude Code answered",
} as const;

/** Reads the run's settings from the comment (`BODY`): only a plain model ID and a whole number of dollars pass. */
export const SETTINGS_SCRIPT = String.raw`model=$(printf '%s\n' "$BODY" | sed -n 's/^Kairen-Model: \([A-Za-z0-9][A-Za-z0-9._:-]*\)[[:space:]]*$/\1/p' | tail -n 1)
budget=$(printf '%s\n' "$BODY" | sed -n 's/^Kairen-Budget: \([1-9][0-9]\{0,2\}\)[[:space:]]*$/\1/p' | tail -n 1)
echo "model=$model" >> "$GITHUB_OUTPUT"
echo "budget=$budget" >> "$GITHUB_OUTPUT"`;

/** Posts what the run cost (`FILE`, Claude Code's messages) on its thread, in the line Kairen reads (usage.ts). */
export const USAGE_SCRIPT = String.raw`usage=$(jq -c '[.[] | objects | select(.type == "result")] | last | objects
  | (.modelUsage // {}) as $models
  | { costUsd: .total_cost_usd, model: ($models | to_entries | max_by(.value.outputTokens) | .key?),
      inputTokens: ([$models[].inputTokens] | add // 0), outputTokens: ([$models[].outputTokens] | add // 0),
      cacheReadTokens: ([$models[].cacheReadInputTokens] | add // 0), cacheWriteTokens: ([$models[].cacheCreationInputTokens] | add // 0),
      turns: .num_turns, durationMs: .duration_ms, billing: env.BILLING }
  | with_entries(select(.value != null))' "$FILE") || exit 0
[ -n "$usage" ] || exit 0
jq -n --argjson usage "$usage" '{ body: ("Claude Code run: \($usage.turns // 0) turns, $\(($usage.costUsd // 0) * 100 | round / 100)\n\n<!-- Kairen-Usage: \($usage | tojson) -->") }' |
  gh api --method POST "repos/$GITHUB_REPOSITORY/issues/$THREAD/comments" --input - > /dev/null`;

/** Asks Anthropic whether it accepts the key (`KEY`), which costs nothing. Only a refusal fails. */
export const KEY_SCRIPT = String.raw`[ -n "$KEY" ] || exit 0
status=$(printf 'x-api-key: %s\n' "$KEY" | curl -sS -m 30 -o /dev/null -w '%{http_code}' -H @- -H 'anthropic-version: 2023-06-01' https://api.anthropic.com/v1/models || true)
if [ "$status" = 401 ] || [ "$status" = 403 ]; then echo "::error::Anthropic refused the key ($status)"; exit 1; fi`;

export interface DeveloperSetupOptions {
  /** The GitHub App's URL name when Kairen acts as its bot: the workflow must accept `<bot>[bot]`'s mentions. */
  bot?: string;
  /** Kairen acts as a GitHub App whose name could not be read: the workflow cannot be told which bot to accept. */
  botUnknown?: boolean;
  /** The workflow reads an API key only: Anthropic does not allow a hosted service to run people's requests on their plan. */
  apiKeyOnly?: boolean;
}

export type DeveloperSetup =
  /** `unchecked`: GitHub does not let Kairen read the runner's secrets, so one may be missing. */
  | { status: "ready"; message: string; workflow: string; unchecked?: boolean }
  /** Kairen wrote or updated its workflow on the default branch. */
  | { status: "installed"; message: string; workflow: string; url?: string }
  /** Something only a person can fix; the hand-over would do nothing until then. */
  | { status: "blocked"; message: string; url?: string };

/** `script` as a block under a step's `run: |`. */
function block(script: string): string {
  return script.replace(/^/gm, "          ");
}

/**
 * The workflow Kairen writes. The Developer's model and the run's ceiling come
 * from the `Kairen-Model:` and `Kairen-Budget:` lines of the comment that
 * triggered the run. Its other job, started by Kairen (setup-check.ts), tries
 * the whole setup on one short answer.
 */
export function claudeWorkflow({ bot, apiKeyOnly }: Pick<DeveloperSetupOptions, "bot" | "apiKeyOnly"> = {}): string {
  const credentials = `          anthropic_api_key: \${{ secrets.ANTHROPIC_API_KEY }}${apiKeyOnly ? "" : "\n          claude_code_oauth_token: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}"}`;
  const bots = bot ? `\n          # Kairen acts as its GitHub App's bot, which the action ignores unless listed.\n          allowed_bots: "${bot}"` : "";
  return `${MANAGED_MARKER}: it hands missions to Claude Code when Kairen mentions @claude,
# and rewrites this file when its template changes. Remove this line to keep
# your own changes; Kairen then only checks the workflow.
# It runs on GitHub's machines, or on those the repository variable ${RUNS_ON_VARIABLE} names.
name: Claude Code

on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]
  issues:
    types: [opened, assigned]
  pull_request_review:
    types: [submitted]
  # Kairen's check of this setup: one short answer from Claude Code.
  workflow_dispatch:

jobs:
  claude:
    # Kairen reads the run's outcome from the job of this name.
    name: Claude Code
    if: |
      (github.event_name == 'issue_comment' && contains(github.event.comment.body, '@claude')) ||
      (github.event_name == 'pull_request_review_comment' && contains(github.event.comment.body, '@claude')) ||
      (github.event_name == 'pull_request_review' && contains(github.event.review.body, '@claude')) ||
      (github.event_name == 'issues' && (contains(github.event.issue.body, '@claude') || contains(github.event.issue.title, '@claude')))
    runs-on: ${RUNS_ON}
    timeout-minutes: 150
    permissions:
      contents: write
      pull-requests: write
      issues: write
      id-token: write
      actions: read
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      # The body goes through an env var, never into the script, and only plain values pass the patterns.
      - name: Model and ceiling chosen in Kairen
        id: kairen
        env:
          BODY: \${{ github.event.comment.body || github.event.review.body || github.event.issue.body }}
        run: |
${block(SETTINGS_SCRIPT)}
      - uses: ${ACTION}@v1
        id: claude
        with:
${credentials}${bots}
          # Kairen waits for the pull request: Claude opens it itself and runs the project's checks first.
          claude_args: |
            \${{ steps.kairen.outputs.model && format('--model {0}', steps.kairen.outputs.model) || '' }}
            \${{ steps.kairen.outputs.budget && format('--max-budget-usd {0}', steps.kairen.outputs.budget) || '' }}
            --allowedTools "Bash(gh pr create:*),Bash(gh pr view:*),Bash(gh pr list:*),Bash(git merge:*),Bash(git fetch:*),Bash(git status:*),Bash(git diff:*),Bash(git log:*),Bash(npm:*),Bash(npx:*),Bash(pnpm:*),Bash(yarn:*),Bash(node:*)"
      - name: Tell Kairen what the run cost
        if: always() && steps.claude.outputs.execution_file != ''
        continue-on-error: true
        env:
          FILE: \${{ steps.claude.outputs.execution_file }}
          THREAD: \${{ github.event.issue.number || github.event.pull_request.number }}
          GH_TOKEN: \${{ github.token }}
          # Which credential paid, never its value: on a plan the cost is an estimate.
          BILLING: \${{ secrets.ANTHROPIC_API_KEY != '' && 'api' || 'plan' }}
        run: |
${block(USAGE_SCRIPT)}

  check:
    name: Check the setup
    if: github.event_name == 'workflow_dispatch'
    # A second check started by mistake replaces the first rather than adding to it.
    concurrency:
      group: kairen-setup-check
      cancel-in-progress: true
    runs-on: ${RUNS_ON}
    timeout-minutes: 10
    permissions:
      contents: read
      id-token: write
    steps:
      - name: ${CHECK_STEPS.secret}
        env:
          SECRET: \${{ secrets.ANTHROPIC_API_KEY${apiKeyOnly ? "" : " || secrets.CLAUDE_CODE_OAUTH_TOKEN"} }}
        run: |
          [ -n "$SECRET" ] || { echo "::error::The secret is missing or empty"; exit 1; }
      - name: ${CHECK_STEPS.key}
        env:
          KEY: \${{ secrets.ANTHROPIC_API_KEY }}
        run: |
${block(KEY_SCRIPT)}
      - uses: actions/checkout@v4
      - name: ${CHECK_STEPS.claude}
        id: claude
        uses: ${ACTION}@v1
        with:
${credentials}${bots}
          prompt: "Reply with the single word: ready. Use no tool."
          claude_args: --model ${CLAUDE_HAIKU} --max-turns 3
      # The action can skip its work and still succeed.
      - name: ${CHECK_STEPS.answer}
        env:
          CONCLUSION: \${{ steps.claude.outputs.conclusion }}
        run: |
          [ "$CONCLUSION" = success ]
`;
}

/** Whether a workflow lets `<bot>[bot]` trigger the action. */
export function acceptsBot(workflow: string, bot: string): boolean {
  const listed = [...workflow.matchAll(/allowed_bots:\s*["']?([^"'\n#]*)/g)].flatMap((match) => match[1].split(",").map((name) => name.trim().replace(/\[bot\]$/, "")));
  return listed.includes("*") || listed.includes(bot);
}

/** The secrets a workflow passes the action as its Anthropic credential. */
export function credentialSecrets(workflow: string): string[] {
  return [...new Set([...workflow.matchAll(/(?:anthropic_api_key|claude_code_oauth_token)\s*:\s*\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/g)].map((match) => match[1]))];
}

function describe(error: unknown): string {
  return errorMessage(error);
}

const PERMISSIONS_HINT = "give the Kairen GitHub App the Workflows: Read and write permission (GitHub → Settings → Developer settings → GitHub Apps → Permissions), then accept the new permission on its installation";

export interface FoundWorkflow {
  path: string;
  content: string;
  sha: string;
  managed: boolean;
}

export async function findWorkflows(github: GitHubPort, branch: string): Promise<{ claude: FoundWorkflow[]; names: string[] }> {
  const names = (await github.listDirectory(WORKFLOWS_DIR, branch)).filter((name) => /\.ya?ml$/i.test(name));
  const claude: FoundWorkflow[] = [];
  for (const name of names) {
    const path = `${WORKFLOWS_DIR}/${name}`;
    const file = await github.getFile(path, branch);
    if (file?.content.includes(ACTION)) claude.push({ path, content: file.content, sha: file.sha, managed: file.content.startsWith(MANAGED_MARKER) });
  }
  return { claude, names };
}

/** Writes the workflow on the default branch, through a pull request Kairen merges itself when the branch is protected. */
async function writeWorkflow(github: GitHubPort, input: { path: string; content: string; sha?: string; message: string }): Promise<DeveloperSetup | { status: "raced" }> {
  const written = await writeManagedFile(github, input, {
    branch: SETUP_BRANCH,
    title: "Let Claude Code pick up the missions Kairen hands over",
    body: `Kairen hands missions to Claude Code by mentioning @claude on their issues; this workflow is what answers.\n\n${github.repository.defaultBranch} is protected, so Kairen proposes it here instead of committing it.`,
    subject: "the Claude Code workflow",
    permissionsHint: PERMISSIONS_HINT,
  });
  if (written.status === "installed") return { status: "installed", message: "", workflow: input.path, url: written.url };
  return written;
}

/** GitHub's page to add an Actions secret to the repository. */
export function newSecretUrl({ owner, name }: { owner: string; name: string }): string {
  return `https://github.com/${owner}/${name}/settings/secrets/actions/new`;
}

/** GitHub's page to add an Actions variable to the repository. */
export function newVariableUrl({ owner, name }: { owner: string; name: string }): string {
  return `https://github.com/${owner}/${name}/settings/variables/actions/new`;
}

async function checkCredential(github: GitHubPort, workflow: FoundWorkflow | { path: string; content: string }): Promise<DeveloperSetup | undefined> {
  const secrets = credentialSecrets(workflow.content);
  // A workflow on Bedrock, Vertex or anything else Kairen cannot read: nothing to check.
  if (secrets.length === 0) return undefined;
  const { owner, name } = github.repository;
  try {
    for (const secret of secrets) if (await github.hasActionsSecret(secret)) return undefined;
  } catch (error) {
    // Without the Secrets read permission Kairen cannot tell; the Coordinator still watches the hand-over.
    if (error instanceof GitHubError && (error.status === 403 || error.status === 404)) return undefined;
    throw error;
  }
  return {
    status: "blocked",
    message: `${workflow.path} runs Claude Code with the ${secrets.join(" or ")} secret, and ${owner}/${name} has none: add it under Settings → Secrets and variables → Actions (${secrets.includes("CLAUDE_CODE_OAUTH_TOKEN") ? "an Anthropic API key, or a Claude subscription token from \`claude setup-token\`" : "an Anthropic API key"}), then retry.`,
    url: newSecretUrl(github.repository),
  };
}

export async function prepareClaudeCode(github: GitHubPort, options: DeveloperSetupOptions = {}): Promise<DeveloperSetup> {
  const { owner, name, defaultBranch } = github.repository;
  const repo = `${owner}/${name}`;
  if (options.botUnknown) {
    return { status: "blocked", message: "Kairen could not read its GitHub App's name, which the Claude Code workflow must accept: set KAIREN_GITHUB_APP_SLUG to the app's URL name." };
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let found: Awaited<ReturnType<typeof findWorkflows>>;
    try {
      found = await findWorkflows(github, defaultBranch);
    } catch (error) {
      return { status: "blocked", message: `Kairen could not read ${repo}'s workflows: ${describe(error)}` };
    }
    const template = claudeWorkflow(options);
    const managed = found.claude.find((workflow) => workflow.managed);
    const own = found.claude.find((workflow) => !workflow.managed);

    // The repository's own workflow: checked, never rewritten.
    if (own && !managed) {
      if (options.bot && !acceptsBot(own.content, options.bot)) {
        return {
          status: "blocked",
          message: `${own.path} runs Claude Code but ignores Kairen's mentions, posted as ${options.bot}[bot]: add \`allowed_bots: "${options.bot}"\` to its ${ACTION} step, then retry.`,
          url: `https://github.com/${repo}/blob/${defaultBranch}/${own.path}`,
        };
      }
      return (await checkCredential(github, own)) ?? { status: "ready", message: `${own.path} runs Claude Code`, workflow: own.path };
    }

    if (managed && managed.content === template) {
      return (await checkCredential(github, managed)) ?? { status: "ready", message: `${managed.path} runs Claude Code`, workflow: managed.path };
    }

    const path = managed?.path ?? (found.names.includes("claude.yml") ? `${WORKFLOWS_DIR}/kairen-claude-code.yml` : `${WORKFLOWS_DIR}/claude.yml`);
    let written: Awaited<ReturnType<typeof writeWorkflow>>;
    try {
      written = await writeWorkflow(github, {
        path,
        content: template,
        sha: managed?.sha,
        message: managed ? "Update the Claude Code workflow Kairen hands missions to" : "Let Claude Code pick up the missions Kairen hands over",
      });
    } catch (error) {
      written = { status: "blocked", message: `Kairen could not add the Claude Code workflow to ${repo}: ${describe(error)}` };
    }
    if (written.status === "raced") continue;
    if (written.status === "blocked") {
      // An outdated workflow of Kairen's still works: keep handing over with it.
      if (managed) return (await checkCredential(github, managed)) ?? { status: "ready", message: `${managed.path} runs Claude Code (Kairen could not update it: ${written.message})`, workflow: managed.path };
      return written;
    }
    const message = `Kairen ${managed ? "updated" : "added"} ${path} on ${defaultBranch} so that Claude Code answers its mentions`;
    const credential = await checkCredential(github, { path, content: template });
    return credential ? { ...credential, message: `${message}. ${credential.message}` } : { ...written, message };
  }
  return { status: "blocked", message: `The Claude Code workflow on ${repo} changed while Kairen was writing it; retry.` };
}
