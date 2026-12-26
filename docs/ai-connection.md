# AI connection: API keys or your Claude plan

Kairen's agents need a model. You choose who pays for it in **Settings, AI
connection** (`/settings/connection`), for everyone who signs in to the
deployment:

| | API keys | Claude plan |
| --- | --- | --- |
| What you need | An Anthropic API key, an OpenAI one, or [another service](model-configuration.md#another-service); the Developer on the runner needs Anthropic's | A Claude Pro or Max plan, and a private runner repository on GitHub |
| Who pays | You, per token | Your plan, within its usage limits |
| Models | Claude, OpenAI, or the other service's | Claude only |
| Speed | Answers right away | A few minutes per step: each one is a GitHub Actions run |
| Also uses | GitHub Actions minutes for the Developer | GitHub Actions minutes for every step |

**Veqi is apart.** Veqi answers live, which a GitHub Actions run cannot do, so
Veqi always uses API keys. See [Veqi's keys](#veqis-keys).

## With API keys

1. Open Settings, AI connection. Keep **API keys**.
2. Paste an Anthropic or an OpenAI key, then **Test and save**. Kairen asks the
   provider whether it accepts the key before keeping it.

The key is encrypted with `AUTH_SECRET` and stored in Kairen's database. It is
never shown again: the screen shows its last four characters. If `AUTH_SECRET`
changes, the stored keys can no longer be read and the screen asks for them
again. Without `AUTH_SECRET`, Kairen refuses to store a key.

You can also set the keys on the deployment. **An environment variable always
wins** over a key entered in Kairen:

```text
ANTHROPIC_API_KEY=...
OPENAI_API_KEY=...
ELEVENLABS_API_KEY=...
```

If you signed in before setting them, open the **Agents** page and choose the
agents of the seats still on *Simulation*: only a key entered in Kairen changes
them for you.

To use a service other than Anthropic and OpenAI, such as OpenRouter, Mistral
or Ollama, fill in **Another service** on the same screen: its address, its key
and its models. See [Another service](model-configuration.md#another-service).

The Developer runs on the runner, with the credential its repository holds
(see [configuration](control-center/configuration.md)): a key entered in
Kairen is never copied to GitHub.

## With your Claude plan

You need the [runner](control-center/configuration.md) first: a **private**
repository that holds Kairen's workflows, `KAIREN_RUNNER_REPOSITORY`, and
`KAIREN_PUBLIC_URL`, the address where GitHub's machines reach Kairen.

1. On your computer, run this and sign in with your Claude plan:

   ```bash
   claude setup-token
   ```

2. In the runner repository on GitHub: Settings, Secrets and variables,
   Actions, **New repository secret**. Name it `CLAUDE_CODE_OAUTH_TOKEN` and
   paste the token.
3. In Kairen: Settings, AI connection, **Claude plan**, then **Use my Claude
   plan**. Kairen checks that the repository is private and that the workflow
   and the secret exist. It changes nothing if one is missing, and says which.

**Never paste the token into Kairen.** Anthropic does not allow an application
to collect its users' plan credentials. Kairen does not ask for the token,
refuses it in a key field, and only checks that the secret exists in GitHub.

**Your plan is for your own work.** Use your own token, in your own private
repository, on your own Kairen. Anthropic does not allow an application to run
its users' requests on a plan: if you open your Kairen to other people, use API
keys. Its [rules](https://code.claude.com/docs/en/legal-and-compliance) describe
plan limits as made for ordinary, individual use, do not name self-hosted tools
such as Kairen, and can change: read them before you choose the plan.

What to expect:

- Every role works without an API key: specification, design, planning, code,
  review, validation, documentation, release notes, the Explorer and the Coach.
- Each step waits for a run of `kairen-answer.yml`. The project shows what it
  waits for. You can close the page: the work goes on.
- At your plan's usage limit, the missions **wait** and say so. Kairen never
  falls back on an API key.
- Seats on an OpenAI model are answered by Claude while the plan is on. They
  get their model back when you return to API keys.
- The projects' *Claude Code billing* setting has no effect: every run uses the
  plan.
- The Idea Lab's own model calls need API keys, so they pause on the plan.
- Costs shown for plan runs are estimates at API prices, not charges. The plan's
  limits are shared with your own Claude sessions.

## Veqi's keys

| What Veqi does | Key | Without it |
| --- | --- | --- |
| Conversation | Anthropic, OpenAI or another service | Veqi says which key to add; missions go on |
| Voice | OpenAI (default) or ElevenLabs | You can still write to Veqi |
| Dictation | OpenAI | The microphone says what is missing |

**One OpenAI key covers all three.** ElevenLabs is optional.

While your missions run on your Claude plan, these keys serve only Veqi: they
never pay for a mission.

In **Veqi, Settings** (`/veqi/settings`) you choose:

- the **conversation model**: any model your keys give;
- the **voice**: OpenAI, with its live model and its voice, or ElevenLabs, with
  the ID of a voice. The voice lists offer OpenAI's built-in names; you can type
  another, such as a custom voice.

A choice without a key stays visible, with the key to add. `VEQI_MODEL` on the
deployment sets the conversation model for everyone and hides the choice.
`KAIREN_VEQI_VOICE_MODEL` and `KAIREN_VEQI_VOICE` are only the defaults for a
voice left empty. ElevenLabs' own speech model is set by Kairen
(`eleven_flash_v2_5`).

The separate voice bridge (`voice-bridge-main.ts`), which carries phone calls,
is its own process: with the app's database and `AUTH_SECRET`, it uses the
OpenAI key entered on this screen. An `OPENAI_API_KEY` of its own wins.
