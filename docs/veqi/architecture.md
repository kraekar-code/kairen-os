# Veqi: from Kairen's assistant to an independent platform

Veqi is the user's AI companion across the ecosystem. Until now it lived
inside Kairen as Kairen's assistant (`src/lib/control-plane/assistant.ts` and
its neighbours; see `docs/veqi.md` for its rename). This document records how it was taken apart, what exists after
phase 1, and what remains.

Phase 1 reversed the relationship: **Veqi Core owns the account, the
personality, memory, conversations, orchestration, connections and
permissions; Kairen is its first connected application.** Veqi Core is now
the only engine Veqi runs on: Kairen's web chat, its idea sessions, WhatsApp
and phone calls all answer through it. The `veqi-core` flag that guarded the
switch, and Kairen's own assistant behind it, are gone.

## 1. What the review found

| Area | Before | Verdict |
| --- | --- | --- |
| Tool loop (`Assistant.converse`) | Generic bounded loop over the model gateway | Reusable: generalised as `VeqiEngine` |
| Personality presets, sliders, validation (`agents/ren-personality.ts`) | Kairen module, Kairen wording | Extracted to `src/veqi/core/personality.ts`; Kairen re-exports it |
| Custom instructions | Kairen's Assistant **seat** (`OwnerTeam`) | Moved to Veqi's profile, edited on `/veqi/settings` only |
| Model choice | Kairen's Assistant seat (agent, model, effort) | Veqi decides (`VEQI_MODEL`), falling back to the seat |
| Project tools (30: reads, cards, `draw_mockup`, `execute_*`) | Kairen-specific | Stay in Kairen, served to Veqi by the Kairen connector, unchanged |
| Conversations | Kept in the browser (web chat), in the project thread (WhatsApp, `ren-multi-channel`), in idea sessions | A project has one thread, Veqi's conversation `kairen-project:<slug>`, shared by the web chat, WhatsApp and calls; idea sessions are Veqi conversations too, their thread also kept with the session by Kairen |
| Identity | Kairen's Auth.js session (Google), owner id `google_<id>` | Veqi account, with Kairen as a linked identity |
| Live voice (`/api/assistant/voice`, `useRenVoice`) | Delegates to the text assistant | Unchanged; it reads Veqi's personality and its answers come from Veqi through `/api/assistant` |
| Browser extension | Kairen session cookie or `KAIREN_API_TOKEN` | Adds a Veqi device token and a text chat with Veqi |
| Visual identity (orb, organism, `RenVoicePanel`) | Kairen components | Unchanged; packaging as an SDK is phase 4 |

## 2. Architecture

```
            ┌──────────────── surfaces ────────────────┐
 Kairen web chat · live voice   browser extension   (3rd parties)
        │ POST /api/assistant        │ /api/veqi/v1/*  (Bearer veqi_… or session)
        ▼                            ▼
  VeqiAssistant adapter ───────►  Veqi API (src/veqi/core/api.ts)
  (same body, same stream)            │
                                       ▼
 ┌──────────────────────── Veqi Core (src/veqi/core) ─────────────────────────┐
 │ AccountService   identities · profile · connections & grants · device tokens│
 │ MemoryService    personal / per-workspace memory, user-reviewable            │
 │ ConversationService  per account, any surface                                │
 │ VeqiEngine       prompt assembly · grants filter · bounded tool loop         │
 │ ConnectorRegistry  ← VeqiConnector contract (Veqi Connect)                   │
 │ VeqiStore        memory · Postgres (veqi_* tables)                           │
 └──────────────────────────────────────────────────────────────────────────────┘
        │ in-process connector                     │ MCP (Streamable HTTP)
        ▼                                          ▼
  Kairen connector (src/veqi/kairen/connector.ts)   createMcpConnector():
  → Kairen's Assistant tools, as the owner           GitHub, Google, Microsoft, Atlassian…
```

