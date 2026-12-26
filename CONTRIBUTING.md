# Contributing

Bug reports, fixes and documentation are welcome. For a new feature, open an
issue first: it saves you work that may not fit.

## Report a bug

Say what you did, what you expected and what happened, with the server's log
lines if there are some. Remove tokens, emails and project names from them.
For a security problem, follow [SECURITY.md](SECURITY.md) instead.

## Change the code

1. Install Kairen on your computer: [Getting started](docs/getting-started.md),
   part 1. You need Node.js 22.
2. Read [AGENTS.md](AGENTS.md), for people as much as for agents: it holds the
   rules on database changes.
3. Add a test that fails without your change.
4. Run the full check, which covers what CI runs, and open the pull request once it
   passes:

   ```bash
   npm run verify
   ```

Keep a pull request to one subject, and say in it what a user will notice.

This repository is exported from the one where Kairen is developed. A
maintainer applies an accepted change there, and it comes back here with the
next export: your pull request is then closed with a link to it, and you are
credited in the commit.

## The rights on your contribution

By opening a pull request, you state that:

- you wrote the contribution, or have the right to submit it;
- it is licensed under [AGPL-3.0-only](LICENSE), like the rest of Kairen;
- you also allow Kairen's maintainer to distribute it under other terms,
  commercial ones included. You keep your copyright.

The last point lets the maintainer offer Kairen under a second license one
day. The versions published under the AGPL stay under it.
