# Model configuration

Kairen's language-model agents call Anthropic, OpenAI or another service that
speaks OpenAI's API, from the server only. API keys are entered in Settings, AI connection, or set as environment
variables, which win; no stored credential reaches browser code. To run the
missions on a Claude plan instead, see [AI connection](ai-connection.md).

## The API keys are enough

```text
ANTHROPIC_API_KEY=...
OPENAI_API_KEY=...
```

Each key makes its provider's built-in models selectable on every agent's
page, with no other variable:

| Provider | Built-in models | Default for a seat |
| --- | --- | --- |
| Anthropic | Claude Opus 5.5, Sonnet 5.5, Sonnet 5, Haiku 4.5, Haiku 5.5 | Haiku 5.5 (Sonnet 5.5 for the Developer) |
| OpenAI | GPT-6 Astra, GPT-6 Sol, GPT-6 Luna | GPT-6 Luna |

The lists are `CLAUDE_MODELS` and `OPENAI_MODELS` in
`src/lib/control-plane/agents/catalog.ts`: adding, removing or reordering a
built-in model is a change there. Claude prices sit next to the models;
OpenAI prices are in `src/lib/control-plane/openai-prices.ts`, refreshed by
the `update-openai-prices` skill. A seat whose model is no longer listed runs
on its provider's default until the owner picks another.

## Another service

OpenRouter, Mistral, Groq, DeepSeek, Ollama and others answer on OpenAI's
**chat completions** API. Kairen takes one such service at a time. Enter it in
Settings, AI connection, **Another service**, or on the deployment:

```text
KAIREN_COMPATIBLE_URL=https://openrouter.ai/api/v1
KAIREN_COMPATIBLE_API_KEY=...
KAIREN_COMPATIBLE_MODELS=mistralai/mistral-large,deepseek/deepseek-chat
```

| Service | Address |
| --- | --- |
| OpenRouter | `https://openrouter.ai/api/v1` |
| Mistral | `https://api.mistral.ai/v1` |
| Groq | `https://api.groq.com/openai/v1` |
| DeepSeek | `https://api.deepseek.com` |
| Ollama | `http://<its machine>:11434/v1`, without a key |

The address is called by Kairen's server: a Kairen hosted on Vercel cannot
reach an Ollama on your computer. `http://` is accepted only for a machine on
your own network. When `KAIREN_COMPATIBLE_URL` is set, the address, the key and
the models all come from the environment.

The models take the same seats as Claude and OpenAI, through the
**OpenAI-compatible** agent. A default seat uses them only when there is no
Anthropic or OpenAI key.

**Each model entered in Settings is tested first**: it must answer in the JSON
it is asked for (the missions), then call a tool and use its result (Veqi). If
one fails, nothing is saved. Models set in the environment are not tested.
Passing says a model can do the work, not that it does it well.

These services differ in what they accept. Kairen asks for the strictest
form, and when a service refuses a field, sends the request again without it
(`src/lib/council/providers/compatible.ts`).

What these models do not have in Kairen:

- **Web search**: the Explorer says it could not search; Veqi has no search.
- **Effort levels**: they run at their default. Veqi's levels keep the model.
- **PDF files**: the model is told that it cannot open the file. Images are
  sent by address, which Ollama does not read.
- **Voice, dictation, the Developer**: they stay on OpenAI, ElevenLabs and
  Claude Code or Codex.
- **A price**: their calls show their tokens without a cost, and monthly
  budgets do not count them, until `KAIREN_MODEL_PRICING_JSON` names them:
  `{"compatible:mistralai/mistral-large":{"inputPerMillionUsd":2,"outputPerMillionUsd":6}}`
  (example figures).

## Declaring other models

A model that is not built in is declared in `KAIREN_MODELS_JSON`, a JSON array with
one entry per model:

```text
OPENAI_API_KEY=...
KAIREN_MODELS_JSON=[
  {"id":"openai.deep","provider":"openai","model":"<OpenAI model id>","label":"OpenAI deep"}
]
```

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Registry id, unique across the list. A seat stores it as its model. |
| `provider` | yes | `openai`, `anthropic` or `compatible`. |
| `model` | yes | The model id sent to the provider. |
| `label` | no | Shown in the UI; defaults to the `id`. |
| `family` | no | Defaults to `provider:model`. |

A declared model is listed before the built-in ones. An entry whose provider
has no API key (for `compatible`, no address) is **not registered**. A malformed variable, an entry that is
not an object, a missing or duplicate `id`, an unknown provider or a missing
`model` drop the offending entry (or the whole list when it is not a JSON
array). Kairen's log says why (`control.models_config`); nothing throws at
startup.

### Older variables

`COUNCIL_MODELS_JSON`, the list's former name, is still read when
`KAIREN_MODELS_JSON` is unset. So is the form that came before the list, one
model per provider, when there is no list at all: `COUNCIL_OPENAI_MODEL`
registers `openai.primary` and `COUNCIL_ANTHROPIC_MODEL` registers
`anthropic.primary`, each with an optional `COUNCIL_OPENAI_LABEL` or
`COUNCIL_ANTHROPIC_LABEL`, `COUNCIL_OPENAI_FAMILY` or
`COUNCIL_ANTHROPIC_FAMILY`. To move to the list, keep the same `id`: the
seats saved on it keep their model.

Values are read trimmed: surrounding whitespace from a value pasted into a
dashboard field is ignored, and a variable that trims to nothing counts as
**absent**, not as configured.
