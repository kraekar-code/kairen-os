# Hosting Kairen for other people

By default everyone who signs in to a Kairen shares one set of keys: that is
right for one person or one team. To host Kairen for people who do not work
together, set on the deployment:

```bash
KAIREN_ACCOUNTS=separate
KAIREN_HOSTS=your-github-username
```

Use an installation of its own, with its own database. Do not switch one that
already holds your projects: your own keys would stop serving them. Any other
value than `shared` or `separate` stops Kairen from starting.

> There is no billing. Kairen's licence allows noncommercial use only.

## Who gets in

People sign in with GitHub, which Kairen needs anyway to work on their
repositories. There is nothing to set up at Google, and
`KAIREN_ALLOWED_EMAILS` is not used.

`KAIREN_HOSTS` names the hosts by GitHub username, separated by commas: you,
and whoever runs this Kairen with you. If a host changes username, change it
here the same day: GitHub lets someone else take the former one.

Everyone else comes in by invitation. A host opens the account menu,
**People**, and enters the person's GitHub username. They can sign in right
away. Kairen sends no message: give them the address of your Kairen yourself.

An invitation is for the GitHub account behind the username, whatever it is
called later. Hosts see who is invited and since when, never anyone's
projects or keys.

**Remove**, on the same page, shuts the person out at once and erases their
account. If the deletion is cut off, the person stays shut out and Kairen
finishes it by itself.

## What each account can use

You pay for the database, the server and the files, so each account has
limits, which these variables change:

| Variable | Default | What it limits |
| --- | --- | --- |
| `KAIREN_LIMIT_PROJECTS` | 3 | active projects; archived ones do not count |
| `KAIREN_LIMIT_MISSIONS` | 30 | open missions, over all the account's projects |
| `KAIREN_LIMIT_STORAGE_MB` | 500 | attached files. Each is checked against what is already stored when its upload starts, so several sent at the same moment can go over together |

Models and GitHub Actions are billed to the person, by their provider and by
GitHub: Kairen does not limit them. On a private repository, the Developer's
runs use the person's free Actions minutes, then GitHub bills them. The
project's setup page tells them how to cap that bill, and how to run on a
cheaper provider's machines: the variable `KAIREN_RUNS_ON` of their own
repository names the machine, GitHub's `ubuntu-latest` without it.

## Leaving

Anyone can erase their account: account menu, **Account**, **Delete your
account**. Kairen stops their missions and closes the issues and pull requests
it opened for them, as long as it can still reach their repositories, then deletes their projects, conversations, files, keys and
invitation. About twenty minutes later a scheduled pass
(`/api/cron/accounts`, with the same `CRON_SECRET` as the others) removes what
an answer or an upload still running had written meanwhile. What is on GitHub stays: the repositories, the Developer's workflow
and its secret, and the GitHub App until they uninstall it. Your database
provider's own backups keep the erased rows for as long as you set there.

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
| Deep analyses, Vercel and Neon, customers, WhatsApp, Telegram, Idea Lab, Spend, monthly budgets, extensions, the Mac app | available once configured | off |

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

1. Under **Callback URL**, add
   `https://<your Kairen>/api/auth/callback/github`: people sign in through
   the app.
2. Generate a **client secret**, and set them on the deployment:

```bash
KAIREN_GITHUB_APP_CLIENT_ID=Iv23...
KAIREN_GITHUB_APP_CLIENT_SECRET=...
KAIREN_GITHUB_APP_SLUG=your-app              # its address: github.com/apps/<slug>
```

3. Give it the permissions of the [configuration guide](control-center/configuration.md),
   **Actions: Read and write** and **Workflows: Read and write** included:
   Kairen writes the Developer's workflow and starts its check.
4. Make the app public, so that other people can install it on their
   repositories.

Set `KAIREN_PUBLIC_URL` to the address people open: GitHub sends them back
there.

## What a person does

1. Sign in with GitHub. Kairen reads their GitHub name and number, once, and
   keeps no token and no e-mail address of theirs. The dashboard lists what to
   do first.
2. Install the GitHub App on the repositories Kairen may work on:
   **Settings, Connections** has the link.
3. Enter an Anthropic or an OpenAI key, on the same page. It is encrypted,
   and tied to their account.
4. Create a project with one of those repositories. Kairen then opens its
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
