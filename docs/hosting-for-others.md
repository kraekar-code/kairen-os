# Hosting Kairen for other people

By default everyone who signs in to a Kairen shares one set of keys: that is
right for one person or one team. To host Kairen for people who do not work
together, set on the deployment:

```bash
KAIREN_ACCOUNTS=separate
```

Use an installation of its own, with its own database. Do not switch one that
already holds your projects: your own keys would stop serving them. Any other
value than `shared` or `separate` stops Kairen from starting.

> This is the first step only. Sign-in is still limited to
> `KAIREN_ALLOWED_EMAILS`, and there are no per-account limits, account
> deletion or billing yet. Kairen's licence allows noncommercial use only.

## What changes

| | Shared (default) | Separate |
| --- | --- | --- |
| AI keys | the deployment's, for everyone | each person's own, in Settings, Connections |
| Claude plan | available | not available |
| Another service (OpenAI-compatible) | available | not available |
| Repositories | all those Kairen's access covers | those the person can write to on GitHub |
| Creating a repository | from Kairen | on GitHub first, empty, then linked |
| Developer | on your runner, or in the project's repository | in the project's repository, on its owner's Actions minutes and Anthropic key |
| QA and Code Review | on Claude, OpenAI or Claude Code | on Claude or OpenAI, with the person's key |
| Deep analyses, Vercel and Neon, customers, WhatsApp, Telegram, calls, Idea Lab, Spend, monthly budgets, extensions, the Mac app | available once configured | off |

Your own secrets then serve nobody. Kairen takes them out before anything
reads them: any variable whose name says key, token, secret, password or
credential, except those Kairen itself runs on (sign-in, GitHub App, cron,
webhook, push notifications, attachments).

A Claude plan cannot be offered: Anthropic does not allow an application to
run its users' requests on a Pro or Max plan. An OpenAI-compatible address
cannot either: Kairen's server would call whatever address a client types.

## The GitHub App

A personal token (`KAIREN_GITHUB_TOKEN`) is ignored: only the
[GitHub App](control-center/configuration.md) works. On its settings page on
GitHub:

1. Under **Callback URL**, add `https://<your Kairen>/api/github/callback`.
2. Generate a **client secret**, and set both on the deployment:

```bash
KAIREN_GITHUB_APP_CLIENT_ID=Iv23...
KAIREN_GITHUB_APP_CLIENT_SECRET=...
```

3. Give it the permissions of the [configuration guide](control-center/configuration.md),
   **Actions: Read and write** and **Workflows: Read and write** included:
   Kairen writes the Developer's workflow and starts its check.
4. Make the app public, so that other people can install it on their
   repositories.

Set `KAIREN_PUBLIC_URL` to the address people open: GitHub sends them back
there.

## What a person does

1. Sign in, then open **Settings, AI connection**.
2. **Connect GitHub.** Kairen reads their GitHub name and number, once, and
   keeps no token of theirs.
3. Install the GitHub App on the repositories Kairen may work on.
4. Enter an Anthropic or an OpenAI key. It is encrypted, and tied to their
   account.
5. Create a project with one of those repositories. Kairen then opens its
   setup page, which guides them through what is theirs to do on GitHub:
   install Anthropic's Claude app on the repository, add
   `ANTHROPIC_API_KEY` to its Actions secrets, and run a check that starts
   Claude Code once.

Kairen does not copy the key they gave it into their repository: that would
need the right to write secrets in every client's repository. It only sees
that the secret exists. Claude Code never runs on a Claude plan there: the
workflow reads an API key only. Each run Kairen starts has a spending
limit, except a marathon's, and what it cost shows in Kairen. Someone without an Anthropic key can seat Codex as the
Developer instead, on a repository connected to Codex.

Kairen asks GitHub whether they can write to a repository when they link it,
then again every five minutes while it works on it. Access removed on GitHub
stops Kairen within that time.
