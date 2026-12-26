# Veqi

Veqi is Kairen's personal AI assistant: Veqi Focus (`/veqi`, Kairen's main
conversation space), the Assistant dock and its chat, the voice call, "New
idea with Veqi", the messaging channels (WhatsApp, phone) and the browser
extension's side panel. Its settings are on `/veqi/settings`. It was called Ren until the rebrand; its
capabilities, personality and workflows did not change with the name.

Veqi serves Kairen only (see [architecture.md](veqi/architecture.md) for Veqi
Core, the engine every surface answers through), and new code names it `veqi` / `Veqi` / `VEQI`.

## What still says Ren, and why

A few names were kept so that nothing stored or configured before the rebrand
breaks:

| Kept name | Where | Why |
| --- | --- | --- |
| `author: "ren"` on idea-session messages | Postgres (JSONB) | The value every saved idea conversation carries; `"ren"` means Veqi. |
| `ren-multi-channel`, `ren-attention-cards`, `ren-write-access` | `feature-flags/`, `FEATURE_FLAG_REN_*` | Flag keys keep the name they shipped under, so their release history and overrides stay attached. They go away when the flags are retired. |
| `KAIREN_REN_VOICE`, `KAIREN_REN_VOICE_MODEL`, `KAIREN_REN_VOICE_URL` | Environment | Still read when the new `KAIREN_VEQI_VOICE*` variable is unset; set the new names, then remove the old ones. |
| `/ideas/new-with-ren`, `/ren-lab` | `next.config.ts` | Permanent redirects to `/ideas/new-with-veqi` and `/veqi-lab`, query string included. |

Veqi's prompts (text chat, idea partner, voice) tell it that it was called Ren,
so an owner who still says "Ren", or an earlier message that does, is
understood. Messages written before the rebrand keep their wording.
