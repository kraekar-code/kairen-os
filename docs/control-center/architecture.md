# Kairen control center — architecture

This document is the design of the Kairen rebuild: Kairen as the control plane
that lets one person run an AI engineering team across several software
projects. It covers the first-delivery expectations of the MVP brief:

- **A.** [Repository assessment](#a-repository-assessment)
- **B.** [Target architecture](#b-target-architecture)
- **C.** [Domain model](#c-domain-model)
- **D.** [Agent architecture](#d-agent-architecture)
- **E.** [Mission state machine](#e-mission-state-machine)
- **F.** [UX structure](#f-ux-structure)

Configuration (environment, GitHub token, coding-agent setup):
[configuration.md](configuration.md).

The relationship it is built around:

```text
Kairen     = control plane      (what should happen, in what order, who does it, what is blocked)
GitHub     = source of truth    (issues, branches, pull requests, CI, releases)
AI agents  = execution layer    (replaceable providers that fill roles)
```

---

## A. Repository assessment

### What exists

Until this rebuild the repository shipped one product, the **Deep Thinking
Council**: a multi-model deliberation tool (≈36k lines, 444 tests) where a Lead
agent interviews the user, plans an inquiry, staffs expert missions on several
model families and synthesizes a decision package. Around it the repository
built solid, product-independent infrastructure.

| Area | Files | Verdict |
| --- | --- | --- |
| Next.js 16 app router, Tailwind 4 design tokens | `src/app`, `globals.css` | **Reuse.** Tokens (navy, accent, success/warning) already fit a calm engineering UI. |
| Google sign-in with an email allowlist (Auth.js v5) | `src/auth.ts`, `src/lib/auth/*`, `src/proxy.ts` | **Reuse**, widen the protected routes and the callback sanitizer beyond `/council`. |
| Driver-agnostic SQL boundary: Neon in production, PGlite in tests | `council/sql.ts`, `neon-sql.ts`, `pglite-support.ts` | **Reuse as is.** The new store runs the same pattern. |
| Model gateway: OpenAI + Anthropic adapters, structured output, streaming, retries, registry from `COUNCIL_MODELS_JSON` | `council/providers.ts`, `provider-config.ts` | **Reuse** for every language-model agent. Extract into `src/lib/models/` in a later phase (it still lives under `council/`). |
| Structured JSON logger | `council/logger.ts` | **Reuse.** |
| Multilingual live dictation (`VoiceTextarea`) | `src/components/speech`, `src/lib/speech`, `/api/speech/*` | **Reuse** for "What do you want to work on?" — speech-to-text is a brief requirement and it already exists. |
| CI (lint, tests, build) and the `node:test` harness | `.github/workflows/ci.yml`, `tsconfig.test.json` | **Reuse**, include the new modules. |
| Marketing landing page (hero, testimonials, "trusted by", mountain backdrop) | `src/app/page.tsx`, `src/components/{Hero,…}.tsx` | **Remove.** A single-user product needs a login and a dashboard, not a sales page, and the brief rules out decorative UI. |
| Deep Thinking Council workflow, V1 and V2 | `src/lib/council/**` (minus the infrastructure above), `/council`, `/api/council/*` | **Keep, isolated, out of the navigation.** It is a working, deployed feature with open roadmap issues; deleting 30k lines is a product decision, not a side effect of this rebuild. Two sensible futures: retire it, or turn it into the tool the Product Owner uses when an architecture decision has real alternatives. |

### What does not exist

Nothing in the repository models projects, missions, agents as roles,
GitHub, merges or releases. The control center is new code; the reuse is in
the infrastructure underneath it.

### Obsolete architecture to avoid carrying over

- **Council concepts do not map onto missions.** A council session is a
  one-shot deliberation with phases; a mission is a long-lived work item that
  waits on external systems (CI, a coding agent, a human) for hours. The
  mission engine is therefore a persisted state machine advanced by events
  and polling, not a phase pipeline run inside one request.
- **Roles hard-wired to models.** The council plans "one model per family".
  The control center separates the *role* (Developer) from the *agent*
  (Claude Code) and the *model* (a Claude model) — see [D](#d-agent-architecture).

---

## B. Target architecture

```text
┌──────────────────────────── Browser ─────────────────────────────┐
│ Server-rendered screens · Server Actions · VoiceTextarea (speech) │
│ AutoRefresh while agents are working                              │
└───────────────────────────────┬───────────────────────────────────┘
                                │  (Auth.js session, allowlist)
┌───────────────────────────────▼───────────────────────────────────┐
│ Next.js app  (src/app/(app)/…)                                    │
│   pages = read models         actions.ts = commands               │
└───────────────────────────────┬───────────────────────────────────┘
                                │
┌───────────────────────────────▼───────────────────────────────────┐
│ Control plane  (src/lib/control-plane)                            │
│                                                                   │
│  ControlService   ownership checks, commands, read models         │
│        │                                                          │
│  Orchestrator     advances missions one step at a time            │
│        │  ├─ domain/   pure rules: state machine, scheduling,     │
│        │  │            conflicts, merge planner, releases         │
│        │  ├─ agents/   role contracts → provider implementations  │
│        │  └─ github/   GitHubPort (REST client or simulation)     │
│        │                                                          │
│  ControlStore     Postgres (Neon) · file (local dev) · memory     │
└──────────┬──────────────────────────┬─────────────────────────────┘
           │                          │
   ┌───────▼────────┐        ┌────────▼─────────┐     ┌──────────────┐
   │ Model gateway  │        │ GitHub REST API  │◄────┤ Coding agents │
   │ Anthropic ·    │        │ issues · PRs ·   │     │ Claude Code / │
   │ OpenAI         │        │ checks · merges  │     │ Codex (GitHub │
   └────────────────┘        │ releases         │     │ integrations) │
                             └──────────────────┘     └──────────────┘
```

### Frontend

Server Components render every screen from read models; mutations are Server
Actions that re-check the session and ownership (render-time gating is not a
security boundary). No client-side data layer: the only client components are
the mission composer (speech-enabled), forms that need pending state, and an
`AutoRefresh` that calls `router.refresh()` every few seconds while an agent
run is active on the screen — orchestration stays visible without websockets.

### Backend and orchestration

The control plane is a library with no Next.js dependency, so it is unit- and
end-to-end-testable under `node:test`, exactly like the council.

Work is advanced by **one idempotent function**, `advanceMission`, which
looks at a mission's status and performs at most one transition per step
(running the agent that transition needs). It is invoked:

1. right after a command (`after()` in the Server Action: a new request is
   refined while the user is already looking at it);
2. when a project screen is opened (throttled GitHub sync, then advance every
   active mission);
3. by the "Sync" button;
4. by the scheduled advance (`/api/cron/advance`, secret-protected: every
   active project with work in flight, from Vercel Cron or any scheduler);
5. when Kairen's runner says a run is over (`/api/runner/done`);
6. *(later)* by GitHub webhooks.

Because a mission can wait for hours (a coding agent, CI, a human), nothing
holds a process open. Concurrency safety comes from **optimistic
concurrency**: every mission update carries the version it was read at, and a
losing writer reloads instead of overwriting. The mission's `activeRun` field
works as a lease so two invocations never run the same agent twice.

### Database

Postgres through the existing `SqlClient` boundary; one table per aggregate
with the indexed columns queries need and the document as JSONB (the council's
proven pattern). Local development without a database uses a JSON file under
`.kairen/`; tests run the Postgres store on PGlite.

### GitHub integration boundaries

Kairen **reads and writes GitHub through one port** (`GitHubPort`) and keeps
only orchestration state of its own.

| Kairen does on GitHub | When |
| --- | --- |
| Read repository metadata, top-level tree | Project creation, refinement context |
| List open issues and pull requests | Duplicate check before refinement and before development |
| Create / update the mission's issue (spec + acceptance criteria) | Mission becomes Ready — the durable requirement lives on GitHub |
| Comment on the issue to dispatch a coding agent (`@claude …`, `@codex …`), or post the instructions and dispatch Kairen's runner workflow (in the runner repository) | Development starts or corrections are requested |
| Read a PR: files, mergeability, "behind" state, check runs, diff | Sync, QA, review, merge planning |
| Comment the QA / review verdict on the PR | After each validation, so the reasoning is on GitHub |
| Update a PR branch from base, merge a PR (squash) | Merge queue execution |
| Create a tag + GitHub release with the notes | Production release approval |

| Kairen does **not** | Why |
| --- | --- |
| Clone repositories or run code | Coding agents own execution (their own sandboxes / Actions runners). |
| Mirror issues, commits or diffs into its database | GitHub stays the source of truth; Kairen stores references (numbers, URLs, file lists, verdicts). |
| Replace CI | CI result is an input to QA and to the merge planner. |
| Deploy | Vercel deploys from `main`; the release step records and tags what shipped. |

Authentication to GitHub is the Kairen GitHub App (an installation token
per repository, renewed before it expires; Kairen acts as `<app>[bot]`) or a
fine-grained personal access token (`KAIREN_GITHUB_TOKEN`), both scoped to
issues, pull requests, contents, checks and statuses
(`github/credentials.ts`). Webhooks are not used: Kairen syncs by polling.
A project whose repository is not reachable keeps working in *simulation*
mode, clearly labelled.

### Agent execution

See [D](#d-agent-architecture). In short: language-model roles call the
existing model gateway; the Developer role dispatches work to a coding agent
that already integrates with GitHub (Claude Code GitHub Action, Codex) and
Kairen then observes the resulting branch and PR; the Merge Agent is
deterministic rules plus GitHub operations.

---

## C. Domain model

The brief's candidate list, and what the MVP keeps:

| Candidate | MVP | Where it lives |
| --- | --- | --- |
| User | Derived from the Google session (`google_<id>`), no table | `ownerId` on projects |
| Project | ✅ entity | `projects` |
| ProjectKnowledge | Fields of Project (`brief`, `knowledge`) | `projects` |
| AgentDefinition | Code catalog, availability from environment | `agents/catalog.ts` |
| ProjectAgent | `Project.team[]` = role → agent + model | `projects` |
| Mission | ✅ entity (aggregate root of the work) | `missions` |
| MissionDependency | `Mission.dependsOn[]` (mission ids) | `missions` |
| AgentRun | ✅ entity — what an agent did, for how long, with what outcome | `agent_runs` |
| WorkAssignment | `Mission.activeRun` + the AgentRun | `missions`, `agent_runs` |
| GitHubIssue / Branch / PullRequest | References on the mission (`issue`, `branch`, `pullRequest`) | `missions` |
| Review | `Mission.qa`, `Mission.review` (latest verdicts); history in activity | `missions` |
| MergePlan | **Computed**, never stored — always from current PR state | `domain/merge-planner.ts` |
| Release / ReleaseItem | ✅ Release with `missionIds[]` | `releases` |
| Environment | Fields of Project (`environments.preview`, `.production`) | `projects` |
| Activity | ✅ append-only feed | `activities` |
| HumanDecision | ✅ entity — the "Needs your attention" items | `decisions` |
| AgencyProfile | ✅ one per workspace (today: one per account) — legal entities, Stripe accounts, SaaS defaults | `agency_profiles` |

```text
Project 1──* Mission *──* Mission          (dependsOn)
   │           │ 1
   │           ├──* AgentRun
   │           ├──* Activity
   │           └──* Decision
   ├──* Release *──* Mission               (missionIds)
   └── team: Role → AgentDefinition + model
```

### Project

`id, ownerId, slug, name, description, brief, knowledge, repository {owner,
name, defaultBranch}, environments {preview, production}, techStack[],
status (active | paused | archived), team[], settings {mergePolicy (manual |
auto), maxParallelDevelopment, maxCorrectionRounds}, currentVersion,
lastSyncedAt, version`

### Agency profile and SaaS launch settings

Each Kairen account is an agency: `AgencyProfile` (`domain/agency.ts`,
table `kairen_agency_profiles`) holds its legal entities, its Stripe accounts
(the public `acct_…` id and preferences only, never a key) and the defaults
every project's SaaS launch starts from (entity, Stripe account, sign-in and
email providers, sender address, terms and privacy templates). Pricing
plans are each app's own and set on the project only. It is keyed by `workspace_id`, which is the account's `ownerId`
for now (`workspaceIdOf`): a future team mode shares one workspace between
several accounts without moving the profile.

A project inherits each default and may set its own value
(`Project.saasOverrides`, stored in the project's JSON). `resolveSaasSettings`
gives every setting's value and its source (project, agency, unset), and
flags a choice of an entity or account deleted since. A setting the project
leaves empty follows the agency's later changes.

"Get SaaS ready" (`domain/saas-launch.ts`, flag `saas-launch`) freezes the
resolved settings into `Project.saasLaunch` (the entity and Stripe account
written out, the agency revision) and creates eight missions in order —
multi-user data, legal pages, transactional emails, sign-up and sign-in,
Stripe billing, admin back office, pricing and onboarding, hardening — each
`dependsOn` the steps it builds on. Each request carries the frozen settings,
so a later agency change does not reach missions already at work: the
settings card lists what changed since. A claim on the launch lets one click
create the missions; a click after a creation stopped half-way creates the
rest. Kairen provisions nothing outside the repository: the billing mission
commits the plans and an idempotent `stripe:sync` script that reads the
Stripe key from the environment, which the owner fills in through Vercel's
Stripe integration.

### Mission

`id, projectId, number (per project), title, request (verbatim), type
(feature | bug | improvement | design | chore), priority (urgent | high |
normal | low), status, spec {summary, acceptanceCriteria[], impactedAreas[],
designRequired, designNotes, strategy, outOfScope[]}, dependsOn[], waiting
{reason, message}, blocker {kind, message, resumeStatus, decisionId}, issue,
branch, pullRequest {number, url, branch, headSha, state, mergeable, behind,
checks, files[], simulated}, qa, review, corrections, releaseId, activeRun,
history[] {from, to, at, reason}, version`

`impactedAreas` are repository paths or path prefixes (`src/app/auth/`). They
are what conflict prevention compares **before** development starts; once a
PR exists its real file list replaces the prediction. The Product Owner names
files, cited from a file-level layout (`refinementLayout`, at most 400
entries, files and directories together, and 6 levels deep; past that,
directories are listed without their files); a directory only where a new file
goes, never for existing files the layout does not list. The developer's brief lists them as the
files to start from.

### AgentRun

`id, projectId, missionId, role, agentId, model, status (running | succeeded
| failed | dispatched), activity ("Refining requirements"), summary, error,
externalUrl, startedAt, finishedAt`

### Decision (Needs your attention)

`id, projectId, missionId?, releaseId?, kind (clarification | duplicate | split |
architecture | correction_limit | agent_failure | pull_request_closed |
release_approval), question, context,
options[] {id, label}, allowFreeText, status (open | resolved), answer,
createdAt, resolvedAt`

### Release

`id, projectId, version, status (planned | ready | released), missionIds[],
notes, createdAt, readyAt, approvedBy, releasedAt, githubUrl`

### Activity

`id, projectId, missionId?, missionNumber?, actor (a role, kairen, human,
github), message, tone (info | progress | success | warning | attention), at`

### Exploration

A conversation with the Explorer about the project before anything is built
(`explorations.ts`): numbered per project apart from missions, `open`, then
`converted` into a mission or `archived`. It never dispatches work. Each answer
is two or three model calls — a plan (up to 12 files from the repository tree,
and what to look up on the web, if anything), the web research when the plan
asks for it (the provider's own search tool, up to 5 searches by default, run
while Kairen reads the files: 80k characters a file, 400k and 30 files in
all, the files the human's message names first, a path cut from the left
such as `domain/types.ts` included when it ends one file only), then the
answer on what was read, naming the files and web pages it rests on — and holds the
conversation through `pending`, a lease like a mission's `activeRun`. A web
search that fails (the organization turned it off, a model without the tool)
does not fail the answer: the Explorer says it could not check the web.

When the human asks what a screen would look like (a design, a mockup, a
wireframe) and the project's Product Design seat can draw, the plan also
briefs the screen to draw and picks the files that give the product its look
(stylesheet, design tokens, UI components). After the answer, **Product
Design** draws the mockup in a run of its own, on its own model: one
self-contained HTML page (markup and CSS, no script) for a chosen viewport,
from the brief, the answer and the files the answer rests on, kept on the
message (`ExplorationMessage.mockups`, `domain/mockups.ts`: one per answer,
80k characters at most). The next mockup starts from the previous one, so the
human iterates by asking. Kairen never renders that HTML in its own pages:
each mockup is served on its own URL
(`/projects/{slug}/explore/{n}/mockups/{id}`) under a sandboxing
Content-Security-Policy — no script, no request, no origin — and shown in a
sandboxed frame, scaled to the column. A drawing that fails leaves the
answer, which says so. When the exploration becomes a mission, the draft
describes the agreed screen in words: the Product Owner and the developer do
not see the mockup.

When a question deserves more than an answer, the Explorer proposes a
**deep analysis** under it (`ExplorationMessage.proposal`, `analyses.ts`),
and the human launches it, or one of their own, with a model and a ceiling
in dollars. Kairen's runner runs it (`kairen-analysis.yml`): Claude Code
reads the whole repository, read-only, with sub-agents, fetching its task
from Kairen and posting its report back (`/api/runner/analysis`). The
exploration holds the analysis while it runs (`Exploration.analysis`, one at
a time), shows Claude Code's progress, and the report lands in the
conversation as a message of its own; its cost is an Explorer run.

Going ahead is the human's call: the Explorer drafts the mission, the human
edits it, and `convert` hands it to the ordinary intake, so the Product Owner
still refines it; the mission keeps a link back (`Mission.exploration`).

---

## D. Agent architecture

Three independent axes:

```text
Role         what must be done — a contract with typed input and output
             coordinator · product_owner · product_design · developer · qa · code_review · merge · release_manager · explorer
Agent        who does it — an AgentDefinition in the catalog (provider + capabilities)
             Claude (Anthropic API) · OpenAI API · Claude Code (GitHub) · Codex (GitHub) · Kairen rules · Simulation
Model        with what — chosen per project and role, from what the agent supports
             e.g. anthropic.opus from COUNCIL_MODELS_JSON, a built-in Claude model, or the
             model ID Claude Code is started on — plus an effort for models that take one
```

A project's **team** is a list of assignments `{ role, agentId, model, effort }`.
Changing the Developer from Claude Code to Codex is one select on the Agents
screen; no workflow code changes.

### Role contracts (`agents/contracts.ts`)

| Role | Input | Output |
| --- | --- | --- |
| Coordinator | the merge queue (with the rules' own order, reasons and bounded diffs), held PRs, in-flight missions, the release being prepared | merge order with a rationale per PR, merge warnings, release plan: version bump, missions to wait for, cut now or when idle, risks, post-release checklist, rollback |
| Product Owner | project brief + knowledge, request, prior answers, other missions, open GitHub issues/PRs, repository tree | title, type, priority, spec, acceptance criteria, impacted areas, dependencies (mission numbers), possible duplicate, questions that *materially* change the product, size (small / medium / large), a proposed split into 2–5 missions |
| Product Design | spec, brief, the repository's design skills (`.claude/skills/*design*`, `*ui*`, `*ux*`); in an exploration, the Explorer's brief and answer, the files the answer rests on, the previous mockup | user flow, UI requirements, design notes; a mockup of a screen (a self-contained HTML page) |
| Developer | spec, issue, branch hint, correction feedback | a **dispatch**: either completed with a PR (simulation) or handed to an external agent whose PR Kairen will observe |
| QA | spec, acceptance criteria, PR diff, CI status, the last round's corrections | pass / fail, blocking findings, notes |
| Code Review | spec, PR diff, the last round's corrections | approve / changes requested, blocking findings, notes, *major concern* flag |
| Merge | every PR waiting for integration, dependencies, file overlaps, CI, mergeability, the Coordinator's preferred order | ordered merge plan with reasons (deterministic); conflicts sent back to the Developer |
| Release Manager | release + its missions | readiness, blockers, release notes |
| Explorer | brief + knowledge, the conversation so far (earlier mockups included), other missions, repository tree; the files it chose, read by Kairen, and what a web search found when it asked for one | an advisory answer (feasibility, options, what they touch, size) with the files and web pages it rests on, and a brief for Product Design when the human asked what a screen would look like; on request, a mission draft (title, request, acceptance criteria, areas, out of scope) |

### Providers

| Agent | Kind | Roles | How it runs |
| --- | --- | --- | --- |
| Claude (Anthropic API) | language model | coordinator, PO, design, QA, review, release notes | Model gateway, structured JSON output |
| OpenAI API | language model | coordinator, PO, design, QA, review, release notes | Model gateway, structured JSON output |
| Claude Code (GitHub) | coding agent | developer | Issue comment `@claude` → Claude Code GitHub Action opens the PR |
| Codex (GitHub) | coding agent | developer | Issue comment `@codex` → Codex cloud opens the PR |
| Kairen rules | rules | coordinator (rules only), merge, release manager | Deterministic planner, template notes |
| Simulation | simulation | every role | Deterministic, no external calls; for demos, local work and tests |

Availability is computed, not assumed: a language-model agent needs its API
key and at least one registered model; a GitHub coding agent needs a
reachable repository. An unavailable assignment is shown on the Agents screen
and the orchestrator refuses to run it rather than silently substituting.

**Independence.** The default team puts QA and Code Review on a different
provider (or at least a different model) from the Developer and the Product
Owner when more than one is configured, and the Agents screen warns when the
reviewer and the developer are the same agent and model.

### The Coordinator

The Coordinator is the project-level agent: missions each have their own
roles, the Coordinator looks across them. It decides the **merge sequence**
and the **release plan**, and re-plans whenever the state it depends on
changes — a PR joins or leaves the queue (validated, merged, sent back for a
conflict), a mission starts or ends, the release changes. One pass is one
model call; the orchestrator records the state it was made for (a signature),
so an unchanged project costs nothing, and a lease on the project stops two
invocations from paying for the same pass.

It decides **within** Kairen's rules, never over them. Its merge order is a
preference the planner applies only among PRs that are already safe to merge
(green CI, no conflict, not a draft), and only in dependency order; the
update-then-merge rule still revalidates a PR whose files changed underneath
it. Its release plan names the version (major / minor / patch from what
ships), the unmerged missions the release waits for (they are planned into
it), whether the release may be proposed as soon as those are merged or only
once nothing else is in flight, the production risks, what to verify after
release and how to roll back. Merged code always ships with the next release
— it is on the base branch — and production still needs the human's approval,
which now shows the plan.

When the Coordinator is Kairen's rules (no model), or its model call fails,
the rules decide as before: the planner's own order, a release proposed when
nothing is in flight. A failure is reported once in the activity feed and
never blocks a mission; *Re-plan now* on the merge queue retries. Projects
created before the role existed get the default seat (Claude, else OpenAI,
else the rules) until the team is saved.

### Why the Developer dispatches instead of coding

Kairen runs on serverless functions; it cannot host a coding sandbox and it
should not try. Claude Code and Codex already run on GitHub with their own
sandboxes, and they already produce what Kairen needs — a branch and a pull
request. Kairen writes a precise instruction (spec, acceptance criteria,
scope limits, the mission marker `Kairen-Mission: <id>`) on the mission's
issue and then **observes GitHub**: a PR that references the issue, carries
the marker or uses the mission's branch is attached to the mission on the
next sync. This keeps agents replaceable and the work recoverable from GitHub
alone.

Claude Code goes through **Kairen's central runner** when one is configured
(`.github/workflows/kairen-developer.yml`, `scripts/runner/`): Kairen posts
the instructions as a plain comment — no `@claude`, which would start a
project's own workflow as well — and dispatches that workflow in its own
repository, where the Anthropic credential is kept once for every project.
The run still happens on GitHub Actions, not in Kairen, in jobs isolated
from each other because Claude runs the project's code: one reads the task
and the work branch with a read-only token; one runs the Claude Code CLI on
them with the Anthropic credential and no GitHub access at all; one, with a
fresh token that can write, checks Claude's commits, pushes the work
branch, opens the pull request (marker and `Closes #n` included) and
reports on the thread. Project repositories need no workflow or secret of
their own; the runner repository must be private, since its Actions pages
show project names and Claude's summaries. Without a runner, Kairen falls
back to the mention and each repository's own Claude Code workflow; Codex
is always mentioned
([configuration](configuration.md#claude-code-as-the-developer)).

### Supervising the developer

A hand-over is a comment; nothing tells Kairen that the agent never started,
failed, or finished without opening its pull request — the mission would
wait forever. So the Coordinator watches every mission waiting for an
external developer (`supervision.ts`, deterministic, no model call). Every
five minutes it reads what GitHub shows of the agent — the workflow run, the
agent's progress comment, the commits on its branch — and:

| The agent… | The Coordinator |
| --- | --- |
| works, or is starting | waits |
| pushed its work to a branch and finished without a pull request | opens the pull request from that branch (marker and `Closes #n` included); QA and review validate it as usual |
| finished a QA or review correction round without a commit but answered why (a finding it judged mistaken or already met; the runner quotes that answer in its report) | sends the pull request back to QA and review on the same head with that answer, instead of handing the round over again: findings that still stand start the next round as usual, and past the last round the decision shows the answer beside them |
| finished a CI round without a commit (it found nothing in the pull request to fix: a deployment that failed before it built, a check that flaked, a failure the base fixed since) | lets CI settle it, instead of handing the round over again to look at the same failure: when no check fails on that head any more, the pull request goes on to QA and review as it is, with the developer's answer; while they run, waits; while they still fail, asks you, with the developer's answer and the failing checks — the mission keeps waiting meanwhile, so checks that pass later still move it on |
| failed, finished without pushing, never started (no sign 30 min after the hand-over) or stopped making progress for an hour | hands the task over again, **once** per round, with the round's corrections and a note that it is a new hand-over |
| is skipped by its workflow (it refuses Kairen's mention), is still stuck after that second hand-over, or has a run still going with no progress for an hour | asks you |

With the central runner, the run is the runner repository's run whose title
carries the hand-over's dispatch id, the branch is the one Kairen gave it,
and there is no progress comment (the runner's reports are Kairen's own). A
run in progress counts as working however long it is silent — the Claude
job's time limit bounds it — and a finished run whose pull request is
already open is attached on the next sync, never opened a second time.
Only commits after the branch's head at the hand-over (a correction round's
pull request head) count as the agent's: a round dispatched seconds after
that head sees it in the window it reads, and the sync only moves on a head
that changed, so counting it would leave the Coordinator waiting for a sync
that never comes.

Each move is reported in the activity feed under the Coordinator. Asking you
is a *stalled development* decision — hand over again, open the pull request
from the agent's branch (when there is work on one), keep waiting (an hour
without checks), or cancel — and the only decision that does not block the
mission: it keeps waiting for its agent, and a pull request that arrives
meanwhile moves it on and closes the question. The mission screen offers the
same two moves at any time, in its development step — except handing over
again while the current hand-over's run is starting or working: a second run
would only work beside it on the same branch, for twice the tokens, so the
screen says to cancel that run on GitHub first.

When CI fails, the developer is sent back with the checks that failed, their
titles and first error annotations (`listFailedChecks`), since it cannot read
CI itself, and told that a failure its changes did not cause may already be
fixed on the base branch, which Kairen's runner merges in before it starts.

Kairen advances projects when someone looks at them (each page view is a
heartbeat), when the runner says a run is over, and on the scheduled
advance, so the watch also runs while nobody has Kairen open
([configuration](configuration.md#scheduled-advance-missions-move-while-kairen-is-closed)).

---

## E. Mission state machine

### States

| Status | Meaning | Who moves it forward |
| --- | --- | --- |
| `inbox` | Request received, not yet analysed | Kairen (immediately) |
| `refining` | Product Owner (and Product Design when needed) at work | PO agent |
| `ready` | Specified, issue on GitHub; waiting for dependencies, a free area or capacity | Scheduler |
| `in_progress` | Developer dispatched; waiting for a PR (or for corrections) | Developer / GitHub sync |
| `testing` | PR open; QA validating (waits for CI first) | QA agent |
| `review` | QA passed; Code Review at work | Review agent |
| `ready_to_merge` | Validated; in the merge queue | Merge Agent (+ human under `manual` policy) |
| `merged` | Merged on GitHub | Release Manager |
| `ready_for_release` | Included in the next release | Release approval |
| `released` | Shipped in a published release | — (terminal) |
| `blocked` | Needs a human decision, or failed repeatedly | Human |
| `cancelled` | Abandoned or a duplicate | — (terminal) |

### Transitions

```text
inbox ──start_refinement──► refining ──refined──► ready ──start_development──► in_progress
                               │                                                │   ▲
                               │                                  pr_opened     │   │ qa_failed /
                               │                                                ▼   │ changes_requested
                               │                                             testing ─qa_passed─► review
                               │                                                ▲                  │
                               │                                   pr_updated   │                  │ review_approved
                               │                                                │                  ▼
                               │                                        ready_to_merge ◄──────────┘
                               │                                                │ merged
                               │                    testing / review / ready_to_merge ──merge_conflict──► in_progress
                               ▼                                                ▼
 any active ──block──► blocked ──resume──► (status it was blocked in)        merged ──added_to_release──► ready_for_release ──released──► released
 testing / review / ready_to_merge ──restart_development──► in_progress   (the PR was closed)
 any non-terminal ──cancel──► cancelled
```

The transition table is data (`domain/mission-machine.ts`) and every change is
appended to `mission.history` with its reason; the Mission Detail timeline is
derived from it.

### Guards and effects (orchestrator)

- **inbox → refining** — always, immediately.
- **refining → ready** — only when the PO returns no material question and no
  likely duplicate. Otherwise **→ blocked** with a Decision:
  - *clarification*: the PO's questions; the answer is fed back and refinement resumes;
  - *duplicate*: "cancel as duplicate of #n" or "it's different, continue".
  - *split*: the request bundles deliverables that can each be merged on their
    own, and the PO proposes 2 to 5 missions, each fully specified with the
    earlier parts it needs. "Split" creates them (they skip the PO, depend on
    each other and on whatever the original depended on, and missions waiting
    on the original wait on every part) and cancels the original, naming them;
    "keep one mission" carries on with the PO's spec of the whole request.
    The PO sizes every mission against one developer run: *small* (up to
    about 3 files in one area), *medium* (one area, up to about 8 files, one
    screen of visual work) or *large* (more than one run is likely to finish
    it). A run costs more than its size: every turn re-reads all it has read,
    and visual work, which the agent cannot see, iterates longest; so a
    restyle is sized, and split, by screen. Kairen's runner gives a small
    mission's first run 40 turns instead of 80. A large mission should be
    split into small or medium parts; one sized large and not split is sent
    back to the PO once to be split, unless the human already answered a
    split for it. If the PO still keeps it whole, it goes ahead as one large
    mission, and the Mission screen says so.
  - an unavailable or failing agent blocks on an *agent failure* decision
    (retry / cancel) at any step — Kairen never swaps in another agent. A
    call that failed on something passing (a rate limit, an overloaded
    provider, a server or network error) is first tried again after 2, 10
    and 30 minutes (`agent-retry.ts`, `Mission.agentRetry`); the fourth
    failure blocks.
  When the spec says `designRequired` and the team has a designer, Product
  Design runs before the mission is Ready. Effect: GitHub issue created or updated.
- **ready → in_progress** — the scheduler checks, in order:
  1. every `dependsOn` mission is merged (or later) — otherwise *waiting on #n*;
  2. no in-progress mission's impacted areas / PR files overlap this one's —
     otherwise *waiting: #n is changing src/auth/* (conflict prevented before
     development, not discovered at merge);
  3. fewer than `maxParallelDevelopment` missions in development.
  Waiting is a note on a Ready mission, not a block: it resolves by itself.
  Effect: branch name assigned, Developer dispatched.
- **in_progress → testing** — a PR is attached (sync or simulation). While
  it waits, the Coordinator supervises the developer agent (§D, "Supervising
  the developer").
- **testing → review** — CI not pending, QA passes. **→ in_progress** on QA
  failure: findings are sent to the Developer (issue/PR comment) and
  `corrections` increments.
- **review → ready_to_merge** — reviewer approves. **→ in_progress** on
  changes requested. A *major* architecture concern **→ blocked** with a
  Decision instead of an automatic correction loop.
- **Blocking findings and notes** — a correction round is a whole developer
  run, the most expensive step of a mission, so QA and review return two
  lists. *Findings* are what blocks the merge (a failing check, an unmet
  acceptance criterion, a bug, a security hole) and are the only items sent
  back. *Notes* are everything minor (style, naming, small refactors, extra
  tests): they never fail the PR, stay on the verdict on the Mission screen,
  and are listed for a person in the validation comment on the PR. On a
  correction round both agents are given what the developer was sent back to
  fix, check that first, and keep the bar where it was rather than review the
  PR from scratch.
- **Correction limit** — after `maxCorrectionRounds` (default 2 for a new
  project) the mission is **blocked** with a Decision rather than looping
  forever. The same Decision comes earlier for a *sterile* round (the
  developer changed nothing and QA or review repeated its findings) and for a
  *drifting* review (over the last `REVIEW_DRIFT_ROUNDS` rounds the developer
  pushed every time and QA or review came back each time with findings it had
  not raised before). When QA or review gave the verdict, the Decision offers
  to **accept the PR as it is**: QA and review are recorded as passed by the
  human and the mission goes to the merge queue with its head validated.
  Autopilot never picks that option; it grants one more round, once.
- **ready_to_merge → testing** — the PR received new commits after
  validation (head SHA changed): validation is redone.
- **Merge conflict** (`merge_conflict`: testing / review / ready_to_merge →
  in_progress) — GitHub reports the PR as conflicting with the base branch
  (on sync, when a branch update is refused, or when a merge is refused).
  The mission goes back to its Developer with the conflicting files and the
  PRs merged since it was built that most likely caused it; the round counts
  against the correction limit like QA and review. Once the resolution is
  pushed the PR is revalidated from QA before it re-enters the queue. A PR in
  conflict is not handed to QA: GitHub runs no CI on it and it cannot merge.
- **PR closed without merging** — the mission blocks on a decision; "ask
  again" restarts development (`restart_development`: testing / review /
  ready_to_merge → in_progress) with a fresh dispatch.
- **ready_to_merge → merged** — the Merge Agent executes the first step of the
  plan, in the Coordinator's order within the rules (automatic under `auto`
  policy, one click under `manual`, the default).
  A PR merged directly on GitHub is detected by sync and moves the mission too.
- **merged → ready_for_release** — Release Manager adds it to the next planned release.
  At the end of every project pass, a planned release whose missions are all
  merged, with nothing else in flight — or, when the Coordinator's plan says
  so, as soon as what it ships is merged — becomes *ready* and the human is
  asked once for production approval. After approval the next release is opened.
- **ready_for_release → released** — the release is published: on the
  human's approval, or automatically for Autopilot missions and under the
  automatic release policy. Production itself deploys on merge (the base
  branch deploys); the release tags and records what shipped.

### Human attention

Decisions are created only for: material product ambiguity, likely duplicates,
a proposed split into several missions, major architecture concerns, the correction limit, an agent that cannot run,
a developer agent the Coordinator could not get moving, a PR closed without
merging, release approval, a mission past the project's cost ceiling, and
automatic merges paused by a red CI on the base branch. On an **Autopilot**
mission Kairen answers the product decisions, the correction limit and a
major concern itself, within limits, and merges and releases it on its own
(`autopilot.ts`). A **Pair** mission is
built by the human in their own Claude Code session from its issue: Kairen
dispatches nothing, validates it on CI alone and never merges it. Every
other transition is autonomous. The dashboard's **Needs your attention** list
is the open Decisions across all projects.

---

## F. UX structure

```text
/login                                   Google sign-in
/                                        Control center: needs your attention · headline counts · AI cost ·
                                         projects · agents · engineering workflow · activity · model usage ·
                                         cost trend · top projects by cost (usage figures: ?period=24h|7d|30d)
/projects                                Every project as its card
/missions                                The engineering workflow across projects, every mission shown
/pull-requests                           Open pull requests across projects: checks, QA, review, mergeability
/agents                                  The AI team role by role: seats, current work, spend; seats by project
/agency                                  The agency profile: legal entities, Stripe accounts, SaaS defaults
/activity                                The latest activity across projects
/costs                                   Tokens and cost by project, agent, model, provider and mission, filtered
                                         by project, agent, model and period
/projects/new                            Create project (one page, sectioned)
/projects/[slug]                         Overview: "What do you want to work on?" + what is happening now
/projects/[slug]/missions                Backlog grouped by status, composer on top
/projects/[slug]/missions/[number]       Mission detail: a banner for the step it is at, saying who has it, why and
                                         what comes next (`mission-notices.ts`: waiting to start, sent back for
                                         corrections or a conflict, validated again, waiting to merge, merged);
                                         the timeline, each step opening on what it produced
                                         (request, spec, hand-over, PR, verdicts, release) and what happened there;
                                         GitHub, team, dependencies, release, agent runs, decisions
/projects/[slug]/agents                  AI team: role → agent → model, availability, independence warnings
/projects/[slug]/merge-queue             Ordered merge plan with reasons; held PRs and why
/projects/[slug]/releases                Next release: included missions, readiness, blockers, actions
/projects/[slug]/settings                Knowledge (brief, persistent context), repository, environments, rules;
                                         SaaS launch settings, each inherited from the agency or set by the project
```

Navigation: a left sidebar (Dashboard, Projects, Missions, Pull requests,
Agents, Agency, Activity, Costs, then the project list and New project) and,
inside a project, a tab bar (Overview · Missions · Agents · Merge queue ·
Releases · Knowledge & settings). The Council, once reachable at `/council`
outside the navigation, has been removed (phase 8).

The dashboard reads top to bottom as attention → work → agents → cost →
activity. Its cross-project read models (`control-center.ts`: headline
counts, the workflow board, the team roster) are pure functions of each
project's missions and the work in progress, like `views.ts` is for one
project; every usage figure comes from one list of usage records
(`ai-usage.ts`, below).

Visual language: the existing light theme and tokens; dense tables and lists
with strong hierarchy; one status palette used everywhere (neutral for
the inbox, accent for active work, violet for the merge queue, green for
merged/released, amber for waiting, red for blocked); a small pulsing dot is the only animation, and
it means "an agent is working right now".
