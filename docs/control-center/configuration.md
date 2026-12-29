# Kairen control center — configuration

New here? Follow [Getting started](../getting-started.md) first: this page is the
reference of every setting.

Everything is server-side environment configuration. No secret reaches the
browser. The database holds only the API keys you enter in Kairen, encrypted
([AI connection](../ai-connection.md)).

## Minimum: sign-in and storage

```text
AUTH_GOOGLE_ID=…            # Google OAuth client (see docs/authentication.md)
AUTH_GOOGLE_SECRET=…
AUTH_SECRET=…
KAIREN_ALLOWED_EMAILS=you@example.com
DATABASE_URL=postgres://…   # Neon / Vercel Postgres; tables are created on first use
```

| Variable | Meaning |
| --- | --- |
| `KAIREN_DATABASE_URL`, `DATABASE_URL`, `POSTGRES_URL` | First one set selects the Postgres store. |
| `KAIREN_STORE` | Force `postgres`, `file` or `memory`. Without a database URL the default is `file`. |
| `KAIREN_DATA_DIR` | Directory of the file store (default `.kairen/`, git-ignored). Local development only: it does not survive Vercel invocations, and the log warns when it is used there. |

The Postgres schema (`kairen_*` tables) is created with `CREATE … IF NOT
EXISTS` on first use; `CONTROL_POSTGRES_SCHEMA_SQL` in
`src/lib/control-plane/store/postgres-schema.ts` is the same DDL for
provisioning by hand. Changes to data already stored run once per database
as data migrations (`CONTROL_DATA_MIGRATIONS` in
`src/lib/control-plane/store/data-migrations.ts`), recorded in
`kairen_data_migrations`; a failed one keeps its error on its row there and is
retried after 15 minutes.

### Variables that changed name

The old name still works while the new one is unset. Kairen's log names each
old one a deployment sets (`control.renamed_variable`).

| Use | Instead of |
| --- | --- |
| `KAIREN_DATABASE_URL` | `COUNCIL_DATABASE_URL` |
| `KAIREN_MODELS_JSON` | `COUNCIL_MODELS_JSON` |
| `KAIREN_MODEL_PRICING_JSON` | `COUNCIL_MODEL_PRICING_JSON` |
| `KAIREN_VEQI_VOICE`, `KAIREN_VEQI_VOICE_MODEL`, `KAIREN_VEQI_VOICE_URL` | `KAIREN_REN_VOICE`, `KAIREN_REN_VOICE_MODEL`, `KAIREN_REN_VOICE_URL` |

With only the minimum above, every agent runs in **simulation**: the whole loop works and
nothing real is built — useful to learn the product, not to ship.

## Language-model agents (Product Owner, Design, QA, Review, Release notes)

To host Kairen for people who each bring their own keys, see
[Hosting for others](../hosting-for-others.md).

Enter the keys in **Settings, AI connection**, or set them here. A variable
always wins over a key entered on the screen, and both serve the same features:

| Variable | What it serves |
| --- | --- |
| `ANTHROPIC_API_KEY` | Claude models, for the missions and Veqi; the documents Veqi reads. |
| `OPENAI_API_KEY` | OpenAI models, for the missions and Veqi; dictation, Veqi's voice, the Idea Lab's transcripts and search. |
| `ELEVENLABS_API_KEY` | Optional: an ElevenLabs voice for Veqi, and its characters on the Spend page. |
| `KAIREN_COMPATIBLE_URL` | Optional: the address of another service that speaks OpenAI's API (OpenRouter, Mistral, Groq, DeepSeek, Ollama). |
| `KAIREN_COMPATIBLE_API_KEY` | That service's key, when it has one. Read only with the address. |
| `KAIREN_COMPATIBLE_MODELS` | Its models to offer, separated by commas, as the service names them. |

Each model becomes selectable for its provider's agent,
per role, on the project's Knowledge & settings screen (Models) and on the
Agents screen. Details, and how to declare a model that is not built in:
[`docs/model-configuration.md`](../model-configuration.md).

With `ANTHROPIC_API_KEY` set, Claude Opus 5.5, Claude Sonnet 5.5, Claude
Sonnet 5, Claude Haiku 4.5 and Claude Haiku 5.5 are selectable without being declared; with
`OPENAI_API_KEY` set, GPT-6 Astra, GPT-6 Sol and GPT-6 Luna are. A role can
move to a lighter or stronger model without a redeploy, and the two API keys
are all a deployment needs: `KAIREN_MODELS_JSON` is only for other models.

Each role also has an **effort**: the model's default, low, medium or high.
Higher effort thinks longer — more tokens and time, better on hard problems.
It is offered only for models that take it (not Claude Haiku 4.5); a model
Kairen does not know keeps what its declaration says. A role with an effort
also gets a larger output ceiling, since thinking draws on it.

The **Coordinator** (merge sequence and release plan) runs on the first of
these by default. It makes one model call each time the merge queue, the work
in flight or the release changes, not on every page view; set it to *Kairen
rules* on the Agents screen to go back to the deterministic planner at no
cost. A capable model pays off here: it reads the queued pull requests' diffs.

The **Explorer** searches the web when a question depends on something the
repository cannot show — a library's current version or limits, a service's
pricing, how other products do it. It decides per question, runs at most 5
searches for an answer with its provider's own search tool (Anthropic's or
OpenAI's; nothing else to set up), and lists the pages its answer rests on
under it. `KAIREN_EXPLORER_WEB_SEARCH` changes that (below). If the provider
refuses the search — an Anthropic organization whose administrator turned web
search off in the Claude Console, a model without the tool — the Explorer
answers without the web and says so.

Ask the Explorer what a screen would look like and **Product Design draws a
mockup** under its answer: an HTML page in the product's own styles, openable
full size; ask again to change it. The drawing runs on the Product Design
seat's agent and model (the Agents screen), so a stronger model there makes
better mockups without changing what answers the questions; it costs about
as much as a long answer and takes a minute or two more. Without a Product
Design seat that can draw, the Explorer answers in words only. The
Simulation agent shows a placeholder mockup instead.

**Instructions, skills and knowledge.** An agent's page (Agents, then its
name) holds what you add to its role: instructions (4,000 characters), skills,
which are ways of working, and knowledge articles, which are facts to rely on.
A skill or an article is written once and given to the roles you tick; one
agent carries 20,000 characters of them at most, sent with each of its calls.
The Developer's go in the task written on the mission's GitHub issue, where
whoever can read the repository can read them.

Beside each one, Kairen shows its effect: how many merged missions QA or Code
Review sent back with it, against the ones just before it. It compares from
five merged missions on each side, and does not prove a cause: anything else
that changed in between counts too (`agents/article-effect.ts`).

**Suggested skills.** When QA or Code Review sends back the same defect on two
missions or more, the Product Owner's model writes a skill for the Developer
that would have avoided it. Kairen looks after a merge, once three more
missions were sent back, or when you press **Look for repeated defects**. A
suggestion changes nothing until you give it to the agent
(`skill-learning.ts`).

**Design skills.** Product Design also follows the project's own UI
guidance written as Claude Code skills: each `.claude/skills/<name>/SKILL.md`
on the default branch whose name holds a `design`, `ui` or `ux` word
(`frontend-design`, `ui-guidelines`, `ux-copy`; not `update-openai-prices`)
is added to its prompt, for the mockups and for a mission's design pass.
Kairen reads them on each call (no refresh needed), up to 5 skills in name
order and 24,000 characters in all; only SKILL.md is read, not a skill's
other files. The design system still decides the exact colors, radii and
spacing. The same files serve Claude Code sessions on the repository, so one
skill guides both. A skill that cannot be read is skipped, and the design
goes ahead without it (`design-skills.ts`).

**Skills Kairen keeps in each project.** Kairen also writes its own
`frontend-design` skill to every project's repository
(`.claude/skills/frontend-design/SKILL.md`, `github/project-skills.ts`), so
that the developer and Product Design follow the same UI rules without
anything set up by hand. It is generic and points at the project's design
system (its configured path). Each GitHub sync, the first one after the
project is created included, checks it: a missing skill is committed on the
default branch, or proposed in a pull request (`kairen/skills`) that Kairen
merges when the branch is protected; an empty repository waits for its first
commit. A skill with the line `<!-- Managed by Kairen` is rewritten when its
template changes; remove that line to keep your own version, which Kairen
then leaves alone (Kairen's own repository keeps its Kairen-specific skill
this way). What Kairen writes appears in the activity feed. A write GitHub
refuses (the GitHub App needs Contents: Read and write) is logged, and shown
in the feed when you press Sync.

