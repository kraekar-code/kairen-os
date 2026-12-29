# Security

## Report a vulnerability

Do not open a public issue. On this repository's page, open **Security**, then
**Report a vulnerability**: only the maintainers see it. Say which version you
run, how to reproduce the problem and what it gives access to. Leave real
tokens and personal data out.

Kairen is maintained by one person in their free time: there is no guaranteed
delay and no bounty. Only the latest version gets fixes.

## What to protect on your installation

- **Who signs in.** Only the addresses in `KAIREN_ALLOWED_EMAILS`, and nobody
  when it is empty (a Kairen that [hosts other people](docs/hosting-for-others.md)
  works by GitHub invitation instead). Everyone on it can use and change the AI connection, and
  start work on any repository your GitHub App is installed on: list only people
  you trust with all of them.
- **`AUTH_SECRET`.** It signs the sessions and encrypts the API keys entered in
  Kairen. Use a long random value and never commit it.
- **The runner repository.** Keep it private, with write access for you alone:
  whoever can run its workflows can use your Claude credential and reach every
  repository your GitHub App is installed on.
- **The projects you connect.** The Developer runs their code and installs
  their dependencies on the runner. Connect only repositories you trust. The
  [security model](docs/control-center/configuration.md#central-runner-claude-code-without-per-repository-setup)
  says what each job can reach.
- **Your Claude plan token.** It belongs in the runner repository's secrets.
  Kairen never asks for it: do not paste it anywhere else.
