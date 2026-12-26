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

export interface DeveloperSetupOptions {
  /** The GitHub App's URL name when Kairen acts as its bot: the workflow must accept `<bot>[bot]`'s mentions. */
  bot?: string;
  /** Kairen acts as a GitHub App whose name could not be read: the workflow cannot be told which bot to accept. */
  botUnknown?: boolean;
}

export type DeveloperSetup =
  /** `unchecked`: GitHub does not let Kairen read the runner's secrets, so one may be missing. */
  | { status: "ready"; message: string; workflow: string; unchecked?: boolean }
  /** Kairen wrote or updated its workflow on the default branch. */
  | { status: "installed"; message: string; workflow: string; url?: string }
  /** Something only a person can fix; the hand-over would do nothing until then. */
  | { status: "blocked"; message: string; url?: string };

/** The workflow Kairen writes. The Developer's model comes from the `Kairen-Model:` line of the comment that triggered the run. */
export function claudeWorkflow(bot?: string): string {
  return `${MANAGED_MARKER}: it hands missions to Claude Code when Kairen mentions @claude,
# and rewrites this file when its template changes. Remove this line to keep
# your own changes; Kairen then only checks the workflow.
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

jobs:
  claude:
    if: |
      (github.event_name == 'issue_comment' && contains(github.event.comment.body, '@claude')) ||
      (github.event_name == 'pull_request_review_comment' && contains(github.event.comment.body, '@claude')) ||
      (github.event_name == 'pull_request_review' && contains(github.event.review.body, '@claude')) ||
      (github.event_name == 'issues' && (contains(github.event.issue.body, '@claude') || contains(github.event.issue.title, '@claude')))
    runs-on: ubuntu-latest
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
      # The body goes through an env var, never into the script, and only a plain model ID passes the pattern.
      - name: Model chosen in Kairen
        id: kairen
        env:
          BODY: \${{ github.event.comment.body || github.event.review.body || github.event.issue.body }}
        run: |
          model=$(printf '%s\\n' "$BODY" | sed -n 's/^Kairen-Model: \\([A-Za-z0-9][A-Za-z0-9._:-]*\\)[[:space:]]*$/\\1/p' | tail -n 1)
          echo "model=$model" >> "$GITHUB_OUTPUT"
          echo "Model: \${model:-the action's default}"
      - uses: ${ACTION}@v1
        with:
          anthropic_api_key: \${{ secrets.ANTHROPIC_API_KEY }}
          claude_code_oauth_token: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
${bot ? `          # Kairen posts its mentions as its GitHub App's bot, which the action ignores unless listed.\n          allowed_bots: "${bot}"\n` : ""}          # Kairen waits for the pull request: Claude opens it itself and runs the project's checks first.
          claude_args: |
            \${{ steps.kairen.outputs.model && format('--model {0}', steps.kairen.outputs.model) || '' }}
            --allowedTools "Bash(gh pr create:*),Bash(gh pr view:*),Bash(gh pr list:*),Bash(git merge:*),Bash(git fetch:*),Bash(git status:*),Bash(git diff:*),Bash(git log:*),Bash(npm:*),Bash(npx:*),Bash(pnpm:*),Bash(yarn:*),Bash(node:*)"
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

interface Found {
  path: string;
  content: string;
  sha: string;
  managed: boolean;
}

async function findWorkflows(github: GitHubPort, branch: string): Promise<{ claude: Found[]; names: string[] }> {
  const names = (await github.listDirectory(WORKFLOWS_DIR, branch)).filter((name) => /\.ya?ml$/i.test(name));
  const claude: Found[] = [];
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

async function checkCredential(github: GitHubPort, workflow: Found | { path: string; content: string }): Promise<DeveloperSetup | undefined> {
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
    message: `${workflow.path} runs Claude Code with the ${secrets.join(" or ")} secret, and ${owner}/${name} has none: add it under Settings → Secrets and variables → Actions (an Anthropic API key, or a Claude subscription token from \`claude setup-token\`), then retry.`,
    url: `https://github.com/${owner}/${name}/settings/secrets/actions/new`,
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
    const template = claudeWorkflow(options.bot);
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