## GitHub (issues, coding agents, merges, releases)

Kairen reaches GitHub either as **the Kairen GitHub App** (recommended) or
with a **personal access token**. When both are configured, the app wins.
Either way it needs: **Issues** read/write, **Pull requests** read/write,
**Contents** read/write (merging, updating branches, releases), **Commit
statuses** and **Checks** read, **Metadata** read. Kairen never needs admin
rights.

Without either, or for a project with no repository, GitHub steps are
skipped and coding agents are unavailable (the Agents screen says why).

**Creating the repository from Kairen.** The project form (creation and
settings) has "Create this repository on GitHub": Kairen creates the
repository it names, private and empty, before anything reads it, then makes
its first commit as below (`github/repository-creation.ts`). Only a
repository the project does not have yet is created; one that already exists
is used as it is. With a personal access token, Kairen creates it for that
token's user or in an organization the user may create repositories in (a
fine-grained token needs the **Administration** permission, read and write).
With the Kairen GitHub App, only in an organization the app is installed on,
and the app needs the **Administration** permission (read and write): GitHub
never lets an app create a repository on a personal account, so there you
create it on GitHub, empty, and give the app access to it. When GitHub
refuses, the form says why and no project is saved.

**Starting from an empty repository.** A project can point to a repository
created on GitHub with nothing in it (no README, no commit). When the project
is created, or its connection tested, Kairen sees the repository has no branch
and makes its first commit: a `README.md` with the project's name and
description, on GitHub's default branch (`github/bootstrap.ts`). The
Developer's setup and the runner then have a branch to start from, and the
first missions build the application (an MVP plan from an exploration starts
with the skeleton). A repository with any commit is never touched. If the
commit fails (the Contents permission is missing), the project's activity
says so and the next connection test tries again.

### The Kairen GitHub App (recommended)

```text
KAIREN_GITHUB_APP_ID=123456                      # "App ID" on the app's settings page
KAIREN_GITHUB_APP_PRIVATE_KEY=-----BEGIN RSA…    # the .pem GitHub generates; escaped \n or base64 also work
KAIREN_GITHUB_APP_SLUG=kairen-app                # optional: the app's URL name (read from GitHub otherwise), for install links and the workflow's allowed_bots
```

Kairen acts as `<app>[bot]`, not as a person, and only on the repositories
the app is installed on: installing it on a repository gives Kairen access,
uninstalling it takes it away. Kairen signs a short-lived JWT with the
private key and exchanges it for an installation token per repository, which
it caches and renews before its one-hour expiry.

Create it once under GitHub → Settings → Developer settings → GitHub Apps →
New GitHub App:

