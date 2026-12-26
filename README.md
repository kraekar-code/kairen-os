# Kairen

**One person, a team of AI engineers, several software projects.**

You describe what you want: a feature, a bug, a release. Kairen turns it into
a mission, has it specified, built, reviewed, merged in a safe order and
released, and asks you only when a decision is genuinely yours.

```text
Kairen     = control plane      what should happen, in what order, who does it, what is blocked
GitHub     = source of truth    issues, branches, pull requests, CI, releases
AI agents  = execution layer    replaceable providers filling roles (Claude, OpenAI, Claude Code, Codex…)
```

You host it yourself, with your own accounts. Kairen has no central server.

Kairen is designed and directed by **Nathanael Regnier**, and built with AI
agents.

## What it does

```text
Project → "What do you want to work on?" → Mission
  → Product Owner refines it (spec, acceptance criteria, areas, dependencies, duplicates)
  → scheduled when dependencies are merged and its area is free
  → Developer agent implements it on a branch and opens a PR
  → QA and Code Review validate it (corrections loop back automatically)
  → Merge Agent sequences it with the other PRs and merges it
  → Release Manager includes it in the next release
  → you approve production
```

**Veqi** is Kairen's assistant: talk to it, by text or by voice, about your
projects and it opens the missions with you.

## Your Claude plan or an API key

You choose who pays for the agents, in **Settings, AI connection**:

- **Claude plan**: every mission runs on your own Pro or Max plan, with no API
  key. Each step takes a few minutes.
- **API keys**: Anthropic, and OpenAI if you want its models, paid by use. Answers come right away.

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

- [Getting started](docs/getting-started.md) · [AI connection](docs/ai-connection.md) · [Troubleshooting](docs/troubleshooting.md)
- [Configuration](docs/control-center/configuration.md): every setting, the GitHub App, the runner and its security model, [beta features](docs/control-center/configuration.md#beta-features)
- [Architecture](docs/control-center/architecture.md): domain model, agents, mission state machine
- [Veqi](docs/veqi/architecture.md), [voice dictation](docs/voice-dictation.md), [customers](docs/control-center/customers.md), [authentication](docs/authentication.md), [models](docs/model-configuration.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## License

Copyright © 2026 Nathanael Regnier. Licensed under the
[GNU Affero General Public License, version 3](LICENSE) (AGPL-3.0-only).

In short, and without replacing the license: you may use, change and share
Kairen, at work too. If you share it, modified or not, pass on its source and
this license. If you let other people use a modified one over a network, offer
them its source.

The license covers the code. It does not give the right to present another
product as Kairen or Veqi, or as endorsed by their author: give a fork its own
name and logo.

Kairen is an independent project. It is not made, endorsed or sponsored by
Anthropic, OpenAI, GitHub, Vercel or any other service it connects to.