**The boundary is enforced.** Nothing under `src/veqi/core` imports anything
outside it except Node built-ins (`store.test.ts` fails otherwise), and
`src/veqi/service` imports only Veqi Core, Node and the Neon driver
(`service.test.ts`). Kairen may import Veqi Core; Veqi Core never imports
Kairen. Veqi runs in two hosts, on the same core and the same API:

- **Inside Kairen** (`src/veqi/kairen/runtime.ts`): Kairen's model gateway,
  the Kairen connector in process, Kairen's session as an identity.
- **As its own service** (`src/veqi/service`, section 5b): its own database,
  its own model client (`anthropic-model.ts`), its own Google sign-in, and
  Kairen reached over MCP like any other application.

### Identity and accounts

- One Veqi account per person (`veqi_accounts`), found through any linked
  identity (`veqi_identities`, unique per provider and subject).
- Two ways in, one account:
  - **Google, Veqi's own sign-in** (provider `google`, subject Google's account
    id). Veqi is its own OpenID Connect client; no Kairen session is needed.
  - **A Kairen session** (provider `kairen`, subject the Kairen owner id).
  Kairen's owner id for a Google account is `google_<Google id>`, so each
  sign-in vouches for the other as an *alias*: whichever comes first creates
  the account, and the other finds it and links itself. The Google sign-in
  vouches for the Kairen owner only while Kairen admits the email
  (`KAIREN_ALLOWED_EMAILS`). An identity already linked to another account
  is never merged.
- The first sign-in creates the account, links its identities, connects Kairen
  (when the Kairen identity is among them) with the user's own owner id as the
  connection's subject, and starts an empty profile. Nothing is run by hand
  and nothing in Kairen changes.
- **Kairen keeps the last word on Kairen.** The Kairen connector (and the model
  choice through the Kairen seat) is opened only while the email the Kairen
  identity was linked with is still in `KAIREN_ALLOWED_EMAILS`: a device token
  or a Google sign-in never outlives Kairen's own access.
- Devices (the extension) hold a **Veqi device token** (`veqi_…`, 90 days),
  issued by the Google sign-in or by `POST /api/veqi/v1/auth/token` from a
  signed-in Kairen session. Only its SHA-256 is stored; the user lists and
  signs out devices on `/veqi/settings`.

### Google sign-in

`src/veqi/core/google-signin.ts`, for a device, PKCE-style:

1. The extension keeps a random verifier and opens, with
   `chrome.identity.launchWebAuthFlow`, `GET auth/google/start?challenge=<S256>&redirect_uri=https://<extension id>.chromiumapp.org/veqi`.
2. Veqi redirects to Google with a sealed state (challenge, redirect, nonce,
   10 minutes); Google returns to `GET auth/google/callback`.
3. Veqi exchanges Google's code for an ID token over TLS and checks its
   issuer, audience, expiry, nonce and verified email, then redirects to the
   extension with a sealed one-time code (60 seconds).
4. The extension posts `{ code, verifier }` to `POST auth/google/token`; only
   the verifier that hashes to the challenge redeems it, for a device token.

Nothing is stored for a sign-in: state and codes are sealed (AES-256-GCM)
under a key derived from `VEQI_SECRET` and expire. Only extension redirects
are accepted, only `VEQI_EXTENSION_IDS` when set, and production refuses
every extension until it is set.

### Personality and instructions