1. Name it (its URL name becomes the bot's login, e.g. `kairen-app[bot]`);
   any homepage URL.
2. Webhook: untick **Active** — Kairen reads GitHub, it needs no events.
3. Repository permissions: Contents, Issues, Pull requests, Workflows,
   Actions → *Read and write*; Checks, Commit statuses, Secrets →
   *Read-only* (Metadata is read-only by default). Actions lets the
   Mission screen show the developer agent's workflow run, so a run that
   failed or never started is told apart from one still working; *write*
   lets Kairen start its central runner (below). Workflows lets the
   developer change a project's CI files when the owner opts in for a
   mission (the central runner's delivery token asks for it then only),
   and in mention mode lets Kairen add the Claude
   Code workflow to each repository itself. Secrets
   read-only lets it check that the credentials exist (it never sees the
   values). An app created before these permissions existed gets them
   under its settings → Permissions; GitHub then asks to accept them on
   the installation.
4. *Only on this account*, then **Create GitHub App**.
5. Note the **App ID**, then **Generate a private key** (a `.pem` download).
6. **Install App** → choose the repositories Kairen may work on.

A half-configured app (an ID without a key, or an invalid key) is reported in
the log and disables GitHub access; Kairen does not silently fall back to a
personal token.

Comments Kairen posts come from the bot. The Claude Code GitHub Action
ignores bots unless told otherwise: add `allowed_bots: "<app URL name>"` to
its step (see below).

### A personal access token

```text
KAIREN_GITHUB_TOKEN=github_pat_…   # GITHUB_TOKEN is read as a fallback
```

A fine-grained personal access token limited to the project repositories,
with the permissions above. Kairen then acts as that person.

### Claude Code as the Developer

Kairen hands a mission to Claude Code in one of two ways:

- **Its central runner** (below), whenever one is configured: Claude Code
  runs in the GitHub Actions of Kairen's own repository, for every
  project. Nothing is set up in the project repositories.
- **Mention mode**, the fallback without a runner: Kairen mentions
  `@claude` on the mission's issue, and each project repository runs the
  Claude Code GitHub Action with its own workflow and secret.

Codex always works in mention mode.

#### Central runner (Claude Code without per-repository setup)

The runner is the workflow `.github/workflows/kairen-developer.yml` and
the scripts under `scripts/runner/`, in Kairen's own repository (the
*runner repository*). The Anthropic credential is stored there once. For
each hand-over Kairen:

1. posts the instructions on the mission's issue — on the pull request for
   corrections and conflicts — as a plain comment, without any `@claude`
   mention, so that a project keeping its own `claude.yml` does not start
   a second agent;
2. dispatches the workflow (`workflow_dispatch`) with the repository, the
   work branch, the comment's id, the mission, and the model chosen in
   Kairen;
3. watches the run (its title carries the dispatch id) and the commits on
   the work branch, and attaches the pull request on the next sync.

Each run starts on a fresh machine with no memory of the one before, and
Claude has no access to the issue. So the instructions for a correction or
a conflict round also say where the pull request stands: what it
implements and its acceptance criteria, the files it changes, and what the
last run reported it did and left undone (the summary quoted in the
runner's delivery report, which Kairen reads with the run's usage). They
point Claude at those files and at `git diff origin/<base>...HEAD` rather
than at the whole repository.

A run is three jobs, each on a fresh machine (GitHub-hosted unless
`KAIREN_RUNS_ON` names another runner):

1. **prepare** validates the inputs, mints a read-only token for the
   project repository, and checks that the app can also mint the deliver
   job's write token (a trial whose token is revoked with the job): a
   missing permission stops the run here, before Claude spends it. It
   reads the instructions comment, and decides where
   the work branch starts: the mission's branch on a first round
   (continued when an earlier hand-over already pushed to it, else from
   the base branch), the pull request's own branch for corrections and
   conflicts. It hands the next job a git bundle of the work branch and
   the base branch, the task and the runner's scripts, as an artifact kept
   one day.
2. **claude** installs Claude Code (cached by version, and saved to the
   cache before any project code runs in the job), checks that bundle out
   (Git LFS files stay pointers: the bundle carries no LFS objects, and LFS
   files Claude adds are not uploaded). On a correction or conflict round
   whose base branch moved on since the pull request was last updated, it
   merges the base in first: Claude's checks then see what CI sees, and a
   failure the base already fixed is gone. A merge that stops on conflicts
   is left for Claude to finish, with the conflicted files named in its
   instructions. Then it installs the project's
   dependencies from the lockfile at its root (`npm ci`, or pnpm or yarn
   through corepack), from the package manager's cache for that repository
   and lockfile. Claude is told they are installed, so it does not spend
   turns on it; an install that fails or takes more than 15 minutes does
   not stop the run, and Claude is told to install what the checks need.
   Without a lockfile Claude installs what it needs. Then it runs the
   Claude Code CLI on the
   instructions comment, with the model Kairen chose (`--model`: the
   Developer seat's, except that a mission sized small runs on Sonnet when
   the seat is on Opus or names no model; none keeps the CLI's default),
   the ceiling on turns Kairen chose
   (`--max-turns`: 40 for a mission sized small and for a round on a pull
   request, 80 otherwise; Claude Code's own count of turns in the report
   counts every tool result, so it can exceed the ceiling) and its ceiling
   in dollars (`--max-budget-usd`, input `max_budget`: $4 for a mission
   sized small, $10 for a medium or unsized one, $25 for a large one, $5
   for a round on a pull request, none for a marathon). A run stopped at
   its turns, its dollars or its time limit is delivered as it stands, and
   the next round continues it. Sub-agents, the web and notebooks are
   taken out of its tools (`--disallowedTools`), and it is told that
   browser end-to-end tests (Playwright, Cypress) cannot run there, so
   that it updates them without trying to run them. Claude edits,
   runs the project's checks and
   commits; it can use git (everything but push), npm, npx, pnpm, yarn,
   node, `ls`, `mkdir` and `cat`, and the project's own Claude Code skills
   (`.claude/skills/`, the `Skill` tool), such as a `frontend-design` skill
   for UI work. Anything else it asks for is denied, not
   waited on, and listed as a warning in the run's log: a project built
   with other tools needs the list in `scripts/runner/run-claude.sh`
   widened. Then the runner commits what Claude left uncommitted
   (`Kairen mission: remaining changes`, `node_modules` left out) and
   bundles the new commits, with Claude's summary and the pull request
   title and description it wrote, into a second one-day artifact. This
   job has no GitHub credential: it cannot push.
3. **finish** runs after the other two, whatever became of them, on a
   machine of its own; none of its steps runs the project's code, so it
   delivers, reports and notifies in one job (each job is billed a whole
   minute and waits for a machine). Its **deliver** steps mint a fresh
   token that can write, fetches the new commits
   into a clean clone, checks them (below), pushes the work branch — never
   forced, never the base branch — and on a first round opens the pull
   request against the base branch, with the title and description Claude
   wrote (the mission's title and Claude's summary otherwise), plus
   `Closes #<issue>` and `Kairen-Mission: <id>` when they are missing.
   When Claude added nothing on a first round but the branch already holds
   work beyond the base without a pull request (an earlier run pushed,
   then failed), it opens the pull request for that work. It reports on
   the thread in a comment starting with **Kairen developer run**:
   Claude's summary, the pull request, the run, the model and the cost.
   Its **report-failure** step runs when a job failed or the run was
   cancelled, with a token that can only comment, and says why on the
   thread instead — Claude failed or changed nothing,
   the branch moved, a credential is missing. Nothing is pushed then,
   unless only the pull request could not be opened after the push (the
   comment says so).

Claude Code is stopped at the run's time limit: 150 minutes, or less when a
marathon sets "minutes per run" (the workflow's `max_minutes` input). The
limit covers both attempts (the plan, then the API key) together. At it, the
work committed so far is delivered as at the turn limit, and the next round
continues it; GitHub's own limit on the step stays at 160 minutes. One
hand-over per work branch runs at a time.

**Progress while Claude works.** The claude job runs the CLI with
`--output-format stream-json` and, every 10 seconds, posts what the stream
added to Kairen (`POST /api/runner/progress`): the tools Claude calls and
on what (a file, a command, a search), its plan (its todo list or tasks),
its short narration between calls, and how the session ended — never a
file's content, an edit's text or a command's output, which stay on the
runner. The Mission screen shows it at the top while the run goes: the
call running, the plan and how far along it is, the latest calls and
whether they failed, the files edited. Kairen makes a token for each
hand-over and keeps only its hash; the job reads the token from the
event payload, so no log shows it, and Kairen refuses it once the mission
has been handed over again or six hours after the hand-over. The
project's code running in the job could read it too, and all it allows
is reporting progress on that one hand-over. Reporting never slows or
fails the run: a failed request is retried with the next batch, and a
refusal stops the reports. It needs Kairen's public address
(`KAIREN_PUBLIC_URL`, below); without it the runner reports nothing and
the screen shows the run's steps only.

**End of the run.** The finish job's last step, *Tell Kairen the run is
over* (`scripts/runner/notify.sh`), posts to `POST /api/runner/done` with the same
token once the run is over, delivered or failed, whatever became of the
other jobs. Kairen then syncs and advances the mission's project right
away: a delivered pull request goes to validation without anyone opening
the project. The notice holds no credential and never fails the run: an
unreachable Kairen is tried three times, then Kairen finds the outcome on
its next sync.

**One-time setup**, on the runner repository — for every project at once:

1. The workflow and `scripts/runner/` on its default branch (your copy of
   Kairen's repository has them). GitHub only dispatches a
   workflow that is there.
2. The runner repository **private**. Its Actions pages show every run to
   whoever can read the repository: run names carry the project
   repository, job summaries and annotations carry Claude's summaries,
   failure texts name projects, branches and errors. Kairen does not hand
   over to a public runner repository.
3. Its Actions secrets (Settings → Secrets and variables → Actions):
   - `CLAUDE_CODE_OAUTH_TOKEN` (a Claude plan token from
     `claude setup-token`), `ANTHROPIC_API_KEY`, or both. Which one pays
     is each project's **Claude Code billing** setting (Settings → Rules):
     *Automatic* (the default) runs on the plan and, when the plan's usage
     limit stops Claude Code, goes on with the API key in the same
     checkout with the turns left; *Claude plan only* and *API key only*
     use the one. When the missions run on the Claude plan (Settings, AI
     connection; [guide](../ai-connection.md)), every run uses the plan and
     `kairen-answer.yml` answers the other roles' steps. The run's report and the Mission screen say which paid.
     A run on the plan still shows a cost: it is Claude Code's estimate at
     API prices, not a charge. Plan runs count against the same usage
     limits as your own Claude Code sessions;
   - `KAIREN_GITHUB_APP_ID` and `KAIREN_GITHUB_APP_PRIVATE_KEY`, the same
     values as Kairen's, the key in any form Kairen reads it (the runner
     turns it into the PEM `create-github-app-token` needs) (preferred: each job's token is limited to the one
     project repository and to what the job does), or
     `KAIREN_GITHUB_TOKEN`, a personal access token with Contents, Issues,
     Pull requests and Workflows read/write on the projects' repositories.
     With the app's key the app is used, and its ID must be there too.
4. The Kairen GitHub App installed on the runner repository as well, with
   **Actions: Read and write** so Kairen can dispatch runs (and Contents
   and Secrets read, so it can check the workflow and the secrets before
   handing over). The app also needs **Workflows: Read and write** for the
   missions whose owner allows workflow changes: only then does the
   deliver steps' token ask for it, so that the developer may change a
   project's CI files, and GitHub refuses to mint a token with a
   permission the app lacks.
5. Optional Actions variables: `KAIREN_RUNNER_GIT_NAME` and
   `KAIREN_RUNNER_GIT_EMAIL`, the identity of the runner's commits
   (default `Claude` / `noreply@anthropic.com`; when Vercel blocks the
   previews of those commits, set a member of your Vercel team); `KAIREN_RUNNER_CLAUDE_CODE_VERSION`, the Claude Code CLI
   version to install (default `latest`; an analysis needs a version with
   `--setting-sources`, which 2.1.289 has: it loads the user's settings only,
   so the analysed repository's `.claude/` hooks never run, and refuses to
   start on a version without it); `KAIREN_RUNS_ON`, the runner label
   every job of this repository's workflows runs on (CI, the developer and
   analysis runners, the scheduled advance; default `ubuntu-latest`). Set it
   to a hosted provider's label (an ephemeral VM per job) to move the Actions
   minutes off GitHub's bill. A self-hosted runner must be ephemeral too, a
   fresh machine or VM for every job: the runner's jobs are split so that the
   project's code never shares a machine with a GitHub credential, and a
   persistent runner would undo that. `KAIREN_CI_RUNS_ON`, the runner label
   of this repository's CI alone (default `KAIREN_RUNS_ON`): with a provider
   that caps how many machines run at once, set it to `ubuntu-latest` so that
   CI runs on GitHub's runners and leaves the provider's machines to the
   developer and analysis runs (CI then uses GitHub Actions minutes).
   `KAIREN_OVERFLOW_RUNS_ON`, the runner label of the developer and analysis
   runs Kairen sends to the overflow runner (default `ubuntu-latest`; see
   `KAIREN_RUNNER_PRIMARY_RUNS` below). It must give each job a fresh machine
   too.

Kairen checks the workflow, the secrets and that the runner repository is
private before every hand-over and on the project's connection test; what
is missing stops the hand-over at once with the step to take. Runs use the
runner repository's Actions minutes and the Anthropic credential's usage.

Kairen's side (environment):

| Variable | Default | Meaning |
| --- | --- | --- |
| `KAIREN_RUNNER_REPOSITORY` | Kairen's own repository on Vercel (`VERCEL_GIT_REPO_OWNER`/`VERCEL_GIT_REPO_SLUG`, exposed when *Automatically expose System Environment Variables* is on) | The runner repository, `owner/name`. `off` goes back to mention mode. Without either, mention mode. |
| `KAIREN_RUNNER_WORKFLOW` | `kairen-developer.yml` | The workflow's file name. |
| `KAIREN_RUNNER_REF` | `main` | The branch the workflow runs from. |
| `KAIREN_PUBLIC_URL` | `https://` + `VERCEL_PROJECT_PRODUCTION_URL` on Vercel | Kairen's public https address, where the runner posts Claude Code's progress and a deep analysis fetches its task and posts its report. Its `/api/runner/progress` and `/api/runner/analysis` must be reachable from GitHub's machines (not behind Vercel's Deployment Protection). |
| `KAIREN_ANALYSIS_WORKFLOW` | `kairen-analysis.yml` | The deep analyses' workflow file name (below). |
| `KAIREN_RUNNER_MAX_RUNS` | none | How many developer and analysis runs may be in flight (queued or running) at once on the runner repository, for every project and every Kairen deployment together, as GitHub lists them. Past it, a mission's hand-over waits in Kairen (*Waiting for a free runner*) and starts on a later advance once a run finishes, instead of waiting unseen in GitHub's queue. A deep analysis, started by hand, is not held back but counts. A failed count lets the hand-over start. Set it to what the runner's machines take at once: with a provider capped at 8 vCPU and 2-vCPU machines, `4` (or more with an overflow runner). |
| `KAIREN_RUNNER_PRIMARY_RUNS` | none | How many of those runs the primary runner (`KAIREN_RUNS_ON`) takes at once. Past it, Kairen starts the next developer or analysis run with `runner=overflow`, and every job of that run takes `KAIREN_OVERFLOW_RUNS_ON` instead; its run's title ends with `· overflow`, which is how the count tells the two apart. Without it, every run goes to the primary runner and the input is never sent (a runner workflow that predates it keeps working). |

The runner is used only when Kairen has GitHub credentials (the app or a
token, above); they need Actions write on the runner repository.

**Security model.** Claude runs the project's commands (`npm install`,
its scripts, whatever they download), and code running in a job can take
over the rest of that job: its later steps, its files, the memory of the
runner process that holds the job's secrets. So the runner splits the
work into jobs on separate machines, and each secret is referenced by the
jobs that use it and no other:

