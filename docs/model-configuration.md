# Model configuration

Kairen's language-model agents call OpenAI and Anthropic from the server
only. API keys are entered in Settings, AI connection, or set as environment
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
| Anthropic | Claude Opus 5.5, Sonnet 5.5, Sonnet 5, Haiku 4.5 | Sonnet 5.5 (Haiku 4.5 for the Assistant) |
| OpenAI | GPT-6 Astra, GPT-6 Sol, GPT-6 Luna | GPT-6 Sol |

The lists are `CLAUDE_MODELS` and `OPENAI_MODELS` in
`src/lib/control-plane/agents/catalog.ts`: adding, removing or reordering a
built-in model is a change there. Claude prices sit next to the models;
OpenAI prices are in `src/lib/control-plane/openai-prices.ts`, refreshed by
the `update-openai-prices` skill. A seat whose model is no longer listed runs
on its provider's default until the owner picks another.

## Declaring other models

A model that is not built in is declared in `COUNCIL_MODELS_JSON` (the name
predates the removal of the Deep Thinking Council). It is a JSON array with
one entry per model:

```text
OPENAI_API_KEY=...
COUNCIL_MODELS_JSON=[
  {"id":"openai.deep","provider":"openai","model":"<OpenAI model id>","label":"OpenAI deep"}
]
```

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Registry id, unique across the list. A seat stores it as its model. |
| `provider` | yes | `openai` or `anthropic`. |
| `model` | yes | The model id sent to the provider. |
| `label` | no | Shown in the UI; defaults to the `id`. |
| `family` | no | Defaults to `provider:model`. |

A declared model is listed before the built-in ones. An entry whose provider
has no API key is **not registered**. A malformed variable, an entry that is
not an object, a missing or duplicate `id`, an unknown provider or a missing
`model` drop the offending entry (or the whole list when it is not a JSON
array) with a note explaining why; nothing throws at startup.

### Fallback: one model per provider

When `COUNCIL_MODELS_JSON` is absent, one model per provider can be declared
instead:

```text
COUNCIL_OPENAI_MODEL=<OpenAI model id>          # registers "openai.primary"
COUNCIL_ANTHROPIC_MODEL=<Anthropic model id>    # registers "anthropic.primary"
```

with optional `COUNCIL_OPENAI_LABEL`, `COUNCIL_OPENAI_FAMILY`,
`COUNCIL_ANTHROPIC_LABEL` and `COUNCIL_ANTHROPIC_FAMILY`. When
`COUNCIL_MODELS_JSON` is set, these are ignored (a note says so).
Neither is needed for a built-in model.

Values are read trimmed: surrounding whitespace from a value pasted into a
dashboard field is ignored, and a variable that trims to nothing counts as
**absent**, not as configured.