Veqi's profile is the only place its personality and instructions live, the
same on every surface. They are edited on `/veqi/settings` (Kairen's page for Veqi,
through `AccountService.updateProfile`) or through Veqi's API (`PATCH
me/profile`); a save sends the profile's `updatedAt` it read (`basedOn`), and
a profile saved since is a conflict (`VeqiConflictError`, 409). Kairen's agent
page for Veqi edits neither: its seat keeps the model only, and the seat takes
no instructions (`seatTakesInstructions`).

Veqi can change its own instructions with the user's consent: Veqi Core
offers `veqi_get_instructions` and `veqi_propose_instructions` on every
surface; the second shows a card (`{ connector: "veqi", type:
"instructions_proposal" }`) the user accepts or dismisses, and accepting saves
the text on the profile unless it changed since the proposal.

Before Veqi had its own profile, Kairen kept the personality and the
instructions on the owner's Assistant seat; they were copied into each
profile while both existed, and Kairen no longer keeps them.

### Memory

- `personal` memories apply everywhere; `app` memories belong to one
  workspace of one connector (a Kairen project) and are only used there.
- Veqi writes memory only through `veqi_remember`, when the user asks or agrees;
  the user reviews, adds and deletes memories on `/veqi/settings`, and the memory
  switch turns off both saving and using them.
- Conversation history is not memory: it stays in its conversation.

### Connectors and permissions (Veqi Connect)

A connector (`VeqiConnector`) is opened per turn on the user's connection and
the turn's context, and returns its rules, its tools and a `finish` hook.

- Every tool declares an access level: `read`, `propose` (a card; nothing
  changes until the user clicks), `write` (creates or changes content),
  `execute` (merges, releases, spending). A level the user did not grant is
  neither offered to the model nor run; a revoked connection is not opened.
- The connector acts as `connection.subject`, the user's own identity in the
  application, under the application's own permissions. The Kairen connector
  goes through `ControlService`, which refuses another owner's project.
- Tool names are unique across connectors; `veqi_` is reserved.
- `recognize(url)` maps a page to its application and workspace, so a shared
  Kairen page in the extension brings that project's tools.

The Kairen tools' levels (`kairenToolAccess`): reads → `read`; cards
(`prepare_mission`, `propose_*`, `show_attention_item`…) → `propose`;
`execute_create_mission`, `execute_answer_decision`, `draw_mockup`… → `write`;
`execute_merge`, `execute_approve_release`, `execute_raise_cost_limit`,
`execute_resume_auto_merge` → `execute`. The `ren-write-access` flag still
gates the `execute_*` tools on top of the grants.

### Orchestration

`VeqiEngine.ask()` opens the conversation, chooses the model (`ModelSelector`),
opens each active connection, and assembles the system prompt in this order:
Veqi's identity → each application's rules (Kairen's rules unchanged, after a
short note on where the user is) → memory rule → web search rule → personality
→ the user's instructions → memories for this context → the shared page
(fenced as data) → where the user is in the application. It then runs the same
bounded loop as before (5 turns, the last without tools, 1 500 output tokens,
90 s).

Veqi's identity (`VEQI_IDENTITY`) is the one place that says who Veqi is,
that it was called Ren, and its honesty rules: never lie or invent, say "I
don't know" rather than guess, and never claim an action no tool confirmed.
An application's rules say what Veqi does there, never who Veqi is.

Web search: when the turn's model can search (`VeqiModel.search`), Veqi offers
`veqi_web_search` on every surface and decides when to use it. The searching
call writes factual notes with their pages (`WEB_SEARCH_SYSTEM`, at most 3
provider searches); its tokens and searches count in the turn's usage, so in
Kairen they are part of the project's `assistant` run. Hosted in Kairen, the
search runs on the model gateway; on Veqi's own service, on Anthropic's web
search tool.

Model choice: `VEQI_MODEL` when set; otherwise the model of the user's Kairen
Assistant seat (the project's seat inside a project), as before.

### Kairen's assistant through Veqi

Every Kairen surface talks to Veqi through `VeqiAssistant`
(`src/veqi/kairen/assistant-adapter.ts`), which maps Veqi's events to
Kairen's frames (`text`, `proposal`, `drawing`, `drawn`, `failure`, `done`).
Kairen's chat, cards, drawings, attention cards, the live voice that speaks
the answers, and cost tracking (each answer is an `assistant` run on the
project with its usage) work as before.

**One thread per project.** A project's thread is the Veqi conversation
`projectThreadId(slug)` (`kairen-project:<slug>`), which the web chat,
WhatsApp and calls all continue: `POST /api/assistant` takes
`{ project, message, pageItem? }` (the message alone: Veqi keeps the thread),
`GET /api/assistant?project=<slug>` returns its last 40 messages, which the
dock loads when it opens the project's one conversation, and the channels
(`ChannelConversationService`) answer on the same conversation. A channel
proves only the owner id: it reaches the owner's existing Veqi account
(`AccountService.find`) and never creates one; an owner Veqi does not know
yet is told to talk to Veqi in Kairen once. What a channel knows beyond the
words (the owner cut a spoken answer off) goes with that turn only, as the
turn's `note`, never into the thread.

Before Veqi kept the project threads, Kairen kept them in
`kairen_ren_conversation_messages`; each was copied into its project's Veqi
conversation, and data migration `0005_drop_kairen_project_threads` dropped
the table.

An idea session is a turn on the session rather than on a project: the
adapter sends the Kairen item `{ kind: "idea_session", id }` with no
workspace, and the Kairen connector opens the session for its owner (another
owner's is not reached). Before the launch it serves the product-partner
rules, the brief, and `update_brief` / `propose_stack` (access `write`);
after it, the launched project's read tools only. No `assistant` run is
stored for a session's turn: its calls are recorded against the owner (and
the launched project) with the purpose `idea_session_turn`.

### Veqi Focus

Veqi Focus (`/veqi`) is Kairen's main conversation space with Veqi, and it
replaces the explorations over time. It is not a second engine: every turn
is a `VeqiEngine.ask()` on the owner's account, through `VeqiFocus`
(`src/veqi/kairen/focus.ts`), served by `/api/veqi/focus/*`
(`src/lib/control-plane/veqi-focus-api.ts`).

- **Conversations.** Each is a Veqi conversation `focus:<uuid>` (surface
  `kairen-focus`), as many as the owner wants. Veqi Core keeps on it what a
  list needs without reading the messages: `pinned`, `answering` (set when a
  turn starts, cleared when it ends; past `until` it ended without saying
  so), `lastAnswer` (its first words, its decisions, its message's seq),
  `readAt`, and `handled` (the cards the owner acted on). A tool can keep
  records with the answer (`ToolOutcome.cards`, stored with `record: true`):
  Focus keeps each drawn screen that way, so a reopened conversation shows
  it again.
- **Effort.** The composer's Simple / Balanced / Complex is the turn's
  `effort`. Veqi Core gives each level its limits (`VEQI_EFFORT_LIMITS`: tool
  turns, output tokens, time, what a tool result may hold) and a note on what
  is expected (`EFFORT_NOTES`); Kairen gives each its model
  (`effortModel`: Haiku / Sonnet / Opus, or GPT-6 Luna / Sol / Astra on the
  provider of the owner's Assistant seat, with low / medium / high effort;
  `VEQI_MODEL_SIMPLE`, `VEQI_MODEL_BALANCED`, `VEQI_MODEL_COMPLEX` override).
  Complex ends within 270 s, under the route's 300 s. Surfaces that name no
  effort keep Veqi's default limits and model.
- **Several projects.** The turn's context is `{ connector: "kairen", item:
  { kind: "focus" }, workspaces: [slugs] }` (`VeqiAppContext.workspaces`).
  The Kairen connector then lends the Assistant's project tools with a
  required `project` argument, so one answer can read and cross several
  projects; `ControlService` still refuses another owner's. The projects the
  owner brought in come first in the rules; the turn's `assistant` run is
  recorded on the first of them (else the first a tool reached). Opening an
  exploration is not offered in Focus.
- **Steps.** A Focus turn asks for `steps`: each tool call is a `step` event
  before it runs, which the thread shows as a line ("Reading
  src/app/page.tsx", `stepLabel`).
- **Answers outlive the page.** `POST chat` runs the turn detached from the
  browser (Next's `after` keeps the function alive): the owner can switch
  conversations, run several at once, or leave; Veqi keeps the answer, the
  list says it is unread (or awaits a decision), and a browser notification
  says so when the page is in the background.
- **Voice.** Veqi's face is the voice control: the call is the same live
  voice as the dock's (`useVeqiVoice`), its delegated questions are sent in
  the open conversation, and what the owner says is transcribed live.

## 3. Veqi's API (v1)

Served at `/api/veqi/v1/*`. Authenticated by
a device token (`Authorization: Bearer veqi_…`) or a Kairen session; a
cookie-authenticated write must come from Kairen's origin or an extension.

| Method | Path | Does |
| --- | --- | --- |
| POST | `auth/token` | Issues a device token (Kairen session only) |
| GET | `auth/google/start`, `auth/google/callback` | Google sign-in redirects (no session) |
| POST | `auth/google/token` | `{ code, verifier, label? }` → a device token |
| GET | `me` | Account, profile, connections, available connectors |
| PATCH | `me/profile` | `personality`, `instructions`, `memoryEnabled` |
| POST | `chat` | `{ message, conversation?, surface?, context? }` → `text/event-stream` of `conversation`, `text`, `card`, `app_event`, `failure`, `done` |
| GET | `conversations`, `conversations/:id` | History, any surface |
| GET/POST/DELETE | `memory`, `memory/:id` | Review, add, forget |
| GET/PATCH | `connections`, `connections/:connector` | Grants, revoke (`status: "revoked"`), restore |
| GET/DELETE | `tokens`, `tokens/:id` | Devices; sign one out |

`context.page` (`url`, `title`, `selection`, `text`) is sent only when the
user shares the page; `context.app` names an application and workspace.

## 4. Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `VEQI_DATABASE_URL` | Kairen's database URL | Veqi's own database; its tables are all `veqi_*` |
| `VEQI_STORE` | `postgres` with a URL, else `memory` | `memory` loses data between invocations: development only |
| `VEQI_MODEL` | none (the Kairen Assistant seat's model) | A configured model id Veqi always answers with |
| `VEQI_GOOGLE_CLIENT_ID`, `VEQI_GOOGLE_CLIENT_SECRET` | Kairen's `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | Veqi's Google OAuth client; none, Google sign-in answers 404 |
| `VEQI_SECRET` | `AUTH_SECRET` | Seals sign-in state and codes; at least 32 characters |
| `VEQI_EXTENSION_IDS` | none: any extension outside production, none in production | Comma-separated extension ids allowed to receive a Google sign-in |
| `VEQI_PUBLIC_URL` | the request's origin | Base of the Google callback URL; set it to the stable domain registered with Google |

**Google Cloud setup.** On the OAuth client Veqi uses, add the authorized
redirect URI `https://<Kairen's domain>/api/veqi/v1/auth/google/callback`
(and `http://localhost:3000/api/veqi/v1/auth/google/callback` for local
development). On previews, set `VEQI_PUBLIC_URL` to a registered domain or
add the preview's exact callback, as for Kairen's own sign-in
(docs/authentication.md). Before production, set `VEQI_EXTENSION_IDS` to the
published extension's id.

The schema applies itself on first use (`veqi` in `kairen_schema_versions`),
with only `CREATE … IF NOT EXISTS` statements.

## 5. Rolling out phase 1

1. Merge with the flag on in QA; check on a preview: Kairen's chat answers,
   cards and drawings show, `/veqi` lists the Kairen connection, the extension
   connects and chats.
2. ✅ Turn `veqi-core` on in production. Since then Kairen's own assistant
   and the flag were removed: Veqi Core is the only engine.

## 5b. Veqi's own service

`src/veqi/service/app.ts` builds Veqi from Veqi Core alone and serves the
same API under the same paths (`/api/veqi/v1/*`, plus `/healthz`), so the
extension only changes the address it talks to. `npm run veqi:build` bundles
it into `dist-veqi/server.mjs` (one file, the Neon driver inside, nothing of
Kairen); `deploy/veqi/Dockerfile` builds an image that runs it on any
container host (`PORT`, default 8080).

| Variable | Purpose |
| --- | --- |
| `VEQI_DATABASE_URL` | Veqi's own Neon database (required) |
| `ANTHROPIC_API_KEY`, `VEQI_MODEL` | Veqi's model (default `claude-sonnet-5-5`) |
| `VEQI_PUBLIC_URL` | The service's address; Google's callback is built on it |
| `VEQI_GOOGLE_CLIENT_ID`, `VEQI_GOOGLE_CLIENT_SECRET`, `VEQI_SECRET` | Google sign-in |
| `VEQI_EXTENSION_IDS`, `VEQI_ENVIRONMENT=production` | Extensions allowed to sign in; production refuses all until listed |
| `KAIREN_URL`, `VEQI_CONNECTOR_SECRET` | Kairen over MCP, and the secret both sides share (32+ characters) |

**Kairen over MCP.** Kairen serves its connector at
`POST /api/veqi/connectors/kairen/mcp` (only with `VEQI_CONNECTOR_SECRET` set
on Kairen too). Each call carries a five-minute
assertion signed by the service (`src/veqi/core/assertion.ts`) naming the
Kairen owner and the email the account was linked with; Kairen checks the
signature, then `KAIREN_ALLOWED_EMAILS` as its own sign-in does, and every
tool still goes through `ControlService`'s ownership checks. The workspace and
the page item travel as `x-veqi-workspace` / `x-veqi-item`; Kairen's rules as
the MCP `instructions`; each tool's access level as `_meta["veqi/access"]`;
cards and drawing events as `_meta["veqi/card"]` / `_meta["veqi/events"]`.
The tools keep their own names, so Kairen's rules read the same.

**What differs from the hosted mode, for now.** The service's turns are paid
by its own `ANTHROPIC_API_KEY` and are not recorded as Kairen runs; a
personality still edited in Kairen is not pulled (the profile Veqi copied is
used, and `PATCH me/profile` edits it); `draw_mockup` over MCP draws from the
screen name and changes asked, without the conversation; the `/veqi` page and
Kairen's own chat still run on the Veqi hosted inside Kairen.

**Cutover, one database for both hosts.**
1. Create Veqi's Neon database; run
   `VEQI_COPY_FROM=<Kairen's database URL> VEQI_DATABASE_URL=<Veqi's> node dist-veqi/copy-database.mjs`
   (upserts every `veqi_*` table: safe to run again).
2. Set Kairen's `VEQI_DATABASE_URL` to Veqi's database and redeploy Kairen:
   from then on both hosts read and write the same accounts, conversations
   and memory. Run the copy once more for what was written in between.
3. Deploy the service with the variables above, register its
   `/api/veqi/v1/auth/google/callback` with Google, and set
   `VEQI_CONNECTOR_SECRET` on both sides.
4. Check `GET /healthz` reports `kairen`, `model` and `google` as `true`; point
   the extension's Kairen URL at the service for Veqi's chat.

## 6. Remaining phases

Each step names what proves it done.

**Phase 2 — Veqi's own sign-in and service**
- ✅ Sign in with Google directly into Veqi (provider `google`, subject the
  Google account id), linked to the `kairen` identity `google_<same id>`, so
  no account is duplicated. Checked by `src/veqi/kairen/google.test.ts`: a
  Google sign-in with no Kairen session gets the same account id as the
  Kairen session, in either order. Remaining for a release: register the
  callback URI and set `VEQI_EXTENSION_IDS` (section 4).
- Sign in to `/veqi` and other web surfaces with Google too (a Veqi session
  cookie on Veqi's own domain), once Veqi has its own service below.
- ✅ Veqi as its own service (section 5b) with its own database and model.
  Checked by `src/veqi/service/service.test.ts`: on the service alone, a
  Google sign-in gets a device token and `GET me` returns the account with its
  Kairen connection; the `veqi_*` tables copied to another database keep the
  same account, its token, memory and conversations. Remaining for a release:
  a host for the container, and the cutover steps of section 5b.
- ✅ Kairen's connector over MCP, Kairen checking a signed assertion and its
  own allowlist. Checked by the same test file: a turn on the service, from a
  Kairen project's page, lists that project's missions through Kairen's MCP
  endpoint.
- Move Kairen's own chat and the `/veqi` page onto the service (Kairen calling
  Veqi's API instead of hosting it), then record the service's usage back as
  Kairen runs. Done when Kairen runs with no `veqi_*`
  access of its own.
- Extract `src/veqi/core` and `src/veqi/service` to their own repository once
  Kairen no longer hosts Veqi.

**Phase 3 — Veqi owns the whole experience inside Kairen**
- ✅ Move the personality editor and the seat instructions to `/veqi`, and
  stop the pull from the Kairen seat. Checked by `src/veqi/kairen/kairen.test.ts`
  (only Veqi's profile reaches the chat, never the seat) and
  `src/veqi/core/accounts.test.ts`; the live voice reads the same profile.
- ✅ Bring idea sessions onto Veqi. Checked by
  `src/veqi/kairen/idea-session.test.ts`: a session's turn runs on Veqi Core
  with the brief's tools, and its thread appears in Veqi's conversations
  under the session's id.
- ✅ Bring the WhatsApp/voice channels onto Veqi conversations, one thread per
  project. Checked by `src/veqi/kairen/kairen.test.ts`: WhatsApp and the web
  chat continue the same Veqi conversation, which the dock reads.
- Screenshots in the extension chat (the model gateway's stream takes text
  only today: add image parts first). Done when "share a screenshot" sends an
  image and Veqi describes it.
- Show Kairen cards in the extension as actionable links (today it says a
  proposal waits in the application).

**Phase 4 — External services**
- Each application exposes an MCP endpoint whose tools carry
  `readOnlyHint`/`destructiveHint`, authenticated as the user (OAuth per
  connection), and is registered in Veqi with `createMcpConnector` (id,
  endpoint, origins, `workspaceOf`). Veqi Core does not change. Done when the
  extension, on a page of that application, offers its tools.
- Connection management for OAuth services (GitHub, Google Workspace,
  Microsoft 365, Atlassian): a `POST connections/:connector/authorize` flow
  storing sealed tokens per connection, revocation calling the provider.
- An embeddable Veqi component (chat, voice, orb) published from Kairen's
  existing components, taking the host's context (`context.app`) and a
  device token; other applications embed it instead of duplicating it.

**Phase 5 — Cross-application workflows**
- With several connectors active in one turn, Veqi already sees every
  application's tools; add workflow memory (a plan kept across turns) and
  confirmations that name the application each action runs in. Done when
  "review feature X in Kairen, fetch its history from GitHub and draft a
  document in Google Drive" runs as one conversation with one confirmation per write.

## 7. Files

| Path | Role |
| --- | --- |
| `src/veqi/core/` | Veqi Core: types, personality, accounts, memory, conversations, connectors, engine, stores, MCP connector |
| `src/veqi/kairen/runtime.ts` | Host composition inside Kairen: store, model selection, connectors |
| `src/veqi/kairen/connector.ts` | The Kairen connector and profile source |
| `src/veqi/kairen/assistant-adapter.ts` | Kairen's `/api/assistant` answered by Veqi |
| `src/veqi/core/api.ts`, `src/app/api/veqi/v1/[...path]/route.ts` | Veqi's API, and its route inside Kairen |
| `src/veqi/service/` | Veqi's own service: composition, Node server, database copy |
| `src/veqi/kairen/mcp-server.ts`, `src/app/api/veqi/connectors/kairen/mcp/route.ts` | Kairen's connector over MCP |
| `scripts/build-veqi-service.mjs`, `deploy/veqi/Dockerfile` | The service's bundle and image |
| `src/app/(app)/veqi/page.tsx`, `src/components/control/veqi-settings.tsx` | Veqi's settings page |
| `extension/src/veqi.ts`, `extension/src/veqi-chat.ts` | The extension's Veqi sign-in and chat |