| Job | Secrets it holds | Its token for the project repository |
| --- | --- | --- |
| prepare | App ID and key (or `KAIREN_GITHUB_TOKEN`) | Contents, Issues, Pull requests: read (and a trial of deliver's, revoked unused) |
| claude | `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN` only; its `GITHUB_TOKEN` has no scope | none |
| finish | App ID and key (or the token) | Contents, Pull requests, Issues: write for its deliver steps (Workflows too with the owner's opt-in); Issues, Pull requests: write for its report-failure step, minted apart |

- The Claude credential lives only in the runner repository's secrets:
  not in Kairen's environment or database, not in any project repository.
- Each token is minted in the job that uses it, for the one project
  repository, and revoked when that job ends; none crosses to another
  job. A personal token has the same reach in every job but claude:
  prefer the app.
- Only artifacts and job outputs pass between jobs, and finish trusts
  nothing the claude job hands on: the commit the work started from is
  the prepare job's output, the bundle must hold the work branch and
  nothing else and continue that commit, git runs in a fresh bare clone
  with hooks off and checks nothing out, and Claude's title, description
  and summary are posted as text, capped, with `@claude` / `@codex`
  defused.
- For every project, deliver refuses work that adds, changes or deletes
  a file under `.github/workflows/` other than by taking the base
  branch's version (a merge): a workflow pushed to a branch runs with
  the repository's secrets before anyone reviews it. When the project is
  the runner repository itself (Kairen developing Kairen) — recognised by
  GitHub's repository id, whatever name it was dispatched under, and
  failing closed when GitHub cannot say — the same goes for any file
  under `.github/` or `scripts/runner/`: the runner's workflows run those
  scripts with the App's key. The refusal names the files and pushes
  nothing. Only the project's owner lets such a change through, for one
  mission: **Workflow changes → Allow** in the GitHub panel of the
  mission's screen (refused by default; no agent, the Product Owner's
  spec included, can set it, and a split's parts do not inherit it).
  Kairen then dispatches the mission's next hand-overs with the
  workflow's input `allow_workflow_changes` set to `true`: prepare and
  deliver ask for Workflows: write, and deliver pushes the change. A
  mission refused this way is allowed, then handed over again from its
  screen. The pushed branch still runs the repository's other
  workflows, as any branch does.
- What the claude job can still reach is what any CI job running
  untrusted code can: the Claude credential, the network, and, through
  the run's own Actions token that every job holds, the run's artifacts
  and the runner repository's Actions cache. Deliver re-checks the
  artifacts; a workflow of the runner repository should not trust that
  cache with anything secret (Kairen's CI caches npm packages only, which
  npm verifies against the lockfile). Use the runner for repositories
  whose code and dependencies you trust.
- The dispatch inputs reach the scripts as environment variables, never
  interpolated into a script, and are validated before any token is
  minted; a refused dispatch is not reported on its thread. The task is
  the comment Kairen wrote, fetched by its id and checked to be on the
  given issue or pull request.
- Anyone who can run workflows on the runner repository can dispatch it
  against any repository the app is installed on: keep write access to
  the runner repository to yourself.

#### Deep analyses (an exploration's question, in depth)

When a question in an exploration deserves more than an answer (an
architecture choice, a change across many modules, a decision the files it
read cannot settle), the Explorer proposes a **deep analysis** under its
answer, and the human can ask for one themselves. Nothing runs until the
human launches it from the exploration, with the question and what to
cover as they left them, the model (the Developer's when Claude Code holds
that seat, else Claude Sonnet; any Claude model id) and a ceiling in
dollars ($25 to start from, $200 at most). The form shows what it may cost:
the median of the project's earlier analyses, else a rough range from the
model's list price.

It runs on the central runner, in a workflow of its own,
`.github/workflows/kairen-analysis.yml`, with the same scripts
(`KAIREN_MODE=analysis`), so the developer runner is left as it is:

1. **prepare** validates the dispatch, fetches the task from Kairen
   (`GET /api/runner/analysis`, with the dispatch's token): the question,
   what to cover, the conversation it comes from and the report to write;
   then packs the project's base branch as it is now.
2. **claude** runs Claude Code on that checkout, allowed to read only: the
   file tools, git's history (`log`, `show`, `diff`, `blame`) and
   sub-agents; edits, the web and other commands are refused, and the
   project's dependencies are not installed, so none of its code runs. It
   stops at 120 turns (or its kind's, for an extension's analysis), at the ceiling (`--max-budget-usd`, when the
   installed CLI takes it) or after 150 minutes. Its progress reaches
   `/api/runner/progress` as the exploration's, and the Exploration screen
   shows it: its plan, its sub-agents, its latest calls.
3. **report** posts the report, or why there is none, with what Claude Code
   spent, to `POST /api/runner/analysis`, whatever became of the run.

The report lands in the conversation (before a question still waiting for
its answer), and its cost on an Explorer run, on Costs. One analysis runs
at a time per exploration; Kairen gives up on one that has not reported
four hours after its launch. Billing is the project's **Claude Code
billing**, as for missions.

Setup: the workflow on the runner repository's default branch (merged with
Kairen's own repository), the secrets above, and Kairen's public address
(`KAIREN_PUBLIC_URL`): without it, or without the runner, the Explorer
proposes no analysis. Kairen checks the workflow and the secrets before
each launch.

| Job | Secrets it holds | Its token for the project repository |
| --- | --- | --- |
| prepare | App ID and key (or `KAIREN_GITHUB_TOKEN`) | Contents: read |
| claude | `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN` only | none |
| report | none | none |

#### QA opens the application

QA on Claude Code runs in the same workflow, reading the pull request only.
With **QA opens the application** on (project settings, Agent rules; off by
default), it also uses the application (workflow input `live`): the claude
job installs a browser, then the project's dependencies, and Claude Code
starts the project, goes through the acceptance criteria in the browser and
takes screenshots, which the report job posts to
`POST /api/runner/verdict/screenshots` before the verdict.

- **Cost**: up to 100 turns and $12, instead of 40 and $5, plus the minutes
  of the install. The mission's cost ceiling still applies.
- **What it needs**: QA seated on Claude Code, the central runner, and a
  Vercel Blob store for the screenshots (six at most per check). They are
  kept like a mission's attachments, at public but unguessable addresses,
  and deleted with the project.
- **Limits**: the machine has no secret, no database and no service of
  yours. An application that cannot start without them is not opened: QA
  judges the code and says why. That is never a finding.
- **What runs there**: the pull request's own code, beside the Claude
  credential and with no GitHub access, as in the developer runner.

No job can write to the project's repository. The dispatch's token, made
for each analysis and kept hashed, allows fetching that analysis's task,
reporting its progress and posting its report, and nothing once the
analysis has ended. The report is text Claude wrote after reading the
repository: Kairen shows it as Markdown and nothing else.

#### Mention mode (a workflow in each repository)

Kairen writes the mission on its issue and mentions `@claude`. The
repository needs the Claude Code GitHub Action listening to issue and PR
comments (`anthropics/claude-code-action`, triggered on `issue_comment`,
`issues`, `pull_request_review_comment`), with its Anthropic credentials as
repository secrets.

**Kairen sets the workflow up itself** (`github/developer-setup.ts`): when
a project is created, when its connection is tested, and before every
hand-over to Claude Code, it looks at the default branch's workflows.

- No workflow runs the action: Kairen commits `.github/workflows/claude.yml`
  (first line `# Managed by Kairen`) to the default branch — through a pull
  request it merges itself when the branch is protected.
- Its own workflow, from an older template: rewritten to the current one.
- A workflow of the repository's own: left as it is, and checked. One that
  ignores Kairen's bot (no `allowed_bots`) stops the hand-over with the line
  to add.
- The credential the workflow reads (`ANTHROPIC_API_KEY` or
  `CLAUDE_CODE_OAUTH_TOKEN`, a repository secret or an organization secret
  shared with it) is missing: the hand-over stops at once and the mission
  asks you, with the link to add it — instead of the Coordinator finding
  no sign of the agent much later. Kairen checks the secret, it does not
  create it.

**The guided setup** (`/projects/<slug>/setup`, opened by a new project and
linked from the project's settings, without a runner only) shows the four
things a repository needs, read from GitHub at each visit:

1. the workflow, which Kairen writes;
2. Anthropic's own GitHub App, [Claude](https://github.com/apps/claude),
   installed on the repository: the action pushes and opens the pull
   request with it. Kairen cannot see whether it is there;
3. the credential secret;
4. a check: Kairen starts the workflow's second job (`workflow_dispatch`),
   which looks for the secret, asks Anthropic whether it accepts the key,
   then runs Claude Code on Haiku for one short answer. It needs the
   app's **Actions: Read and write** permission. A failed check says which
   step to go back to. A repository's own workflow is not checked.

When the setup cannot be done (no Workflows permission, an unmerged setup
pull request, a missing secret), the Developer's run fails with the reason
and the mission asks you to retry once it is fixed. The rest of this
section describes what the workflow does, for a repository that keeps its
own.

The Developer's model is chosen in Kairen (Knowledge & settings → Models,
or the Agents screen). Kairen ends every comment it writes for the agent
with a line such as `Kairen-Model: claude-opus-5-5`; the workflow reads it
and passes it to `--model` (below). Without that line — no model chosen in
Kairen, or a workflow that does not read it — the workflow's own default
applies. The action has no effort setting, so the Developer has none in
Kairen either.

A `Kairen-Budget: 10` line comes with it: the most the run may spend, in
dollars, passed to `--max-budget-usd` (the runner's amounts, by the
mission's size; a marathon has none). A run stopped there keeps what it
pushed: Kairen opens the pull request from its branch when there is none
(on a second stop, it asks you), and validation says what is missing. When the run ends, Kairen's workflow
also posts what it cost on the thread ([Token usage and cost](#token-usage-and-cost)).

Kairen finds the pull request by, in order: the `Kairen-Mission: <id>` line
it asks for, the mission branch, `Closes #<issue>`, or a
`claude/issue-<n>-…` branch. Corrections are posted on the PR with a
mention, so the action pushes to the same branch.

Two settings of the action matter to Kairen:

- **It must open the pull request itself.** By default the action pushes a
  branch and only posts a "Create PR" link, and Kairen would wait forever.
  Allow `gh pr create` in `claude_args` (and say so in the repository's
  `CLAUDE.md`).
- **With the Kairen GitHub App, it must accept the bot's mentions**:
  `allowed_bots: "<app URL name>"`.

```yaml
# The model Kairen chose, from the comment that triggered the run; none keeps the action's default.
- name: Model chosen in Kairen
  id: kairen
  env:
    BODY: ${{ github.event.comment.body || github.event.review.body || github.event.issue.body }}
  run: |
    model=$(printf '%s\n' "$BODY" | sed -n 's/^Kairen-Model: \([A-Za-z0-9][A-Za-z0-9._:-]*\)[[:space:]]*$/\1/p' | tail -n 1)
    echo "model=$model" >> "$GITHUB_OUTPUT"
- uses: anthropics/claude-code-action@v1
  with:
    anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
    allowed_bots: "kairen-app"
    claude_args: |
      ${{ steps.kairen.outputs.model && format('--model {0}', steps.kairen.outputs.model) || '' }}
      --allowedTools "Bash(gh pr create:*),Bash(gh pr view:*),Bash(npm test:*),Bash(git merge:*),Bash(git fetch:*)"
```

The body goes through an environment variable, never straight into the
script, and only a plain model ID gets through the pattern. Anyone allowed
to trigger the action can write that line too, so it chooses the model and
nothing else.

[`acme/kairen-sandbox`](https://github.com/acme/kairen-sandbox)
has a complete workflow and `CLAUDE.md` to copy.

### Codex as the Developer

Same flow with `@codex`, for repositories connected to Codex cloud.

## Branch map (GitHub webhook)

The Dashboard and each project's overview draw the repositories' branches as
GitHub reports them. Set a secret, then add one webhook per repository (or
one on the organization):

```text
GITHUB_WEBHOOK_SECRET=…   # any long random string, the same as in GitHub
```

- Payload URL: `https://<your Kairen>/api/github/webhook`
- Content type: `application/json`; Secret: `GITHUB_WEBHOOK_SECRET`
- Events: Branch or tag creation, Branch or tag deletion, Pushes, Pull requests

Deliveries are verified with `X-Hub-Signature-256` and stored once per
delivery for every project connected to the repository. Without the secret
the endpoint answers 503 and the map shows only what missions know (their
branch's start, merge, conflict and questions).

## Vercel and database provisioning

Kairen can provision a project's hosting once the project has a GitHub
repository (`src/lib/control-plane/provisioning.ts`):

1. **Vercel project**: created in the team, linked to the repository
   (`owner/repo`), with the framework detected from the stack (Next.js,
   Remix, Astro, SvelteKit, Nuxt, Gatsby, Angular, Create React App, Vite,
   Vue; otherwise Vercel's "Other"). Vercel makes the repository's default
   branch the production branch; if the project deploys another branch, the
   step fails and asks you to change it in the Vercel project's Git settings.
2. **Database**: when the stack names Postgres (or Neon), a Neon project of
   the same name, through the Neon API.
3. **`DATABASE_URL`**: the database's connection string, as an encrypted
   Vercel environment variable on `production` and `preview`.
4. **URLs**: the production and latest preview URLs, read back from Vercel
   and recorded on the project. This step fails until the default branch has
   deployed once; retry it then.

```text
KAIREN_VERCEL_TOKEN=…     # a Vercel access token (Account settings → Tokens) scoped to the team
KAIREN_VERCEL_TEAM_ID=team_…   # the team's ID (Team settings → General); omit for a personal account
NEON_API_KEY=…            # a Neon API key (Account settings → API keys), for stacks with Postgres
```

| Variable | Meaning |
| --- | --- |
| `KAIREN_VERCEL_TOKEN` | Required. Without it provisioning reports *Vercel is not configured* and makes no network call. |
| `KAIREN_VERCEL_TEAM_ID` | The Vercel team the projects are created in, sent as `teamId` on every call. Without it, the token's personal account. |
| `NEON_API_KEY` | Creates the Neon database of a stack with Postgres. Without it, that project's database step fails with *Neon is not configured*; stacks without Postgres do not need it. |

- **Idempotent**: each step is recorded on the project (to do, done, or
  failed with the API's message). Running provisioning again skips the steps
  done and retries the others, and every creation first looks for what an
  earlier run made (the Vercel project and the Neon project by name, the
  `DATABASE_URL` variable by key and target), so nothing is created twice.
- **Secrets**: the token, the API key and the connection string are never
  logged nor recorded; any of them in an API's error message is replaced by
  `[redacted]` before the message is kept.

## Customers

The **Customers** tab of each project and the **Customers** page read each
application's customers route (`GET <url>/api/kairen/customers`, contract
v1, see [Customers](customers.md)). The deployment holds one token per
application:

```text
KAIREN_CUSTOMERS_TOKENS={"storefront":"<long random string>","backoffice":"<another one>"}
```

| Variable | Meaning |
| --- | --- |
| `KAIREN_CUSTOMERS_TOKENS` | A JSON object: connection name → the token the application's route takes (the value of the application's own `KAIREN_CUSTOMERS_TOKEN`), at least 16 characters, no spaces. Names use letters, digits, `.`, `_` and `-`, up to 64 characters. |

- Without it, the project settings say customers are not configured and every
  project shows *Not connected*; set but unusable (not JSON, a short token),
  the settings and the logs (`control.customers_misconfigured`) say what is
  wrong, never quoting a token.
- A project holds its application's URL (https; http only for `localhost`)
  and its connection's name in its settings (*Customers* card); the tokens
  stay in the environment. A failed read is logged as
  `control.customers_load_failed`.

## Mission attachments (Vercel Blob)

A mission request can carry files — a design direction, mockups,
screenshots, a PDF specification. They are stored in **Vercel Blob**:

```text
BLOB_READ_WRITE_TOKEN=…     # set by Vercel when a Blob store is connected to the project
```

Create a Blob store with **public** access in the Vercel dashboard (Storage →
Blob) and connect it to the project; Vercel adds the variable to every environment. For local
development, `vercel env pull` copies it. Without it the composer simply
shows no "Attach files" button.

- **What**: PNG, JPEG, GIF, WebP and PDF, up to 10 files of 25 MB per
  mission. SVG is refused (it can carry script).
- **How**: the browser uploads straight to Blob with a short-lived token
  signed by `POST /api/attachments` for a signed-in, allowed user only — the
  files never pass through a function. On submission the server re-reads
  each blob's metadata from the store before the mission keeps it.
- **Where they go**: the mission page shows them; the GitHub issue lists
  them under *Attached files* with images inline; the coding agent's
  instructions link them and ask it to open them first. Kairen's runner
  fetches them in its `prepare` job (Vercel Blob links only, at most 10 of
  25 MB) and hands them to Claude Code as local files it reads, since the
  `claude` job has no network tool. The Product Owner
  and Product Design agents see their names and types, not their content.
- **Visibility**: blobs are public (GitHub must render them and the coding
  agent must download them) behind an unguessable random suffix. Anyone with
  the link can open a file — including readers of the GitHub issue — so do
  not attach anything more confidential than the repository itself.
- Files removed from the composer before sending, or attached to a request
  that was never sent, stay in the store; delete them from the Blob browser
  if needed.

## Browser push notifications (Web Push)

The owner can turn on "Browser notifications" in the notification panel; each
new notification is then pushed to their browsers. Without the two VAPID keys
the toggle is disabled with an explanation and nothing is sent.

```bash
# npx web-push generate-vapid-keys
VAPID_PUBLIC_KEY=…
VAPID_PRIVATE_KEY=…
VAPID_SUBJECT=mailto:you@example.com   # optional; defaults to NEXT_PUBLIC_APP_URL / AUTH_URL
```

Subscriptions are stored per owner (`kairen_push_subscriptions`). One the push
service reports as gone (404/410) is deleted; any other send error is logged
and never interrupts an advance.

## Token usage and cost

Kairen shows what agents spend on each mission (the Mission screen's
**Cost** panel, and next to each mission in the lists), in total for each
project (the project overview), and across projects over the last 24
hours, 7 or 30 days: the dashboard's **Total AI cost**, **Model usage**,
**Cost trend** and **Top projects by cost**, each project card and agent,
and the **Costs** screen, which breaks it down by project, agent (role),
model, provider and mission and filters by each. Tokens and cost always
show together, and a period is compared with the one before it.

The Costs screen's **By round** table, and the Mission screen's **Cost by
round** once a mission has been sent back, split what missions spent by
role and development round: the **first build** (refinement, design, the
first implementation and its validation), then one round each time the pull
request went back to development — QA failed, review asked for changes, a
conflict with the base branch, or the pull request was closed unmerged.
Above the table, the share that went to those returns. Rounds are read from
each mission's status history (a move from testing, review or ready to merge
back to in progress), so missions that ran before the table existed have
them too. A run falls in the round in progress when it started, a developer
run reported from GitHub in the round in progress when its report came.
Runs of no mission (the Coordinator's passes, explorations, releases) are
left out of the table.

Every figure comes from one list of usage records
(`src/lib/control-plane/ai-usage.ts`): each agent run that called a model
and each developer run reported from GitHub, with its project, mission,
role, agent, provider, model, time, tokens and cost. Prices are applied in
one place (`usage.ts`) when a call is recorded; no screen computes a cost.
A developer run reported from GitHub is attributed to the project's
Developer seat.

- **Kairen's own agents** (Coordinator, Product Owner, Design, QA, Review,
  Release notes): every model call records its tokens on its agent run —
  input, output, cache reads and writes — and a cost estimated from list
  prices when the run is recorded. The Coordinator's passes belong to the
  project, not to a mission.
- **Veqi** (the Kairen chat, Veqi Focus, a voice call): each model call of
  an answer is stored as a model call record tagged `agent: "veqi"`, with
  the project of the turn, its tokens and its cost at the price of the model
  that served it. Each answer also logs `veqi.response_usage`: its input and output tokens and
  its cost. Costs does not show these records yet.
- **Claude Code as the Developer** runs on GitHub, in Kairen's runner. The
  runner's report on the issue or pull request — the delivery
  (`scripts/runner/deliver.sh`) or, when the run failed after Claude Code
  answered, the failure (`scripts/runner/failed.sh`) — ends with a hidden
  line holding Claude Code's own cost and tokens, which Kairen reads during
  its GitHub sync:

  ```text
  <!-- Kairen-Usage: {"costUsd":0.42,"model":"claude-opus-5-5","inputTokens":520,"outputTokens":940,"cacheReadTokens":150000,"cacheWriteTokens":20000} -->
  ```

  Projects need nothing for it. Kairen counts each comment once, and only
  comments from bots (the Kairen GitHub App), since anyone can comment on a
  public repository. A line without `costUsd` is priced from its tokens and
  model. Not counted: runs from before this line existed, runs stopped
  before Claude Code answered (its step's time limit, a crash: it leaves no
  result), and, in mention mode (`KAIREN_RUNNER_REPOSITORY=off`), runs of a
  project's own workflow unless it posts the same line, as the one Kairen
  writes does.

**Prices.** The Claude models Kairen offers are priced at Anthropic's list
prices per million tokens (Opus 5.5 $4 / $20, Sonnet 5 $2 / $10, Haiku 4.5
$1 / $5, input / output; cache reads at 0.1× the input price, cache writes
at 1.25×). OpenAI's text models are priced at OpenAI's list prices, checked
on the date `src/lib/control-plane/openai-prices.ts` gives. For each model
from GPT-6 back to GPT-4o and the o-series, it lists input, cached input,
the cache write where OpenAI bills one, and output. It also lists the rates
above 272K input tokens, which then price the whole call. Prices are
Standard tier: a call sent to Batch, Flex or Priority, or billed 10% more
for FedRAMP or regional processing, is estimated at the Standard price. The
`update-openai-prices` skill (`.claude/skills/`) refreshes the table,
starting from `npm run prices:openai`, which compares it with a public price
list. A model gets a price only when it is listed, is an alias of a listed
model, or is a dated snapshot of one: `o3-pro` never takes `o3`'s. Any other
model needs a price, else its tokens are counted and the cost reads "≥" with
the number of unpriced calls:

| Variable | Meaning |
| --- | --- |
| `KAIREN_MODEL_PRICING_JSON` | Prices by `provider:model` (a dated snapshot takes its model's price) or `provider:*`, e.g. `{"openai:gpt-5":{"inputPerMillionUsd":1.25,"outputPerMillionUsd":10,"cacheReadPerMillionUsd":0.125}}`. Overrides the built-in prices. |

The Explorer's web searches are billed by the provider on top of the tokens.
Kairen adds them to the cost of the call that ran them at $10 per 1,000,
Anthropic's list price, and uses the same figure for OpenAI, whose price
depends on the model; the pages a search reads count as input tokens.

A cost is frozen when it is recorded: changing a price applies to the calls
that follow. Costs are estimates from list prices, not your invoice.

## Behaviour

| Variable | Default | Meaning |
| --- | --- | --- |
| `KAIREN_SIMULATION_DELAY_MS` | `1200` | Pause per simulated agent call, so a demo shows work happening. |
| `KAIREN_EXPLORER_WEB_SEARCH` | `5` | Web searches the Explorer may run for one answer, from 0 to 20; `off` (or `0`) keeps it off the web. |
| `CRON_SECRET` | — | Secret the scheduled callers send as `Authorization: Bearer …`: Vercel Cron to `/api/cron/recommendations` (the cost analysis jobs, daily) and `/api/cron/advance` (below, every 10 minutes), both set in `vercel.json`, and any other scheduler to `/api/cron/advance`. Without it both endpoints answer 503: analyses whose background run was lost, and missions, wait for their project's next advance. |

Per-project rules (merge policy, parallel development, correction rounds)
and the model and effort of each role live on the project's Knowledge &
settings screen, not in the environment.

### Budgets

| Variable | Meaning |
| --- | --- |
| `KAIREN_MONTHLY_BUDGET_USD` | The most Kairen's own model calls may cost in a calendar month (UTC), at list prices. Past it, Kairen refuses them (`budget_exceeded`) until the next month or a higher value. |
| `KAIREN_PROJECT_MONTHLY_BUDGETS` | The same, per project: a JSON object keyed by slug or id, `"*"` for every project not named, e.g. `{"storefront":25,"*":10}`. |

### Veqi

Its model and its voice are chosen in **Veqi, Settings**. These set them for
the whole deployment:

| Variable | Meaning |
| --- | --- |
| `VEQI_MODEL` | The conversation model, for everyone: the choice is then hidden. A model id of Kairen's, e.g. `claude.haiku-5-5`. |
| `VEQI_MODEL_SIMPLE`, `VEQI_MODEL_BALANCED`, `VEQI_MODEL_COMPLEX` | The model behind each effort level, by the same ids. |
| `VEQI_DOCUMENT_MODEL` | The Claude model that reads attached PDFs and pictures, by Anthropic's id. |
| `KAIREN_VEQI_VOICE`, `KAIREN_VEQI_VOICE_MODEL` | The OpenAI voice and live model used while Veqi's settings name none. |
| `KAIREN_VEQI_VOICE_URL`, `KAIREN_ELEVENLABS_URL` | Another address for OpenAI's live sessions or ElevenLabs' API, for instance a regional one. |
| `ELEVENLABS_AGENT_ID` | An ElevenLabs agent of your own. By default, Kairen creates one and keeps it on Veqi's profile. |
| `VEQI_DATABASE_URL`, `VEQI_STORE` | Where Veqi keeps its conversations and memory: Kairen's database by default; `VEQI_STORE` forces `postgres` or `memory`. |

Dictation has its own page: [Voice dictation](../voice-dictation.md).

### SMS, WhatsApp and Telegram

Behind the beta feature of the same name ([below](#beta-features)).

| Variable | Meaning |
| --- | --- |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Your Twilio account. The token also proves that a call to Kairen's webhooks comes from Twilio. |
| `TWILIO_WHATSAPP_FROM` | Kairen's WhatsApp sender, `+14155238886`. Turns WhatsApp on. Webhook: `/api/channels/whatsapp`. |
| `TWILIO_SMS_FROM` | Kairen's SMS number: the fallback of an important notification. Needs WhatsApp too. |
| `TWILIO_WHATSAPP_WEBHOOK_URL` | The webhook's address as set in Twilio, only when a proxy changes it on the way. |
| `TELEGRAM_BOT_TOKEN` | Veqi's Telegram bot. `TELEGRAM_BOT_TOKEN_<NAME>` adds another. |
| `TELEGRAM_WEBHOOK_SECRET` | The `secret_token` given to `setWebhook`; by default, derived from the bot's token. `TELEGRAM_WEBHOOK_SECRET_<NAME>` for another bot. |

### Mac app

| Variable | Meaning |
| --- | --- |
| `KAIREN_DESKTOP_REPOSITORY` | The repository that builds the Mac app, owner/name. By default, the one Vercel deploys Kairen from. |
| `KAIREN_DESKTOP_REF` | The branch it is built from, `main` by default. |

## Scheduled advance (missions move while Kairen is closed)

Kairen advances a project when someone opens it, after a command, and when
its runner says a run is over (above). Everything else — CI finishing on a
pull request, the next mission starting, a merge under the `auto` policy, an
agent call retried after a rate limit — waits for one of those, so without a
schedule nothing moves at night.

`GET` or `POST /api/cron/advance`, with `Authorization: Bearer $CRON_SECRET`,
syncs and advances every active project that has a mission in flight (from
the inbox to merged; blocked missions wait on you). A project with nothing
in flight costs nothing but the one query that finds the others, so an idle
Kairen keeps the database idle. A call stops starting projects after four
minutes; the ones it skipped go first next time.

Vercel Cron calls it on the schedule of `vercel.json`. Every 10 minutes
(`*/10 * * * *`) needs the Pro plan: Hobby runs a cron at most once a day, and
refuses to deploy a more frequent schedule. Mind the database: each call on a project with work in
flight reads and syncs it, so a Neon compute that suspends when idle stays
awake while missions are in flight; with nothing in flight a call is one
query.

Without Vercel Cron (the Hobby plan, another host), any scheduler that can
send the header does the same job:

- **Kairen's own workflow** (`.github/workflows/kairen-advance.yml`, in the
  runner repository), every 30 minutes: set the repository variable
  `KAIREN_ADVANCE_URL` to `https://<kairen>/api/cron/advance` and the secret
  `KAIREN_CRON_SECRET` to Kairen's `CRON_SECRET`. It stays off until both are
  set. On a private repository each run bills a minute of Actions time,
  about 1,440 minutes a month, shared with the developer runs.
- **An external scheduler** (cron-job.org, a server's crontab): no Actions
  minutes.

**Agent retries.** An agent call that fails on something passing (a rate
limit, an overloaded provider, a server or network error) no longer blocks
its mission at once: it is tried again after 2, 10 and 30 minutes, on the
advances that follow, and only the fourth failure asks you. Those retries
need an advance to run, hence the schedule.

## Idea Lab: Telegram capture

`POST /api/idea-lab/telegram` is the Idea Lab bot's webhook: share an
Instagram reel or post to the bot, with a note if you like, and it is stored
in `idea_lab_inspirations` (status `received`, one row per link) and the bot
answers "received ✓". A message without an Instagram link gets a reply saying
what to send and stores nothing. Not behind the sign-in; without all three
variables the endpoint answers 503.

| Variable | Meaning |
| --- | --- |
| `IDEA_LAB_TELEGRAM_BOT_TOKEN` | The bot's token from @BotFather, used to reply. |
| `IDEA_LAB_TELEGRAM_WEBHOOK_SECRET` | The `secret_token` given to `setWebhook`; Telegram sends it in `X-Telegram-Bot-Api-Secret-Token`, and any other call answers 401. |
| `IDEA_LAB_TELEGRAM_OWNER_ID` | Your numeric Telegram user id: messages from anyone else are acknowledged (200) and ignored. |

Register the webhook once:
`https://api.telegram.org/bot<token>/setWebhook?url=https://<kairen>/api/idea-lab/telegram&secret_token=<secret>`.

## Idea Lab: analysis

`/api/cron/idea-lab` runs every 5 minutes (vercel.json) and, like the other
cron routes, needs `Authorization: Bearer $CRON_SECRET` (401 otherwise, 503
without `CRON_SECRET`). It takes the inspirations in status `received`, and
the `failed` ones tried fewer than 3 times, oldest first, at most 10 per run
and each at most once per run. For each it reads the caption and author from
the post's public page (its Open Graph tags; no Instagram account or cookie
is stored or used), downloads the video when the page exposes it and
transcribes it with the dictation's service (`OPENAI_API_KEY`,
`KAIREN_SPEECH_MODEL`), then runs the Analyst, whose answer is stored in
`idea_lab_analyses`:

- with a transcript, the inspiration ends `analyzed`;
- without one (no video, download or transcription failed, no OpenAI key),
  the Analyst works from the caption and the note, the analysis is marked
  `uncertain` and the inspiration ends `partial`;
- when the Analyst or the database fails, it ends `failed`, `attempts` goes
  up by one and `last_error` keeps the error; after 3 failures it is no
  longer picked.

| Variable | Meaning |
| --- | --- |
| `IDEA_LAB_ANALYST_MODEL` | Optional: the configured model id the Analyst runs on (for example `claude.haiku-4-5`). By default, Claude Haiku 4.5 or GPT-6 Luna, whichever the API keys allow, else the first configured model. Without any model the route answers 503. |
| `IDEA_LAB_KEY_FRAMES_MODEL` | Optional: the model that reads the text shown in a video's images. By default, the Analyst's. |
| `IDEA_LAB_PREFERENCE_MODEL` | Optional: the model that learns from your decisions. By default, chosen like the Analyst's. |
| `IDEA_LAB_STRATEGIST_MODEL` | Optional: the model of the weekly synthesis. By default, the most capable one the API keys allow. |
| `IDEA_LAB_LAUNCHER_MODEL` | Optional: the model that turns a concept into a project. By default, chosen like the Strategist's. |
| `IDEA_LAB_EMBEDDING_MODEL` | Optional: OpenAI's model behind the library's search, `text-embedding-3-small` by default. |

The Analyst's themes come from `IDEA_LAB_THEMES` in
`src/lib/idea-lab/analyst.ts`: add one there to extend the list.

## Creating missions over HTTP

`POST /api/missions` submits a request from outside the app (a script, an
agent session) exactly as the "What do you want to work on?" composer does:
the mission lands in the inbox with the same title, type and priority
classification, the project advances right after the response, and the
Product Owner specifies it as usual. It stays shut (503) until both variables
are set:

| Variable | Meaning |
| --- | --- |
| `KAIREN_API_TOKEN` | Secret the caller sends as `Authorization: Bearer …`; a wrong one is 401. Generate a long random value (`openssl rand -hex 32`). |
| `KAIREN_API_OWNER_ID` | The owner the token acts as, the `owner_id` of your projects (`google_<sub>` for a Google sign-in). Missions are created for this owner, and a project of anyone else's is 404. |

```bash
curl -X POST "https://<kairen>/api/missions" \
  -H "Authorization: Bearer $KAIREN_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"project":"kairen","request":"Fix …","mode":"guided"}'
```

`mode` is the composer's mode picker: `autopilot` (the agents take it all the
way), `pair` (you build it from its GitHub issue) or `guided` (no track: Kairen
asks you as it goes). Without it the project's default track applies. The
answer is 201 with `mission` (`number`, `title`, `status`, `mode`) and `href`,
its page; 200 with `kind: "release"` when the text was a release request (a
short command such as "prepare the next release" or "ship it": one sentence on
one line, at most 120 characters), routed to the Release Manager as in the
composer; 400 a malformed body or a
request the project refuses (an archived project…). Attachments are not
accepted over HTTP.

## Kairen in Claude

Kairen is also a connector (a remote MCP server): from a conversation with
Claude, a person lists their projects, creates missions, starts explorations,
keeps ideas and answers the agents' questions. Its address is
`https://<kairen>/api/mcp`; Settings, Connected apps (`/settings/apps`) shows
it with the steps. Nothing is configured: it needs `AUTH_SECRET`, which signs
people in already, and works with shared and with separate accounts.

- **Signing in.** Claude opens `/connect/authorize`, where the person, signed
  in to Kairen as usual, allows it. Each person has their own connection, seen
  and disconnected in Settings, Connected apps. It ends by itself after 60
  days without use, and stops at the next call when the person is no longer
  admitted to this Kairen (`KAIREN_ALLOWED_EMAILS`, or removed in People).
- **What it cannot do.** Merge, release, accept work the checks refused, raise
  a cost limit, cancel, delete, change settings, or read a key: those stay on
  Kairen's screens. A mission it creates follows its project's own rules, so on
  an Autopilot project it may still merge and be released by itself.
- **Who pays.** The conversation runs on the person's Claude plan; missions and
  explorations run on Kairen's AI connection, as from the composer.
- **Which apps.** Claude (web, desktop, mobile) and programs on the person's
  computer such as Claude Code
  (`claude mcp add --transport http kairen https://<kairen>/api/mcp`). No other
  site can register: see `allowedRedirect` in `src/lib/connector/oauth.ts`.
- **What is stored.** One row for each connection in `kairen_app_connections`,
  its tokens hashed. Changing `AUTH_SECRET` makes every app register again.

Claude's servers must reach the address: a Kairen on `localhost` works with
Claude Code only, and so does a preview deployment behind Vercel's protection.

## Creating projects over HTTP

`POST /api/projects` creates a project as the "New project" form does (it
joins your team, reads the repository's default branch, prepares the
Developer), with the same `KAIREN_API_TOKEN` and `KAIREN_API_OWNER_ID` as
`/api/missions`: shut (503) without both, 401 a wrong token.

```bash
curl -X POST "https://<kairen>/api/projects" \
  -H "Authorization: Bearer $KAIREN_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Snapnotes","description":"Screenshots to notes","brief":"…","repository":"acme/snapnotes","techStack":["Next.js","Postgres"]}'
```

Only `name` is required; the other fields are the form's: `slug` (derived
from the name otherwise), `description`, `brief`, `knowledge`, `repository`
(`owner/name` or a github.com URL), `defaultBranch`, `previewUrl`,
`productionUrl`, `techStack` (comma-separated or an array of strings) and
`currentVersion`. The answer is 201 with `project` (`id`, `slug`, `name`,
`status`, `repository`, `defaultBranch`) and `href`, its page; 400 a malformed
body or a field the form would refuse, with `field` naming it (a slug already
taken is `slug`).

`GET /api/projects` lists your projects (`slug`, `name`, `status`,
`repository`, `href`, and what the extensions add): the slugs `/api/missions` takes
as `project`.

An agent session that reaches Kairen through a proxy allow-list (Claude Code
on the web) needs `/api/projects` added next to `/api/missions`.

## Beta features

These work but are less tested than the rest. Each follows its flag's file in
`feature-flags/`; the environment variable wins over it (`true` or `false`),
and a file holding `"beta": true` puts a **Beta** badge on the feature's
screens. A file may hold one value for `production` and one for `qa`:
`KAIREN_ENVIRONMENT` says which this deployment is. By default, a Vercel
production deployment is `production` and anything else is `qa`.

| Feature | Variable | While it is off |
| --- | --- | --- |
| SaaS launch: legal entities, Stripe preferences, and the missions that make a prototype sellable | `FEATURE_FLAG_SAAS_LAUNCH` | No SaaS launch card on a project; no agency name, legal entity, Stripe account nor defaults on `/agency` |
| Idea Lab | `FEATURE_FLAG_IDEA_LAB` | No sidebar entry; its screens and its Telegram webhook answer 404; its scheduled jobs do nothing and answer `disabled` |
| Marathon: one long build by a single model | `FEATURE_FLAG_MARATHON` | No marathon brief in an exploration; **Launch the project** opens the MVP in an exploration, to build as a mission or a plan |
| WhatsApp, SMS and Telegram notifications | `FEATURE_FLAG_REN_MULTI_CHANNEL` | No Communication settings; Kairen sends nothing on these channels. Veqi still answers a Telegram account linked earlier; linking a new one needs the number saved in Communication settings |

Kairen HQ (`/office`), the 3D office of your agents, is in beta too. It has no
flag: it only shows what the other screens already say, and changes nothing.

What was saved while a feature was on is kept, and shows again once it is back
on. Veqi's chat and its voice in the browser are not in beta.

## What the providers billed

The **Spend** page (`/costs/spend`) reads each provider's own bill with a
read-only key. An account without its key is listed as not set; the rest of
the page works.

| Variable | Where the key comes from |
| --- | --- |
| `ANTHROPIC_ADMIN_KEY`, `ANTHROPIC_ADMIN_KEY_PERSONAL` | An Admin API key of an Anthropic organization (the second for another organization). The Admin API does not exist for an individual account. |
| `OPENAI_ADMIN_KEY` | An OpenAI admin key, or a key with the scope `api.usage.read`. |
| `ELEVENLABS_API_KEY` | The key Kairen's voice uses: it also reads the subscription's characters. |

| Variable | Meaning |
| --- | --- |
| `KAIREN_SPEND_SOURCES` | Replaces the accounts above: a JSON array of `{"label":"…","provider":"anthropic","keyEnv":"NAME_OF_THE_VARIABLE"}` (`anthropic`, `openai` or `elevenlabs`). |
| `KAIREN_APP_MONTHLY_BUDGETS` | The budget shown next to each application, in USD: a JSON object keyed by its name, `"total"` for all of them. It stops nothing. |
| `KAIREN_SPEND_VIEWERS` | The e-mail addresses that may open the page, separated by commas. Empty: everyone who can sign in. |
| `KAIREN_SERVICE_PRICES` | Unit prices of what is not billed by the token, e.g. `{"elevenlabs:conversational_ai:sessions":0.08}`. |

The page groups amounts by name: give an application the same name as an
Anthropic workspace and as an OpenAI project.

## Local development

```bash
npm install
# put the variables above in .env.local (git-ignored)
npm run dev
```

Google OAuth needs `http://localhost:3000/api/auth/callback/google` as a
redirect URI on the OAuth client. Without a database URL the data lives in
`.kairen/control.json`.

## Tests

```bash
npm test                              # every unit test, what CI runs
bash scripts/test-control-plane.sh    # control plane only, faster
```
