# Kairen

**One person. A whole AI engineering team.**

Kairen is a control center for AI agents that build software: SaaS, mobile
apps, APIs, websites. You say what you want; a team of agents specifies it,
codes it, tests it, reviews it and merges it, on all your projects at once. You
keep the decisions.

[Install Kairen](docs/getting-started.md) · [How it works](#how-it-works) · [KNR Platforms](https://knrplatforms.com)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-dark.webp">
  <img src="docs/images/dashboard-light.webp" alt="The Kairen dashboard: four projects, thirteen missions running, the branches of each project and the cost of the week.">
</picture>

## Why Kairen

One coding agent is easy to follow. Five of them on four projects are not: you
become the one who writes the specs, checks the work, orders the merges and
remembers what is waiting. Kairen takes that job.

- **Ask once.** A sentence becomes a mission with a specification and
  acceptance criteria.
- **Every change is checked.** QA and Code Review read each pull request, and
  send it back to the Developer when something is missing.
- **Merges happen in a safe order.** Kairen never merges a pull request that
  is red or in conflict, and dependencies go first.
- **You are asked only what is yours.** Merges, releases and product choices
  wait for you in one place. Autopilot can take more of them, mission by
  mission.
- **The team is yours to shape.** Each agent has its own model, instructions,
  skills and knowledge, and can learn from what is sent back to it.
- **You see what it costs.** Spending is shown by project, agent, model and
  mission.

## A look inside

### Follow a mission from request to release

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/mission-dark.webp">
  <img src="docs/images/mission-light.webp" alt="A mission being built: the specification is done, the developer agent is at work, QA, review, merge and release come next.">
</picture>

### Build your own team of agents

Product Owner, Designer, Developer, QA, Code Review and more: each is a seat
filled by an agent. Claude and OpenAI models, Claude Code and Codex can work on
the same team.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agents-dark.webp">
  <img src="docs/images/agents-light.webp" alt="The team of agents, with each one's role, model and current work.">
</picture>

Open an agent to set it up:

- **Its model** and how long it thinks, for all your projects or for one.
- **Its instructions**, in your own words.
- **Its skills**, the ways of working it follows, and **its knowledge**, the
  articles it reads before it answers. Write one once, give it to several
  agents.

Kairen then shows whether a skill helps: how many missions came back from QA
or review with it, and how many before it. When the same defect keeps coming
back, Kairen writes the skill that would have avoided it. You read it, change
it if you want, and give it to the agent or not.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-dark.webp">
  <img src="docs/images/agent-light.webp" alt="The Developer's page: a skill suggested from three missions sent back for the same defect, and the skills it already follows, each with its effect.">
</picture>

### Let QA use the application

QA reads the code of every pull request. It can also start the application, go
through the acceptance criteria in a browser and bring back pictures of what it
saw. You turn this on project by project, with
[QA on Claude Code](docs/control-center/configuration.md#qa-opens-the-application).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/qa-dark.webp">
  <img src="docs/images/qa-light.webp" alt="QA's verdict on a mission: three acceptance criteria hold, with three pictures of the booking application it opened.">
</picture>

### Talk to Veqi

Veqi is Kairen's assistant. By text or by voice, it tells you where your
projects stand and prepares the next mission while you talk.

![A spoken conversation with Veqi, which proposes a mission.](docs/images/veqi.webp)

### Work from Claude

Kairen is also a connector for Claude, on the web, on your phone or in Claude
Code. Think an idea through in a conversation, then hand it over without
leaving it:

> **You:** List my Kairen projects. What is waiting for me?<br>
> **You:** Start an exploration on this idea.<br>
> **You:** Good, create a mission with what we agreed.

It creates missions, starts explorations, keeps ideas and passes on your
answers to the agents. It never merges, releases or deletes, and you can
disconnect it at any time. On a Kairen that is online, open **Connected apps**
in the account menu, or read
[how it works](docs/control-center/configuration.md#kairen-in-claude).

### Decide what is yours to decide

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/project-dark.webp">
  <img src="docs/images/project-light.webp" alt="A project's overview: a pull request waits for the owner's approval, and the next release is ready.">
</picture>

*The projects in these pictures are invented. [`scripts/demo`](scripts/demo/seed.mjs)
makes them.*

## How it works

```text
You ask → Product Owner specifies → Developer builds on a branch → QA and Code Review check
        → Merge Agent merges in a safe order → Release Manager prepares the release → you approve
```

```text
Kairen     = control plane      what should happen, in what order, who does it, what is blocked
GitHub     = source of truth    issues, branches, pull requests, CI, releases
AI agents  = execution layer    replaceable providers filling roles (Claude, OpenAI, Claude Code, Codex…)
```

Your code stays in your GitHub repositories, and Kairen runs on your own
accounts. There is no central Kairen server. The agents send what they read to
the AI provider you choose.

## Your Claude plan or an API key

You choose who pays for the agents, in **Settings, AI connection**:

- **Claude plan**: every mission runs on your own Pro or Max plan, with no API
  key. Each step takes a few minutes.
- **API keys**: Anthropic, OpenAI, or another service such as OpenRouter,
  Mistral or your own Ollama for open models, paid by use. Answers come right
  away. The Developer, who writes the code, stays on Claude Code or Codex.

Veqi answers live, so it always uses its own API key. One OpenAI key covers its
conversation, its voice and dictation. The [AI connection guide](docs/ai-connection.md)
compares the two and sets up each.

## Get started

**[Install Kairen](docs/getting-started.md)**: first on your computer, with
simulated agents and nothing to pay, then online with real ones.

```bash
npm ci
cp .env.example .env.local   # then fill in its first section
npm run dev                  # http://localhost:3000
```

Something stuck? See [Troubleshooting](docs/troubleshooting.md).

## Documentation

- [Getting started](docs/getting-started.md) · [AI connection](docs/ai-connection.md) · [Kairen in Claude](docs/control-center/configuration.md#kairen-in-claude) · [Troubleshooting](docs/troubleshooting.md)
- [Configuration](docs/control-center/configuration.md): every setting, the GitHub App, the runner and its security model, [beta features](docs/control-center/configuration.md#beta-features)
- [Architecture](docs/control-center/architecture.md): domain model, agents, mission state machine
- [Veqi](docs/veqi/architecture.md), [voice dictation](docs/voice-dictation.md), [customers](docs/control-center/customers.md), [authentication](docs/authentication.md), [models](docs/model-configuration.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Who makes it

Kairen is designed and directed by **Nathanael Regnier**, and built with AI
agents. It is part of [KNR Platforms](https://knrplatforms.com), where you can
see the other projects and get in touch.

If Kairen is useful to you, a star helps other people find it.

## License

Copyright © 2026 Nathanael Regnier. The source is public under the
[PolyForm Noncommercial License 1.0.0](LICENSE).

In short, and without replacing the license:

- **Free** for any noncommercial purpose: personal projects, study, research,
  charities, schools, public institutions. You may change Kairen and share your
  version, with this license and its notice.
- **A commercial license is needed** for the rest: selling Kairen or a service
  based on it, using it at work in a company, or building a product you sell
  with it. Write to [contact@knrplatforms.com](mailto:contact@knrplatforms.com).

The first versions in this repository were published under the AGPL-3.0, and
those versions stay under it.

The license covers the code. It does not give the right to present another
product as Kairen or Veqi, or as endorsed by their author: give a fork its own
name and logo.

Kairen is an independent project. It is not made, endorsed or sponsored by
Anthropic, OpenAI, GitHub, Vercel or any other service it connects to.
