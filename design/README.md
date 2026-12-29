# Kairen design system

The source of truth is `src/app/globals.css`. `design/tokens.json` mirrors its
color variables, and `src/app/design-tokens.test.ts` (run by `npm test`) fails
when the two diverge. Change a value in `globals.css`, then update
`tokens.json` to match.

## Themes

- **Light**: the `:root` block.
- **Dark**: the `@media (prefers-color-scheme: dark) { :root { … } }` block,
  following the OS preference. It redefines only some variables; `tokens.json`
  has a `dark` value for exactly those.
- **Ink regions**: `.theme-ink` scopes the dark values onto one element and its
  children inside a light page — the sidebar and the dashboard's AI Factory
  board. Components inside keep using `bg-surface`, `text-foreground`
  and the rest unchanged.

### The owner's theme library

`src/lib/themes.ts` holds the themes the owner can pick: **Light** and
**Dark**, derived from `tokens.json` (Dark takes each `dark` value, else the
`light` one), and the presets of `design/themes.json`, which the owner
cannot edit: light Champagne, Lagoon, Blossom, Citrus, Lavender, Sky, Matcha,
Peach and Mint, dark Midnight Ink, Slate & Jade, Aurora, Neon Dusk, Ember,
Deep Sea, Cosmos, Forest and Sangria. Each
preset combines three hues: one for its surfaces, one for its accent and one
for its glow (the decoration of the canvas gradient and the hero), so no
preset reads as a single color. Each theme sets the same 28 colors
(`THEME_COLOR_KEYS`); `src/lib/themes.test.ts` fails when a preset misses
one, when its text falls under its contrast floor (7:1 body text, 4.5:1
muted and accent text and text on the accent, 3:1 strong borders, white on
`accent-emphasis` at 4.5:1), or when its accent and glow are less than 60°
apart in hue. Add a preset's colors to `themes.json`, never in code.

The owner chooses a **mode** and a **palette per scheme**
(`ThemePreference`): Light mode always shows the light palette (Light,
Champagne, Lagoon, Blossom, Citrus, Lavender, Sky, Matcha, Peach or Mint),
Dark mode the dark one (Dark, Midnight Ink, Slate & Jade, Aurora, Neon Dusk,
Ember, Deep Sea, Cosmos, Forest or Sangria), and
System whichever the device's `prefers-color-scheme` asks for, switching live
when the device does. Without a saved choice it is System with Light and Dark.

`useTheme` (`src/lib/hooks/useTheme.ts`) applies the resulting theme by
writing its colors inline on `<html>` (`--background`, `--surface`, …, plus
`color-scheme`), so they win over `:root` and the dark media query;
`.theme-ink` regions keep their own values. The preference is kept in
localStorage (`kairen.theme`, as JSON) and, once saved, on the owner's record
(`/api/owner/theme`). A palette that names no theme of its scheme (a deleted
preset) gives the built-in one; a single theme id saved before modes existed
reads as that theme in its scheme's fixed mode.

### Skins: Instrument

A skin restyles every screen without changing one: same pages, components,
copy and actions. `design/skins.json` holds its palettes, `globals.css` its
`[data-skin="<id>"]` rules, and the root layout sets `data-skin` on `<html>`.

**Instrument** (flag `instrument-skin`, `feature-flags/instrument-skin.json`;
`FEATURE_FLAG_INSTRUMENT_SKIN=false` turns it off) takes the look of a lab
instrument rack:

- Colors: a cool instrument gray page (`#E9ECF0`, dark `#111419`) with panels
  barely lifted from it, one signal blue accent (`#2A66D6`, dark `#5B8FF0`),
  status colors kept for state only. The sidebar and ink panels are graphite
  (`#1B1F26`) instead of navy.
- Type: IBM Plex Sans for text, IBM Plex Mono for `h1`/`h2`, every
  `uppercase` label (eyebrows, section labels, pills) and every
  `tabular-nums` figure.
- Shape: square corners (`rounded-*` from 2 to 4 px), no card shadow, no
  canvas gradient or glass: the shell is the flat page, the sidebar edged by a
  hairline. Card borders (`surface-border`) are a faint hairline a shade off
  the surface.
- Borderless controls: text inputs, textareas, selects and `.field` have no
  outline; they are a `surface-alt` fill a shade darker than the panel, and
  focus draws a soft accent ring. Secondary buttons and links
  (`border-surface-border-strong`) drop their outline the same way and take
  the `surface-alt` fill. Checkboxes and radios keep their edge.

The skin's palette stands in for the built-in Light and Dark (`themeUnderSkin`,
`applyTheme`): an owner who picked a preset (Champagne, Midnight Ink…) keeps
its colors, with the skin's type and shapes. `src/lib/themes.test.ts` checks
the palettes' contrast like a preset's, and that `globals.css` carries the
same values as `skins.json`.

### Settings overlay

`SettingsPanel` (`src/components/control/settings-panel.tsx`) is opened by the
"Settings" entry of the `AccountMenu` (between the e-mail and "Sign out"),
rendered on `document.body` over a `bg-navy/40` backdrop. Header: "Account"
eyebrow, "Settings" title and a ✕ button (`aria-label="Close settings"`);
then the "Appearance" / "Agency" underline tablist, the scrolling body and a
footer with "Cancel" (`secondary`) and "Save changes" (`primary`).

The Appearance tab has these sections:

- **Mode**: a three-way segmented control (Light, Dark, System) in a
  `rounded-xl border bg-surface p-1` track; the chosen one is
  `bg-accent-soft text-accent-strong`, each `aria-pressed`. Under it one
  `text-muted-foreground` line says what the mode does.
- **Light palette** / **Dark palette**: only the one the mode uses, both in
  System, where the one showing now carries an "In use now" pill. Each is a
  `Card`-like list of the scheme's themes, one full-width button per row
  (`aria-pressed`, `data-theme-card`): three swatches (background, surface,
  accent), the name ("Default" for the built-in theme), the theme's `label`
  and, on the chosen row, the check on `bg-accent`.
- **Current palette · <name>**: the theme showing now: a strip (background,
  surface, accent, success, warning, danger), then a 4-column grid of the 8
  tokens `PALETTE_TOKENS` (background, surface, accent, glow, success,
  warning, info, danger), each a swatch, the token name and its value in
  `font-mono`.

Every change previews at once (`useTheme().setPreference`); "Save changes"
saves the mode and both palettes (POST `/api/owner/theme`) and closes, or
shows an error and stays open when the save fails. Cancel, ✕, a click on the
backdrop and Escape close the panel and put back the preference in force when
it opened. The swatches take their color from the theme's values (inline
`background`), never from a literal in the code.

The Agency tab (`AgencyTab`, `settings-agency.tsx`) is read-only: under a
"Your AI team" section label, one row per role of `AGENCY_ROLES` (Product
Owner, Developer, QA, Code Review, Merge, Release Manager, Business Coach,
Assistant), each a `Link` to `/agents/[role]` (`py-3`, `border-b
border-surface-border`, `hover:bg-surface-alt`) with the 36 px `RoleAvatar`
(`rounded-[10px]`), the role's name (`text-[13px] font-semibold`) and its
`seatModelLabel` line (`text-[11.5px] text-muted-foreground`); a role without
a seat reads "No agent in this seat" with an "Empty" badge
(`bg-warning-soft text-warning-strong`). No form or button: seats are edited
on the role's page. A `bg-surface-alt` note closes the list: the AI team is
global to all projects. Following a row closes the panel like Cancel.

The AI connection tab (`ConnectionTab`, `ai-connection.tsx`) is one sentence
and a `secondary` link to `/settings/connection`.

## AI connection

`/settings/connection` (`AiModeForm`, `AiKeyRow`, `PlanSteps`, `CompatibleService`), eyebrow
"Settings", title "AI connection", has three cards. **Missions**: two
`ChoiceCard`s, "API keys" and "Claude plan". Picking the other one shows its
content at once and the screen's only `primary` button ("Use my Claude plan" /
"Use API keys"); nothing changes before it. API keys: one row per key. Claude
plan: three numbered steps, an `info-soft` note ("Never paste this token into
Kairen."), then the runner's check. **Veqi**: its keys, and a link to its model
and voice. **Another service**: one form for a service that speaks OpenAI's API
(address, key, models) with a `secondary` "Test and save"; read-only when the
deployment sets it.

**Developer setup** (`/projects/<slug>/setup`): four numbered steps in one
card, each with its state (`Done`, `To do`, `To fix`, `Running`, `Not
checked`) and one action. The next step to do carries the only `primary`
button. Once the check has passed, a `success-soft` banner leads to the
project and holds it.

`ChoiceCard` is one option among two or a few: name, one line, and in
`warning-strong` what it lacks ("Needs an OpenAI API key"). An option that
lacks a key stays selectable. Veqi's settings use it for the conversation model
(`VeqiModelEditor`) and the voice (`VeqiVoiceEditor`).

A key row shows where the key comes from: "Set on the deployment" (no field),
"Stored, ends in 9xyz" with Replace and Remove, or a password field with "Test
and save". The key is never shown again.

`PlanWork` (`plan-work.tsx`) is the project banner that lists what waits for an
answer on the Claude plan.

## Art direction

Modern Light Tech, with an electric blue accent, lit by a champagne glow (the
Kairen backdrop and Veqi's orb):

- The page is a cool blue-gray (`background`), cards a white `surface` with a
  soft `shadow-card` shadow; the sidebar and featured boards are navy panels
  (`.theme-ink`).
- Palette (globals.css and `tokens.json`):

  | Token | Light | Dark |
  | --- | --- | --- |
  | `background` | `#F6F8FC` | `#0B1220` |
  | `surface` (cards) | `#FFFFFF` | `#141E2E` |
  | `navy` (sidebar, ink panels) | `#0F172A` | `#0F172A` |
  | `surface-border` | `#E2E8F0` | `#283548` |
  | `foreground` | `#172033` | `#F1F5F9` |
  | `muted` (secondary text) | `#5B6B82` | `#94A3B8` |
  | `accent` | `#2563EB` | `#60A5FA` |

- The accent is electric blue: primary buttons use `accent` (`#2563eb` light,
  `#60a5fa` dark and in `.theme-ink` regions, with `accent-foreground` dark ink
  on the light dark-mode blue); the
  current item uses `accent-soft`. Status colors keep their own meaning.
- `glow` (champagne) is decoration only, never text or state. Page headers
  (`PageHeader`, the project header) sit on the plain page: no background
  image or wave backdrop.
- Veqi is the black orb with a champagne ribbon
  (`public/agents/assistant-mascot.webp`, 512 px, transparent).
- Page titles are `text-2xl sm:text-3xl font-bold tracking-tight`, eyebrows
  `tracking-[0.3em]` uppercase.

## Color roles

Every variable is also exposed to Tailwind as `--color-<name>` (`bg-surface`,
`text-muted-foreground`, …).

| Group | Tokens | Use |
| --- | --- | --- |
| Page | `background`, `foreground` | Page background and body text |
| Surfaces | `surface`, `surface-elevated`, `surface-alt`, `surface-border`, `surface-border-strong` | Cards, menus/popovers/dialogs (elevated), subtle fills, borders |
| Navy (ink) | `navy`, `navy-raised`, `navy-border` | Fixed near-black panels, the same in both themes |
| Glow | `glow` | The brand's champagne light: decoration only |
| Text | `muted`, `muted-foreground` | Secondary text |
| Accent | `accent`, `accent-strong`, `accent-soft`, `accent-foreground`, `accent-emphasis` | Primary actions; `accent-strong` is text on dark, `accent-emphasis` a filled accent under white text |
| Status | `success`, `warning`, `info`, `danger` with `-soft` (tint), `-strong` (text on the tint) | State; `danger` also has `danger-border`, `success` has `success-emphasis` |

The solid brand/status colors (`navy*`, `success`, `warning`, `info`, `danger`
and the `-emphasis` fills) stay the same in dark mode because components paint
them under white or navy text. `danger*` light values use `oklch()`.

## Other tokens

- `radius`: `16px` (`--radius`).
- `shadow-card`: the soft shadow under `Card`, `Stat` and the project header.
- Fonts: `--font-sans` (Inter) and `--font-mono` (JetBrains Mono).
- Typed text (PR #884, `globals.css`, `@layer base`): `textarea` and every
  text `input` (all but checkbox, radio, range, color, file, button, submit
  and reset) are `color: var(--foreground)`, not the color inherited from
  their container, which a muted caption or card would turn gray. Being
  layered, a field's own text utility still wins. Text on
  `--input-background` (`var(--surface-elevated)`) uses `--input-foreground`
  (`var(--foreground)`), resolved with it so the pair keeps its contrast
  inside an ink region.
- Overflowing text fields (PR #1051, `@layer base`): `textarea {
  overflow-y: auto; }`, so a field that caps its height (`max-height`, e.g. the
  Assistant composer's `max-h-[calc(6lh+1rem)] … overflow-y-auto`) scrolls its
  content with a vertical scrollbar instead of clipping it; short content
  shows none.
- Card text (PR #1028): `.card-premium` sets `color: var(--foreground)`, so text
  without its own color inherits the card's: `--foreground` sits on the same
  `--surface` in light, dark and navy regions, never dark on navy.

See [responsive.md](responsive.md) for layout breakpoints.

## Language

These screens' strings are in English, with the exact copy given in their
sections below:

- PR #637: the exploration list (filter tabs "Open", "Mine", "Converted",
  "Set aside"), the exploration badges ("Thinking…", "Deep analysis…",
  "Failed"; "Your turn", "Draft ready", "Analysis proposed", "Saved as idea"),
  the Mission/Marathon path chooser and the "▸ Split into several missions
  (MVP plan)" disclosure.
- PR #639: the legacy missions screen tiles (`control-center.tsx`), the
  Backlog row actions ("Open an exploration", "Launch a mission") and the
  agent page (section titles, seat editor, recommendations, task-preview
  notice).
- PR #651: the notification panel ("Mark all as read"), and the Assistant
  dock and chat: Veqi's opening message ("You have N things waiting on you")
  and the attention card's "Already handled".
- PR #638: the Unblock button ("Unblock", formerly "Diagnose"; "Opening…"
  while pending), the unblock plan card ("Unblock plan", "High confidence" /
  "Medium confidence" / "Low confidence", "Cause: ", "Evidence", "Action: ",
  "Questions to settle", "Apply" / "Applying…", "Prepare the follow-up
  mission" / "Drafting…", "View the diagnosis →") and its stale-plan reasons.
  The exploration path chooser's copy was already English (PR #637: "How do
  you want to proceed?", "Classic mission", "Marathon"); PR #638 pins it with
  a test that fails on accented French characters and renames "Mission
  classique" to "Classic mission" in the page's code comment.

## Component patterns

Names are those of the components in `src/components/control/`. Colors always
come from the tokens above (`bg-info-soft`, `text-accent-strong`, …).

The Modern Light Tech sweep of the Missions list, Releases (Deliverables),
Backlog and Workflows screens (Mission #355) sits behind the
`modern-light-tech` feature flag (`feature-flags/modern-light-tech.json`, off
by default; `FEATURE_FLAG_MODERN_LIGHT_TECH=true` turns it on). The sections
below describe those screens with the flag on; each page reads the flag
(`modernLightTechEnabled()`) and passes `modern` to the components, which keep
their previous markup and classes while it is off.

### Composer microphone (`DictationButton`, every composer)

The microphone sits outside the text field, immediately left of the submit
action (PR #846, #845, #847): each composer calls `useVoiceInput({ label })`
and renders `<DictationButton dictation={voice} />` as the sibling just
before its submit button, in the same row.

| Composer | Row | Submit | Dictation label |
| --- | --- | --- | --- |
| New mission (`forms.tsx`) | `ml-auto flex items-center gap-3`, after the `hidden text-[11px] text-muted sm:inline` "⌘/Ctrl + Enter" hint | "Send to Kairen" (`primary`) | "Dictate your request" |
| Exploration question (`QuestionForm`, `explore.tsx`) | `flex flex-wrap items-center gap-3` | the form's `submitLabel` (`primary`) | "Dictate your question" |
| Exploration draft request (`DraftForm`, `explore.tsx`) | `flex flex-wrap items-center gap-3` | `submitLabel`, default "Create the mission" (`primary`) | "Dictate what to build" |
| Idea → mission (`idea-detail.tsx`) | `flex items-center gap-2` | "Create mission" (`primary sm`) | "Dictate the request" |
| Assistant chat (`assistant-chat.tsx`) | `flex shrink-0 items-center gap-1 pb-0.5` beside the field, after `VeqiVoiceButton` when there is a conversation | the round "Send" button | "Dictate your message" |
| Pocket capture (`capture.tsx`) | `flex items-center gap-2` | "Explore" and the other capture actions | "Dictate your capture" |
| Provide instruction (`provide-instruction.tsx`) | `flex shrink-0 items-center gap-2` | "Send to Claude Code" (`primary sm`) | "Dictate your instruction" |

The button (`src/components/speech/DictationButton.tsx`) is `inline-flex h-8
w-8 items-center justify-center rounded-full border transition-colors
disabled:cursor-not-allowed disabled:opacity-40`, at rest `border-surface-border
bg-surface text-muted-foreground hover:bg-surface-alt hover:text-foreground`,
with the microphone icon (`h-4 w-4`), a stop icon (`h-3.5 w-3.5`) while it
listens and a `motion-safe:animate-spin` ring while it waits.

### Badges

- Status colors (`ui.tsx`): one map, `STATUS_TONES`, from the seven semantic
  states to token classes (`badge`, `dot`, `fill`); `MISSION_STATUS_TONE`
  sorts each mission state into one of them without renaming any state.

  | Tone | Classes | Mission states |
  |---|---|---|
  | In progress | `bg-accent-soft text-accent-strong`, dot `bg-accent` | in_progress, testing |
  | Completed / Success | `bg-success-soft text-success-strong`, dot `bg-success` | merged, ready_for_release, released |
  | Blocked / Failed | `bg-danger-soft text-danger-strong`, dot `bg-danger` | blocked |
  | Review / Warning | `bg-warning-soft text-warning-strong`, dot `bg-warning` | review |
  | Exploration / Analysis | `bg-info-soft text-info-strong` (the violet tint), dot `bg-info` | refining |
  | Ready to merge | `border-success bg-surface text-success-strong`: the success hue as an outline, set apart from the filled Completed tint | ready_to_merge |
  | Pending / Not started | `bg-surface-alt text-muted-foreground`, dot `bg-muted` | inbox, ready, cancelled |

  `StatusToneBadge` paints a tone (pill `rounded-full border px-2 py-px
  text-[11px] font-semibold`, an `aria-hidden` dot, then the label, never color
  alone); `StatusBadge` is it with the mission's `STATUS_LABELS` text.
  `ProgressBar` takes the same `tone` for its fill (`bg-accent` by default, on a
  `bg-surface-alt` track).
- `Tabs` (`ui.tsx`): `role="tablist"` of `role="tab"` links or buttons
  (`tabClass`): selected `bg-accent-soft text-accent-strong` with
  `aria-selected`, others `text-muted-foreground hover:bg-surface-alt
  hover:text-foreground`. `Table`: `th` muted uppercase 11 px, cells divided by
  `border-surface-border`, rows `hover:bg-surface-alt`; `label` sets its
  `aria-label`, `scroll={false}` drops the `overflow-x-auto` wrapper for a
  table that fits by hiding columns. `Card` takes `labelledBy` (its
  `aria-labelledby`); `CardHeader` takes `id` for that title and an optional
  `icon`, shown in a `h-8 w-8 rounded-lg` tile (`iconTone`, accent tint by
  default) with a `text-base` title; its action wraps under the title when
  the row is too narrow. `StatusToneBadge` passes other attributes
  (`data-testid`, `title`) to the pill.
- `ExplorationActivityBadge` (`explore.tsx`): what an exploration is doing now,
  nothing when idle. Pill `inline-flex items-center rounded-full px-2 py-px
  text-[11px] font-semibold`: `bg-accent-soft text-accent-strong` with a
  `WorkingDot` while working ("Thinking…", "Deep analysis…"), and
  `bg-danger-soft text-danger-strong` for "Failed".
- `ExplorationNextActionBadge` (`explore.tsx`): what the exploration expects
  next ("Your turn", "Draft ready",
  "Analysis proposed", "Saved as idea"), nothing when nothing is. Same pill
  shape, `bg-info-soft text-info-strong`. Shown in the Explorations list and
  in the Status cell of an exploration row in the Overview's In motion table.

### State banners

- `ExplorationStateBanner` (`explore.tsx`), at the top of a closed
  exploration, with `role="status"`: `flex flex-wrap items-center
  justify-between gap-3 rounded-xl border border-surface-border px-5 py-3`.
  Set aside (`status="archived"`): `bg-surface-alt`, `text-sm` text with a
  `font-semibold` lead and `text-muted-foreground` rest; the reopen action goes
  in as children. Became a mission (`status="converted"`): `bg-accent-soft`,
  `text-sm font-semibold text-accent-strong` link "Became Mission #N". Renders
  nothing while the exploration is open.
- The stale design-system warning on the Overview is a row of the Needs your
  attention strip (category "Design system", the PR numbers in the
  explanation) with a `primary` `ActionButton` "Create update mission"
  (`size="sm"`); see "Overview command center".
- Sample-prompt notice (`PromptText`'s `notice`, `agent-setup.tsx`), inside
  the Developer's "Task template" preview, above the text: `<p role="note">`
  `mx-3.5 mb-2 rounded-lg bg-info-soft px-2.5 py-2 text-[11.5px] leading-snug
  text-info-strong`, with a `font-semibold` lead ("Example: a made-up
  mission."), then "This text is never sent. For a real mission, the <role>
  receives its title, specification and branch, followed by your instructions
  for this seat."

### Explorations page and list

`app/(app)/explorations/page.tsx` ("Explorations", across all projects) and
the project Explore tab share `ExplorationList` (`exploration-list.tsx`),
inside a `Card`. Its toolbar is `flex flex-col gap-3 border-b
border-surface-border px-5 py-3 sm:flex-row sm:items-center
sm:justify-between`.

- Filter tabs: `<div role="tablist" aria-label="Filter explorations"
  className="flex flex-wrap gap-1">` with one `role="tab"` button per
  `EXPLORATION_FILTERS` entry (`exploration-filters.ts`): "Open", "Mine",
  "Converted", "Set aside", default "Open". Each tab is `rounded-lg
  px-2.5 py-1 text-xs font-medium`, active `bg-accent-soft
  text-accent-strong` (`aria-selected`), others `text-muted-foreground
  hover:bg-surface-alt hover:text-foreground`, followed by its count in `ml-0.5
  text-[11px] opacity-80`.
- Title search: `type="search"`, placeholder "Search by title", visible only
  to screen readers as a `sr-only` label; `h-8 w-full min-w-0 rounded-lg border
  border-surface-border-strong bg-surface px-2.5 text-xs text-foreground
  focus:border-accent focus:outline-none sm:w-56`. It ignores case and accents.
- Rows: `<ul role="tabpanel" className="divide-y divide-surface-border">`; each
  row a `Link` `flex flex-col items-start justify-between gap-2 px-5 py-3
  hover:bg-surface-alt sm:flex-row sm:gap-3`. The title is `truncate text-sm
  font-medium text-foreground` with `#number` in `text-muted-foreground`; the
  line below is `mt-0.5 text-xs text-muted-foreground` (project name on the
  global page, questions, relative time, Mission #N). On the right,
  `ExplorationActivityBadge`, `ExplorationNextActionBadge` and a status pill
  `rounded-full bg-surface-alt px-2 py-0.5 text-[11px] font-medium
  text-muted-foreground` ("Open", "Became a mission", "Set aside").
- Empty: an `EmptyState`; with a search, "No exploration matches this search".

### Idea Lab library and detail

`app/(app)/idea-lab/page.tsx` ("Idea Lab", in the main navigation after
"Ideas") renders `IdeaLabLibrary` (`idea-lab.tsx`) inside a `Card`, with the
Explorations list's toolbar, search field and row classes.

- Toolbar: a theme `<select>` ("All themes", then the themes the inspirations
  carry) and a search field (placeholder "Search ideas, summaries, notes")
  over core idea, summary and note, ignoring case and accents; both inputs
  `h-8 … rounded-lg border border-surface-border-strong bg-surface text-xs`
  with `pointer-coarse:min-h-11`.
- Semantic toggle (flag `idea-lab-launch`, when `semanticSearch` is passed):
  next to the search field, the PushToggle's checkbox label (`flex
  items-center gap-2 text-xs font-medium text-foreground
  pointer-coarse:min-h-11`, checkbox `h-4 w-4 accent-accent`) reading
  "Semantic search". On, the search no longer narrows by text: once typing pauses
  the inspirations are ranked by similarity of meaning to the query, most
  similar first, those without an embedding after them; the theme filter
  still narrows. "Ranking…" or the failure reason shows under the toolbar in
  `text-xs text-muted-foreground`.
- Rows, newest first: the core idea (`text-sm font-medium`, "Not analyzed
  yet" in `text-muted-foreground` before analysis), the note, author and age,
  the themes as `ThemeTag` pills (`bg-info-soft text-info-strong`) and an
  `InspirationStatusBadge`: Received `bg-surface-alt`, Processing
  `bg-accent-soft`, Analyzed `bg-success-soft`, Partial `bg-warning-soft`,
  Failed `bg-danger-soft`, each with its `-strong` text.
- Empty: "No inspiration yet", or "No inspiration matches these filters".
- Detail (`/idea-lab/[id]`, `IdeaLabDetailView` in `idea-lab-detail.tsx`):
  `Card`s with a `CardHeader` for "Original post" (link opening in a new tab,
  and the note), "Summary", "AI tech" and "Hook reason" (two columns from
  `lg:`) and "Transcript"; an uncertain analysis adds a `bg-warning-soft
  text-warning-strong` note, a failed one a `bg-danger-soft
  text-danger-strong` status with the last error.

### Idea Lab concepts

`app/(app)/idea-lab/concepts/page.tsx` ("Concepts", linked from the Idea Lab
header with a small `ButtonLink`) renders `IdeaLabConcepts`
(`idea-lab-concepts.tsx`): one `Card` per concept, status new first.

- Header: title (`text-sm font-semibold`), one-liner, the type as an
  `bg-info-soft text-info-strong` pill and a `ConceptStatusBadge`: New
  `bg-accent-soft`, Go `bg-success-soft`, Later `bg-warning-soft`, Rejected
  `bg-danger-soft`, each with its `-strong` text.
- Body: a `dl` (two columns from `lg:`) with Problem, Target, Value
  proposition, MVP, Monetization and Competitors; the six scores as
  `bg-surface-alt` tiles reading "n/5"; the source inspirations as links to
  `/idea-lab/[id]`, labelled by their core idea.
- Footer (`bg-surface-alt`): the decision taken and its reason, then
  `ConceptDecisionForm` (`concept-decision-form.tsx`): a one-line "Reason"
  input and Go (primary), Later (secondary), Rejected (danger) small
  buttons, `pointer-coarse:min-h-11`. Without a reason the form shows the
  error through `ActionResult` and saves nothing.
- Launch (flag `idea-lab-launch`), in the footer above the decision form: a Go
  concept not launched yet shows a small primary `ActionButton` "Launch as a
  project" (`pointer-coarse:min-h-11`); a launched one shows instead the
  `text-xs text-muted-foreground` line "Launched as a project: Open project →",
  the link `font-medium text-accent-strong hover:underline` to
  `/projects/<slug>`. New, Later and Rejected concepts show neither.
- Empty: "No concept yet".

### Idea Lab settings

`app/(app)/idea-lab/settings/page.tsx` ("Settings", linked from the Idea Lab
and Concepts headers with a small `ButtonLink`) renders `IdeaLabSettings`
(`idea-lab-settings.tsx`): two `Card`s with a `CardHeader` and a count, and a
third for the Instagram history import while the flag `idea-lab-launch` is on.

- Preferences: one row per preference (`divide-y divide-surface-border`,
  `px-5 py-3.5`) holding `PreferenceForm` (`idea-lab-settings-forms.tsx`): a
  kind `<select>` (Likes, Dislikes, Constraint, `sm:w-32`), the statement
  input and a small secondary Save, then a small danger Delete
  (`ActionButton` with a confirm). Under it, in `text-[11px]
  text-muted-foreground`, the concept it was learnt from and its age. Inputs
  share the library toolbar's `h-8 … rounded-lg border
  border-surface-border-strong bg-surface` with `pointer-coarse:min-h-11`;
  the row stacks below `sm:`. Empty: "No preference yet".
- Themes: `ThemeListForm`, a `font-mono` textarea with one theme per line and
  a small primary "Save themes", its result through `ActionResult`.
- Instagram history (flag `idea-lab-launch`; without the flag the page passes
  no `importHistory` and the card is not rendered): a `Card` whose
  `CardHeader` (title "Instagram history", no count) explains that the posts
  of the "Ideas" collection join the queue and those already received are
  skipped, then `HistoryImportForm` (`idea-lab-settings-forms.tsx`), a
  `space-y-3 px-5 py-4` form:
  - label `block text-xs font-medium text-muted-foreground` reading
    "saved_collections.json (in your_instagram_activity/saved of the export)";
  - a required file input (`accept=".json,application/json"`,
    `aria-invalid` when the error names the `export` field), `block w-full
    min-w-0 text-base text-foreground file:mr-3 file:rounded-lg file:border
    file:border-surface-border-strong file:bg-surface-alt file:px-2.5
    file:py-1.5 file:text-xs file:text-foreground pointer-coarse:min-h-11
    sm:text-xs`;
  - right-aligned (`flex justify-end`) a submit button
    `cx(buttonClass("primary", "sm"), "pointer-coarse:min-h-11")` reading
    "Import", "Importing…" and disabled while pending;
  - the result through `ActionResult`.

### Notification bell and panel

`NotificationCenter` (`notification-center.tsx`), rendered beside the logo at
the top of the desktop sidebar (`align="start"`: its panel opens rightwards,
`left-0`) and in the mobile header's controls (default `align="end"`,
`right-0`). The desktop header that held the bell and a Ren search field
(PR #767) was removed in PR #1015: searching goes through Veqi. A
`<details className="group relative">`.

- Bell (`<summary>`): `relative flex h-9 w-9 cursor-pointer list-none
  items-center justify-center rounded-full text-muted-foreground
  hover:bg-surface-alt hover:text-foreground pointer-coarse:h-11
  pointer-coarse:w-11`, with `aria-label` "Notifications" or "Notifications, N
  unread" and a `h-5 w-5` SVG.
- Unread count (`data-unread-count`, only above 0): `absolute -right-0.5
  -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full
  bg-accent-emphasis px-1 text-[10px] font-bold leading-none text-white`,
  "99+" above 99.
- Panel: `absolute right-0 top-full z-30 mt-2 w-80 max-w-[calc(100vw-2rem)]
  rounded-xl border border-surface-border bg-surface-elevated p-1.5
  shadow-lg`. Header `flex items-center justify-between gap-2 px-2.5 py-1.5`
  with `text-xs font-semibold text-foreground` "Notifications" and a "Mark all
  as read" button `rounded-md px-1.5 py-1 text-xs font-medium
  text-accent-strong hover:bg-surface-alt disabled:cursor-not-allowed
  disabled:text-muted pointer-coarse:min-h-11` (disabled at 0 unread). The
  list is `max-h-96 overflow-y-auto`; empty, `px-2.5 py-3 text-sm
  text-muted-foreground` "No notifications yet.".
- Item: a `Link` `flex items-start gap-2 rounded-lg px-2.5 py-2 text-sm
  hover:bg-surface-alt pointer-coarse:min-h-11` (`data-read`). Unread:
  `bg-accent-soft font-medium text-foreground` with a `mt-1.5 h-2 w-2 shrink-0
  rounded-full bg-accent` dot and an `sr-only` "Unread"; read:
  `text-muted-foreground` with a `bg-transparent` dot. The date is a `<time
  className="block text-xs font-normal text-muted-foreground">`.
- `PushToggle` (`push-toggle.tsx`), at the bottom of the panel when push is
  passed: `border-t border-surface-border px-2.5 py-2`; a `<label className="flex
  items-center gap-2 text-xs font-medium text-foreground
  pointer-coarse:min-h-11">` around a checkbox `h-4 w-4 accent-accent
  disabled:cursor-not-allowed` and the text "Browser notifications". Below it,
  when push is unavailable or something failed, `mt-1 text-xs
  text-muted-foreground` gives the reason (server not configured, browser
  without push support, notifications blocked, could not turn on/off). The
  checkbox is disabled in those cases and while an action is pending.

### Exploration detail page

- Header (compact, not sticky, no action buttons): `flex flex-col gap-3
  border-b border-surface-border pb-3 sm:flex-row sm:items-start
  sm:justify-between`; breadcrumb `text-[11px] font-semibold uppercase
  tracking-widest text-muted-foreground` ("Explore / Exploration #N"), title
  `h2` `mt-1 truncate text-xl font-semibold tracking-tight text-foreground`,
  then a status line `mt-1.5 flex flex-wrap items-center gap-2 text-xs
  text-muted-foreground`: status pill (`rounded-full bg-surface-alt px-2
  py-0.5 text-[11px] font-medium`: "Open", "Set aside" or "Became a
  mission"), `ExplorationNextActionBadge`, `ExplorationActivityBadge` and
  "Started …". The only extra is a discreet "Decide ↓" anchor to `#decision`
  (`rounded-lg border border-surface-border px-2.5 py-1.5 text-xs
  font-semibold text-accent-strong`), shown only when the exploration is open
  and the Explorer has answered. The page has no "Converted to" link in the
  status line.
- `NextStepPanel` (`explore.tsx`), directly under the conversation and its
  composer: the only action area of the page. A `Card` with `id="decision"`
  and a 2 px accent border (`border-2! border-accent!`); header `border-b
  px-5 py-3.5` with the "Next step" title (`text-sm font-semibold`), the
  state badge (`bg-info-soft text-info-strong` pill) and an explanation line
  (`text-xs text-muted-foreground`); body `space-y-4 p-5`. Its state
  (`nextStepState`) follows converted > kept as idea > drafting > draft ready >
  no draft; a set-aside exploration shows no panel.
  - No draft: explanation, `DirectionField` (labelled, with dictation), primary
    "Draft the mission", secondary "Keep as idea", ghost "Set aside" aligned
    right.
  - Drafting: `WorkingDot` + "The Explorer is drafting…"; the other actions are
    locked by `DecisionLock`.
  - Draft ready: "Draft ready" badge; "Mission" label and the draft title
    (`text-base font-semibold`); "What to build — the Product Owner reads only
    this, not the conversation" with the request clamped to about 6 lines
    (`max-h-[8.5rem] overflow-hidden`, a bottom fade `bg-linear-to-b
    from-transparent to-surface`) and a "Show all" toggle; two columns from
    `sm` (`sm:grid-cols-[1.4fr_1fr]`): acceptance criteria on the left,
    expected areas as `code` chips (`rounded bg-surface-alt px-1.5 py-px
    font-mono`) then out of scope on the right; "Mockup carried: …" when a
    mockup is carried; an always-visible mode row (`rounded-xl bg-surface-alt
    px-3.5 py-3`): `MissionModeSelect` pre-selected with the recommendation, a
    `bg-info-soft` "Recommended: <mode>" pill and its rationale (without a
    recommendation: the default mode, no label); an actions row (`border-t
    pt-4`): primary "Create the mission" (it submits the draft form through the
    `form` attribute), secondary "Edit draft" (expands the full fields in
    place, `aria-expanded`), and on the right secondary "Keep as idea" and
    ghost "Set aside"; then a collapsible "▸ Redraft — with a direction for
    the Explorer (optional)" (`<details>`), noting that the direction also
    applies to "Keep as idea". Drafting and creating the mission stay two steps.
  - Kept as idea: "Saved as idea" badge; a `bg-info-soft text-info-strong`
    banner "Saved in Ideas with the Explorer's summary. You can still create
    the mission from here." with an "Open idea →" link to `/ideas/<id>`;
    "Create the mission" (or "Draft the mission" without a draft) and ghost
    "Set aside"; no "Keep as idea". "Keep as idea" (`SaveIdeaButton`) refreshes
    the page instead of leaving it.
  - Converted: the panel is replaced by one `ExplorationStateBanner`
    (`bg-accent-soft`) "Converted to Mission #M" with "The Product Owner is
    refining it; follow it on its mission page." and an "Open mission →" link.
  - Responsive: below `sm` the page is one column and the panel's buttons are
    `w-full`; every button carries `pointer-coarse:min-h-11`.
- Path chooser (`PathDecision`, `explore.tsx`), under the composer on an open
  exploration the Explorer has answered, when the Marathon panel is available
  (flag `marathon`, not a diagnosis; otherwise the Next step panel shows
  directly). With no draft, plan or marathon brief, one `Card` with
  `id="decision"` and the 2 px accent border: header "How do you want to
  proceed?" and "Pick a path: nothing has started yet.", then a
  `role="radiogroup"` (`aria-label="How do you want to proceed?"`)
  of two equal selection cards (`grid grid-cols-1 gap-3.5 sm:grid-cols-2`, each
  a `label` `rounded-xl border border-surface-border-strong px-4 py-4
  hover:border-accent` with a native radio, a `text-sm font-bold` title, a
  `text-xs text-muted-foreground` sentence and an uppercase `bg-info-soft
  text-info-strong` tag): "Classic mission" ("A focused feature, reviewed at
  each step (spec, QA, review).", tag "Specified · tracked step by step") and
  "Marathon" ("A large new piece, built alone by an agent over long runs,
  validated by CI.", tag "Autonomous · long runs"); footer "Select a card to
  show the next step." (`text-xs text-center`). Picking a card launches
  nothing: it shows that path. Once a path is picked, or already taken (the
  most recent of a draft or plan → Classic mission, a brief → Marathon), the
  chooser is one `text-xs` line "Path: <path> · Change" and only that
  path's panel follows: the Next step panel (with the MVP plan folded inside
  it) or the Marathon panel. "Change" reopens the two cards; it is local state
  only.
- `MvpPlanPanel` (`mvp-plan.tsx`, flag `mvp-plan`), never a top-level block on
  an open exploration: at the bottom of the Next step panel, in a `<details>`
  (`rounded-xl border border-surface-border px-3.5 py-2.5 text-xs`) "▸ Split
  into several missions (MVP plan)", closed unless the exploration already has
  a plan (not on a diagnosis). A converted exploration whose plan created
  missions shows the panel on its own. A `Card` with `id="plan"`; header `border-b px-5 py-3.5`, "MVP
  plan" (`text-sm font-semibold`) and a `text-xs text-muted-foreground` line
  saying the Explorer cuts the agreement into ordered missions created at once.
  - No plan: "Direction for the plan" (`VoiceTextarea`, the `FIELD` classes)
    and primary "Draft an MVP plan"; while it runs, `WorkingDot` + "The
    Explorer is planning the missions…" and the panel's other actions are
    locked by `DecisionLock`.
  - Plan ready: "The MVP" summary textarea, then an `<ol className="space-y-3">`
    of items (`rounded-xl border border-surface-border`, `opacity-60` when left
    out): a `<details>` summary with the number, the title and "after 1, 2" /
    "can start first" (`text-xs text-muted-foreground`), opening on Title,
    "What to build", acceptance criteria and "After" (earlier numbers); a
    "Keep in the plan" checkbox row under a `border-t`. Then the mockup picker,
    a `bg-surface-alt` mode row ("For every mission of the plan"), primary
    "Create N missions" (disabled below 2 kept) and a collapsible "▸ Redraft the
    plan".
  - Created in part (a mission was refused): the list with each created
    mission's link and "not created" for the rest, and primary "Create the N
    missions left".
  - Converted: "MVP plan · N missions created", the list linking each mission,
    and "Open the missions →"; the Next step panel is not shown.
- `MarathonPanel` (`marathon-brief.tsx`, flag `marathon`), the Marathon path
  of the chooser (no Next step or MVP plan panel beside it). A `Card` with `id="marathon"`; header "Marathon brief"
  and a `text-xs text-muted-foreground` line on what a marathon is.
  - No brief: "Direction for the brief" and primary "Write the marathon
    brief"; while it runs, `WorkingDot` + "The Explorer is writing the brief…"
    under `DecisionLock`.
  - Brief: one `rounded-xl border` item per section, a `<details>` with the
    title, a "Yours" pill (`bg-info-soft text-info-strong`) on a section the
    owner edited or revised and "Empty" (`text-warning-strong`) on an empty
    one; open, the section's hint, its text in a monospace textarea with
    secondary "Save", and an instruction field with secondary "Revise". A
    revision the Explorer proposes opens its section (`border-accent`, a
    `bg-accent-soft text-accent-strong` "Revision to review" pill) on a diff: a
    `pre` (`bg-surface-alt font-mono text-[12px]`) with one row per line,
    added lines `bg-success-soft text-success-strong` after a `+`, removed
    ones `bg-danger-soft text-danger-strong line-through` after a `−`, then
    primary "Accept" and ghost "Discard". Then a
    `bg-surface-alt` row with secondary "Challenge the brief" and the critic's
    findings as a list; the launch form under a `border-t` (model select,
    turns per run, continuations, three columns from `sm`) with primary
    "Launch the marathon"; and a collapsible "▸ Write the brief again".
  - Launched: "Marathon #N launched" with "Open the marathon →"; the Next step
    panel is not shown. The mission page shows a "Marathon · continuation u/n"
    pill (`bg-accent-soft text-accent-strong`) and no mode switch.
- `AnalysisLauncher` (deep analysis) sits below the panel as a collapsed card:
  "Deep analysis" (`text-[13px] font-semibold text-muted-foreground`), a help
  sentence and a ghost "Open ▸" button. Its form (and `AnalysisProposalCard`'s)
  shows the ceiling as a `$`-prefixed number field (default $5) between
  secondary "−" and "+" buttons (`pointer-coarse:min-h-11`) that move it by
  one dollar per click, disabled at $1 and at the maximum.
- `SetAsideButton`: `buttonClass("ghost", "sm")`, the third exit of the panel,
  under the shared `DecisionLock`.
- `JumpToLatest` (`explore.tsx`), placed at the end of the page content: the
  page scrolls to its end on arrival when the exploration has messages. Once
  the owner is about a screen-height above the end it floats a `<button
  aria-label="Jump to latest">`: `fixed bottom-6 right-6 z-20 flex min-h-11
  min-w-11 items-center justify-center gap-1.5 rounded-[var(--radius)] border
  border-surface-border bg-surface-elevated px-4 text-xs font-semibold
  text-accent shadow-lg hover:text-accent-strong`, with a `↓` and the text
  "Jump to latest" in `hidden sm:inline` (only the arrow below `sm:`).
- Assistant thread "Jump to latest" (`assistant-chat.tsx`, the same
  `JumpToLatest` given a `scrollRoot`): the thread follows the stream only
  while the owner is within `FOLLOW_THRESHOLD_PX` (100 px) of the bottom of the
  dock's `overflow-y-auto` element (`data-assistant-scroll`); further up the
  position stays and the button appears. Clicking it, scrolling back within
  100 px, or sending a message scrolls to the bottom and follows again. The
  button sits in `pointer-events-none sticky bottom-2 z-10 flex h-0 items-end
  justify-end` inside that element, with `pointer-events-auto flex min-h-11
  min-w-11 items-center justify-center gap-1.5 rounded-[var(--radius)] border
  border-surface-border bg-surface-elevated px-4 text-xs font-semibold
  text-accent shadow-lg hover:text-accent-strong` (no `fixed`, so it stays
  under the `z-20` sheet and the `z-30` header and notification panel).
- `DirectionField` (`explore.tsx`), in the Next step panel above
  "Keep as idea" and "Draft the mission" (`DecisionActions` shares its value
  with both): `w-full space-y-1`, label `block text-xs font-semibold
  text-foreground` "Direction for the Explorer" followed by `(optional)` in
  `font-normal text-muted-foreground`, then a `VoiceTextarea` (`rows={2}`,
  `dictationLabel="Dictate a direction"`) with the `FIELD` classes
  `w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2
  text-base text-foreground focus:border-accent focus:outline-none sm:text-sm`
  plus `resize-y pr-12`. The text is sent with either action.
- Messages: `px-5 py-4`; human messages `bg-surface-alt/60`, analyses
  `bg-accent-soft/20`; metadata `text-[11px] text-muted-foreground`; message
  body `text-[13px] leading-6`.
- `CollapsibleHistory`: older messages folded behind a `text-xs font-medium
  text-accent-strong hover:underline` button "Show N earlier messages" ("Show
  1 earlier message" for one).
- `ReadFiles`: files the Explorer read, folded in a `<details>` ("Read: N
  files", `text-[11px] text-muted-foreground`), each file a
  `rounded bg-surface-alt px-1.5 py-px font-mono` `<code>`.
- `DiagnosisDossier`: on an exploration opened by Diagnose, above the
  conversation, the blocker dossier folded in a closed `<details>`
  ("Blocker dossier — Mission #N · PR #P at <sha> · N characters",
  `rounded-[var(--radius)] border border-surface-border bg-surface-alt/60
  px-5 py-3 text-xs text-muted-foreground`), opening on a note that it is
  data, not instructions, an "Open the mission →" link, the sections cut to
  fit, and the dossier as plain text in a `pre` (`max-h-96 overflow-auto
  whitespace-pre-wrap break-words rounded bg-surface font-mono text-[11px]`).
- `mockup-frame.tsx`: the mockup container is capped at `max-h-60`.

### Delete an exploration (`DeleteExplorationDialog`, `explore.tsx`)

The owner deletes an exploration for good from its page (PR #709), behind a
confirmation (PR #724), in the pattern of `ArchiveProjectDialog`: nothing is
removed until they confirm.

- Trigger: `buttonClass("danger", "sm")` "Delete", `aria-haspopup="dialog"`,
  `pointer-coarse:min-h-11`. When the exploration cannot be deleted
  (converted to a mission, or kept as an idea: `view.canDelete` false), the
  same button is `buttonClass("secondary", "sm")` "Can’t delete", with the
  reason in its `title`.
- Dialog: `<dialog role="alertdialog">` `m-auto w-[calc(100%-2rem)] max-w-md
  rounded-2xl border border-danger-border bg-surface-elevated p-0
  text-foreground shadow-xl backdrop:bg-black/40 sm:w-full
  dark:backdrop:bg-black/60`; the body `space-y-3 p-5`, the title `text-base
  font-semibold text-foreground` "Delete exploration?", then **Exploration #N
  · title**, "This permanently removes:" and a `list-disc space-y-1 pl-5
  text-sm` list: "its conversation (N messages), with its mockups and
  drafts;" and "N attached images, deleted from storage." (or "no image: none
  is attached."), then `text-xs text-muted-foreground` "There is no undo; to
  keep it readable, set it aside instead."
- Footer: `flex items-center justify-end gap-2 border-t border-surface-border
  bg-surface-elevated p-4` with Cancel (`secondary sm`) and "Delete
  permanently" (`danger sm`; "Deleting…" while it runs, "Try again" after an
  error), both `min-h-11 min-w-11`. Escape and Cancel do nothing while the
  request runs. An error shows in a `role="alert"` `rounded-lg border
  border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-strong`
  block and the dialog stays open; on success the page goes to the project's
  explorations.
- Refused deletion: the title is "This exploration cannot be deleted", a
  `role="alert"` `space-y-1 rounded-lg border border-surface-border
  bg-surface-alt px-3 py-2 text-xs text-foreground` block gives the reason and
  "Deleting it would break the link from its mission or idea back to it.
  Nothing was changed." (`text-muted-foreground`), and the only button is
  "Close".

### Workflows control center (`workflows.tsx`, `/workflows`)

Workflows replaced the Missions board as the main screen of the sidebar and
mobile header: `MAIN_NAV` (`nav-items.ts`) lists "Focus with Veqi",
"Dashboard", "Agents", "Projects", "Workflows" (`/workflows`, icon
`workflows`), "Idea Lab", "Customers"; there is no "Missions" entry. The
page (`workflows/page.tsx`) is `space-y-4 px-4 py-6
sm:px-6 lg:px-8 lg:py-8`, with `PageHeader` (eyebrow "Control center", title
"Workflows"), then in order: `WorkflowMetricCards`, `WorkflowTypeTabs`,
`WorkflowFilterBar`, and a `grid grid-cols-1 gap-4
lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start` holding a `min-w-0
space-y-4` main column (`AttentionList`, `WorkflowPipeline`,
`ActiveWorkTable`) and the `WorkflowInsights` side column. Filters live in the
address (`type`, `project`, `status`, `agent`, `priority`, `q`,
`attention=1`; empty ones are left out).

- `WorkflowMetricCards`: `<ul aria-label="Workflow metrics" className="grid
  grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">`; each card is `min-w-0
  rounded-xl border px-4 py-3` with the figure `text-2xl font-semibold
  tabular-nums`, the label `truncate text-xs font-medium text-foreground` and
  the hint `truncate text-[11px] text-muted-foreground`. Tones: default
  `border-surface-border bg-surface` (figure `text-foreground`); `attention`
  ("Requiring my attention") `border-accent bg-accent-soft` (figure
  `text-accent-strong`); `convert` ("Ready to convert") `border-warning
  bg-warning-soft` (figure `text-warning-strong`). The two emphasised tones add
  `border-2` and `data-emphasis="true"`. Cards: "Total active work", "Requiring
  my attention", "Active missions", "Active explorations", "Ready to convert",
  "Blocked".
- `WorkflowTypeTabs`: `<div role="tablist" aria-label="Work type"
  className="flex flex-wrap items-center gap-1">` of `role="tab"` links "All
  work", "Missions", "Explorations", styled by the shared `tabClass`; the
  current one carries `aria-selected="true"` and `aria-current="page"` and is
  `bg-accent-soft text-accent-strong`, the others `text-muted-foreground
  hover:bg-surface-alt hover:text-foreground`.
- `WorkflowFilterBar`: `flex flex-col gap-3 lg:flex-row lg:items-end
  lg:justify-between`. Left, `grid grid-cols-2 gap-2 sm:grid-cols-3 lg:flex
  lg:flex-wrap lg:items-end` with a `role="search"` GET form (`col-span-2 …
  sm:col-span-3 lg:col-span-1`, label `text-[11px] font-medium
  text-muted-foreground` "Search", input `h-8 min-w-0 rounded-lg border
  border-surface-border-strong bg-surface px-2 text-xs font-normal
  text-foreground focus:border-accent focus:outline-none lg:w-72`) and four
  `FilterSelect`s: "Project", "Status", "Agent / Owner", "Priority". Right,
  `flex items-center gap-2`: "Only my attention" (`buttonClass("primary", "sm")`
  when on, `"secondary"` when off, `aria-pressed`) and, when any filter is
  set, "Clear" (`buttonClass("ghost", "sm")`).
- Badges shared by the lists. `TypeBadge` ("Mission" / "Exploration"): `rounded-md
  border border-surface-border bg-surface-alt px-1.5 py-0.5 text-[11px]
  font-medium text-foreground`. `ProjectBadge`: `max-w-32 truncate rounded-full
  bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-strong`.
  `StatusPill`: a `StatusToneBadge` (dot and label) in the shared status
  palette: `exploring` exploration, `waiting_input`, `needs_decision`,
  `ready_to_convert` and `in_review` warning, `queued` pending, `in_progress`
  in progress, `ready_to_merge` ready to merge, `blocked` failed. Labels (`WORKFLOW_STATUS_LABEL`): Exploring, Waiting
  input, Needs decision, Ready to convert, Queued, In progress, In review,
  Ready to merge, Blocked.
- `AttentionList`: a `Card`, `CardHeader` "Needs my attention" with a count;
  empty state "Nothing needs your attention." Rows are `divide-y
  divide-surface-border`, each `flex flex-col gap-2 px-5 py-3 transition-colors
  hover:bg-surface-alt lg:flex-row lg:items-center lg:gap-3` (`data-attention=<reason>`): a `min-w-0 lg:w-1/3`
  block with the title link (`block truncate text-sm font-medium
  text-foreground hover:underline`) and the next step (`truncate text-[11px]
  text-muted-foreground`); `flex flex-wrap items-center gap-1.5 lg:w-1/3` with
  the type, project and status badges; the message `min-w-0 flex-1 text-xs
  text-muted-foreground`; and the call to action,
  `buttonClass("primary", "sm")` plus `shrink-0 whitespace-nowrap`.
- `WorkflowPipeline`: a `Card`, `CardHeader` "Pipeline from exploration to
  delivery". `<ol className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-2
  lg:grid-cols-5">`, one `li` per stage (`WORKFLOW_STAGES`, `data-stage`):
  `min-w-0 rounded-xl border border-surface-border bg-surface-alt p-2`; header
  `mb-2 flex items-center justify-between gap-2 px-1` with an `h3` `truncate
  text-xs font-semibold text-foreground` and a count chip `rounded-full
  bg-surface px-1.5 py-px text-[11px] font-semibold tabular-nums
  text-muted-foreground`. At most `PIPELINE_ITEM_LIMIT` (3) items per stage,
  each a link `block rounded-lg border border-surface-border bg-surface px-2
  py-1.5 hover:border-surface-border-strong` with a `line-clamp-2 text-xs
  font-medium text-foreground` title and a `block truncate text-[11px]
  text-muted-foreground` project; beyond that `mt-1.5 px-1 text-[11px]
  text-muted-foreground` "+ N more".
- `ActiveWorkTable`: a `Card`, `CardHeader` "Active work" with a count; empty
  state "No active work matches these filters." The shared `Table` (its own
  `overflow-x-auto` scroller, uppercase muted header, rows divided by
  `border-surface-border` and `hover:bg-surface-alt`) with `min-w-[56rem]
  text-xs`, the first and last cells padded `pl-5`/`pr-5`, and an `sr-only`
  caption "Active work"; columns "Work item", "Type", "Project",
  "Status", "Agent/Owner", "Next step", "Updated", "Priority", "Actions". Cells: the title link
  `max-w-64` (`text-sm font-medium`, truncated), next step `max-w-56 truncate
  text-muted-foreground`, updated `whitespace-nowrap text-muted-foreground`.
  Priority chip `rounded-full px-2 py-0.5 text-[11px] font-medium capitalize`:
  `urgent` `bg-danger-soft text-danger-strong`, `high` `bg-warning-soft
  text-warning-strong`, others `bg-surface-alt text-muted-foreground`. Action:
  `buttonClass("primary", "sm")` with the attention call to action, otherwise
  `buttonClass("secondary", "sm")` "Open".
- `WorkflowInsights`: `<aside aria-label="Workflow insights"
  className="space-y-4">`, four `Card`s, a side column of `20rem` from `lg:`:
  - `WorkflowHealthCard` "Workflow health": status chip in the header action,
    a `StatusToneBadge`: Healthy success, At risk warning, Critical failed. Body
    `space-y-3 p-4`: a `role="img"` stacked bar `flex h-2 w-full overflow-hidden
    rounded-full bg-surface-alt`, then a legend (`flex items-center gap-2
    text-xs`, `h-2 w-2 shrink-0 rounded-full` dot, count `tabular-nums`,
    percentage `w-9 text-right tabular-nums text-muted-foreground`). Stage
    colors (`BUCKET_COLOR`): Exploring `bg-info`, Ready for mission
    `bg-warning`, In progress `bg-accent`, In review `bg-accent-emphasis`,
    Ready to merge `bg-success`, Blocked `bg-danger`.
  - `ExplorationFunnelCard` "Exploration funnel": `grid grid-cols-2 gap-2 p-4`
    of `min-w-0 rounded-lg bg-surface-alt px-3 py-2` tiles, figure `text-xl
    font-semibold tabular-nums text-foreground`, label `text-[11px]
    text-muted-foreground`: "Exploring", "Awaiting decision", "Ready to
    convert", "Converted, last N days".
  - `AgentWorkloadCard` "Agent workload": rows `space-y-3 p-4`; name `truncate
    text-xs font-medium text-foreground`, count `tabular-nums
    text-muted-foreground`, then `MeterBar` (`h-2 w-full rounded-full
    bg-accent-soft`, fill `bg-accent`). An agent with at least 2 items and
    `WORKLOAD_HEAVY_PERCENT` (50) % of the total gets a "Heavy load" chip
    `rounded-full bg-warning-soft px-1.5 py-px text-[11px] font-medium
    text-warning-strong`. Empty state "No agent has active work."
  - `RecentActivityCard` "Recent activity": `divide-y divide-surface-border`
    rows `flex items-start justify-between gap-3 px-5 py-2 text-xs`, link
    `text-foreground hover:underline`, time `shrink-0 whitespace-nowrap
    text-muted-foreground`. Empty state "No recent activity."

### Origin and conversion links (exploration ↔ mission)

- Mission page (`missions/[number]/page.tsx`): the breadcrumb is `text-[11px]
  font-semibold uppercase tracking-widest text-muted-foreground`, "Missions"
  (link) "/ Mission #N". A mission born from an exploration appends "
  · Origin: " and a link "Exploration #N" to `/projects/<slug>/explore/N`,
  styled `hover:text-foreground` (it inherits the breadcrumb's muted color).
  Without an exploration nothing is added.
- Exploration page (`explore/[number]/page.tsx`): the status line only says
  "Became a mission"; the single link to the mission is the banner below.
- `ExplorationStateBanner` banner (`explore.tsx`), for a converted exploration
  (it takes the Next step panel's place):
  `role="status"`, `flex flex-wrap items-center justify-between gap-3
  rounded-xl border border-surface-border bg-accent-soft px-5 py-3`, with
  `text-sm font-semibold text-accent-strong` "Converted to Mission #M", a
  `text-xs` sentence and an "Open mission →" link (`hover:underline`). A set-aside exploration shows `bg-surface-alt`
  instead, "Set aside." (`font-semibold`) and "This exploration is closed;
  nothing is being built from it." (`text-muted-foreground`).

### Mission detail heading (`MissionHeading`, `control-center.tsx`)

Replaces the former description block on `missions/[number]/page.tsx`; it
receives `title`, `summary` (`mission.spec?.summary`) and `request`
(`mission.request`).

- Title: `<h2 className="mt-1 text-xl font-semibold tracking-tight
  text-foreground">`.
- Short summary: `<p className="mt-1 max-w-[70ch] text-sm leading-relaxed
  text-pretty break-words text-muted-foreground">`, the first 3 sentences
  (`firstSentences`) of the spec summary, or of the request when there is no
  summary. Neither: no paragraph, the title stands alone. The fixed
  `max-w-[70ch]` cap keeps the text in a comfortable reading column (about
  70 characters per line) on wide screens instead of stretching across the
  column.
- Original request, when the request is not blank: `<details className="mt-2
  w-full min-w-0 text-sm text-muted-foreground">` closed by default, with a
  `<summary className="cursor-pointer select-none hover:text-foreground">`
  "Original request" and a `<div className="mt-2 whitespace-pre-line
  break-words rounded-lg border border-surface-border px-3 py-2">` holding the
  full request text. It spans the full content width (PR #870); only the
  short summary keeps the `max-w-[70ch]` cap.

### Mission timeline (`mission-timeline.tsx`, `TimelineTrack`)

The mission's six stages (Spec, Dev, QA, Review, Merge, Release;
`TIMELINE_STAGES`) as a
row of agent cards, with what the selected stage produced in a pane below.

- Row: `<ol className="flex gap-3 overflow-x-auto border-b
  border-surface-border p-3">`; each stage is an `<li className="relative
  min-w-[12.5rem] flex-1">` holding a `<button aria-pressed>` card `flex
  h-full w-full items-center gap-3 rounded-lg border p-2.5 text-left
  focus-visible:outline-2 focus-visible:-outline-offset-2
  focus-visible:outline-accent`: `border-accent bg-accent-soft` when
  selected, else `border-surface-border bg-surface hover:bg-surface-alt/60`.
- Portrait (PR #682): `RoleAvatar` at `RAIL_AVATAR_SIZE = 56`, `relative
  bg-surface ring-2 ring-offset-2 ring-offset-surface` plus the state's
  `STEP_RING` (`done` `ring-success`, `current` `ring-accent`, `blocked`
  `ring-danger`, `pending` `ring-surface-border-strong`, `skipped`
  `ring-surface-border`); `opacity-70` pending, `opacity-50 grayscale`
  skipped. The opaque `bg-surface` and its `relative` stacking keep any line
  from showing through the avatar, and the line between stages runs between
  the cards, never under a portrait. Beside it: the stage label `font-mono
  text-[10px] font-semibold uppercase tracking-wider text-muted-foreground`,
  the agent's first name `text-sm font-semibold`, the role `truncate text-xs
  text-muted-foreground`, and the status `line-clamp-2 text-[11px]
  break-words` (`text-success-strong` done, `text-accent` in progress,
  `text-danger-strong` blocked, `text-muted-foreground` pending or skipped).
- Progress gauge (`segmentStates`): between two cards a `absolute -right-3
  top-1/2 h-0.5 w-3` segment, `bg-success` out of a done stage once the next
  one is reached, `bg-accent` out of the stage in progress, `bg-surface-border`
  elsewhere.
- Animation (PR #773): the stage in progress carries a `WorkingDot` (`absolute
  -right-1.5 -top-1.5 inline-flex rounded-full bg-surface p-1`), a halo
  behind its portrait (`absolute -inset-1.5 rounded-[9px] bg-accent/20
  motion-safe:animate-timeline-halo`: `timeline-halo 2.4s ease-in-out
  infinite`, opacity 0.35 → 0.8 and scale 0.94 → 1.06) and the
  `.stage-card-running` border: a conic gradient of `--accent` turning round
  the card (`stage-spin 2.4s linear infinite` on `--stage-angle`), fill
  `--surface` (`--accent-soft` with `.stage-card-selected`), `box-shadow: 0 0
  14px color-mix(in oklab, var(--accent) 25%, transparent)`. A done card is
  `.stage-card-done`: border `color-mix(in oklab, var(--success) 55%,
  transparent)`, breathing `stage-glow 3.2s ease-in-out infinite` between 6 px
  and 14 px of green glow. Every animation runs only under
  `prefers-reduced-motion: no-preference` (`motion-safe:` for the halo); the
  colors stay the same. (The end fade of PR #1031 is not in the current
  code.)
- Detail pane (PR #1123): `min-w-0 px-5 py-5` (`data-detail-region`,
  `aria-label="Stage detail"`), no fixed height and no scroll: it grows to fit
  the selected stage, and long sections fold into closed disclosures instead of
  scrolling. Every stage's detail stays rendered (`space-y-3`), the unselected
  ones `hidden`, `aria-hidden` and `inert`, so only the selected one takes
  part in layout. "Select a stage to see what it produced." before any. Date rail (PR #1022): a step
  whose day (`dayLabel`, "Oct 26", UTC) differs from the previous step's is
  preceded by one `flex items-center gap-2 font-mono text-xs
  text-muted-foreground` line, the day then a `h-px flex-1 bg-surface-border`
  rule (`aria-label="Date: Oct 26"`), so each day shows once.

**QA's screenshots** (`outcomes.tsx`, `Screenshots`), when QA opened the
application: under the verdict's summary, a grid of 2 columns, 3 from `sm:`,
each image `aspect-[8/5] object-cover object-top rounded-lg border`, opening
full size, with a caption in `text-[11px]` read from the file's name.

### Critical question before Autopilot (`panels.tsx`, `DecisionCard`; Mission #430, PR #1115)

Behaviour, not a new component. Before an Autopilot mission's first Developer
run, the Product Owner may ask one critical question (budget, priority,
deadline or scope; checked once per mission). With one, the mission blocks on
a decision of kind `autopilot_question` and shows the ordinary `DecisionCard`
(`panels.tsx`), labelled **"Before Autopilot starts"** with the `?` icon
(`DECISION_KIND`), whose `DecisionForm` offers two options, "Answer and start"
and "Cancel mission", with free text allowed (`allowFreeText`) for the
answer; its context reads "Autopilot is about to start Mission #N. Answer this
<topic> question to start it with your answer, or cancel the mission." Answering
starts the Developer with the answer; cancelling cancels the mission. With no
question the check is recorded and the mission is handed over at once, with
nothing shown. No new token or style: the card keeps the warning decision look.

### Diagnose button (`diagnose-button.tsx`, `DiagnoseButton`)

Shown on the mission page (`missions/[number]/page.tsx`) under the
`DecisionCard` of an open decision the mission is blocked on (`canDiagnose`);
the card and the button sit in a `space-y-2` wrapper.

- `<form className="inline-flex flex-col items-start gap-1">` holding a
  `type="submit"` button `cx(buttonClass("secondary", "sm"),
  "pointer-coarse:min-h-11")` and an `ActionResult` with `errorsOnly`.
- Label "Unblock" (formerly "Diagnose", same display conditions, flag or
  not); "Opening…" while pending (button `disabled`).
- On success the action navigates to the new exploration; on failure the error
  shows under the button as `role="alert"` `text-xs text-danger-strong`.

### Continue in Claude Code (`claude-code-handoff.tsx`, `ClaudeCodeHandoff`)

First item of the mission header's action column (above the mode switch and
"Cancel mission"), for a mission that is not finished, of a project connected
to a GitHub repository.

- A `DismissibleDetails className="group relative"` menu (`outside-dismiss.tsx`):
  a click or focus outside it closes it. The `summary` is
  `buttonClass("secondary", "sm")` with `pointer-coarse:min-h-11`, showing
  the Claude logo (`/brand/claude.svg`, `h-4 w-4`, `alt=""`) and the chevron
  of the account menu, no visible text; `aria-label` and `title` "Continue in
  Claude Code".
- The panel is the account menu's (`bg-surface-elevated rounded-xl
  border-surface-border p-1.5 shadow-lg`, `w-72`, right-aligned) with two
  links, each a `text-sm font-medium` title over a `text-xs
  text-muted-foreground` line:
  - "In the terminal" → `claude-cli://open?repo=…&q=…`, "Opens Claude Code in
    your clone of owner/repo. Run claude there once first."
  - "On the web ↗" (new tab) → `https://claude.ai/code?repositories=…&prompt=…`,
    "Opens claude.ai/code on owner/repo."
- Footer `text-[11px] text-muted-foreground`: "The prompt carries the mission,
  its branch and what is in the way. Read it, then send it."
- The prompt (`lib/control-plane/claude-code-handoff.ts`) is at most 4,500
  characters; neither link sends it on its own.

### Unblock plan card (`unblock-plan-card.tsx`, `UnblockPlanCard`)

Behind the `unblock-plan` flag. On a diagnosis exploration, under the Explorer
message carrying the latest plan; on the mission page, in summary (`summary`)
between the `DecisionCard` and the Unblock button, with a "View the
diagnosis →" link (`font-medium text-accent-strong hover:underline`).

- `<section aria-label="Unblock plan">` `mt-3 rounded-[var(--radius)]
  border border-surface-border bg-surface-alt/60 px-4 py-3 text-xs
  text-muted-foreground`; heading "Unblock plan" `text-[11px]
  font-semibold uppercase tracking-wide text-foreground`.
- Confidence chip `rounded-full px-1.5 py-px text-[11px] font-medium`: high
  "High confidence" `bg-success-soft text-success-strong`, medium "Medium
  confidence" `bg-warning-soft text-warning-strong`, low "Low confidence"
  `bg-danger-soft text-danger-strong`.
- "Cause: " (`text-[13px] leading-6 text-foreground`), "Evidence"
  (`list-disc`, left out in summary), "Action: " with the action label,
  rationale and the instructions in a `rounded bg-surface px-3 py-2` block
  under "Instructions sent to the developer" (another_round) or "What the
  follow-up mission must do" (follow_up_mission).
- Action labels: another_round "Give the developer one more round",
  refresh_base "Update the base branch and restart", retry_agent "Restart the
  agent", follow_up_mission "Open a follow-up mission", merge_as_is "Merge as
  is (by you, on GitHub)", cancel "Cancel the mission", needs_human "For you
  to decide".
- "Apply" ("Applying…" while pending): `ActionButton` primary `sm`; cancel
  asks "Cancel the mission?". follow_up_mission has no "Apply": "Prepare the
  follow-up mission" ("Drafting…"; same button, confirmed with "Draft the
  follow-up mission? You will review it in the diagnosis, and nothing is
  created until you click "Create the mission".") drafts the mission in the
  diagnosis and opens it; once the draft waits there, the card says "The
  follow-up mission's draft is waiting in the diagnosis: review it, then
  create the mission with "Create the mission"." (in summary before that:
  "The follow-up mission is being prepared in the diagnosis: you will review
  its draft before creating it."; otherwise "Kairen drafts the mission first;
  you review it and create it yourself.").
  merge_as_is ("Kairen never merges: the decision is yours." then the
  manual-merge note) and needs_human ("Questions to settle") have no button.
  A stale plan shows its reason as `role="status"` `text-warning-strong` and
  no button: "This diagnosis's decision no longer exists.", "The decision has
  already been settled: this plan no longer applies.", "The mission is no
  longer blocked on this decision.", "The pull request head changed since the
  diagnosis (<sha> → <sha>): run Unblock again." (a missing SHA shows as
  "none"), "The <action> action does not answer a <kind> decision.", "The
  decision does not offer the <option> option.".

### Provide instruction panel (`provide-instruction.tsx`, `ProvideInstruction`)

On the mission page, under the `DecisionCard` (and the Unblock button) of the
open correction_limit or agent_failure decision the mission is blocked on
(`canProvideInstruction`, `domain/instruction-thread.ts`); never for
clarification, split, cost_limit or knowledge_update. Keyed by the decision,
so a new blocker starts a fresh form.

- `<section aria-label="Provide instruction">` `rounded-[var(--radius)]
  border border-surface-border-strong bg-surface-alt p-4`; title "Provide
  instruction" `text-xs font-bold uppercase tracking-wide` after a
  `h-1.5 w-1.5 rounded-full bg-accent` dot; description `text-[13px]
  text-muted-foreground`.
- Textarea (`aria-label="Instruction for Claude Code"`, 7 rows, `min-h-36
  max-h-56 rounded-xl border-surface-border-strong bg-surface`) with a
  `N / 4000` counter bottom right (`text-warning-strong` past 90 %).
- "Attach a file" (only with a Blob store): a dashed
  `border-surface-border-strong bg-surface` label with a paperclip, and "One
  file · images or PDF, up to 25.0 MB". The picked file previews in a
  `max-w-sm rounded-xl` row: 40 px thumbnail (the image, or "PDF"), name,
  dimensions and size (upload progress while it uploads), a round × remove
  button. A refused type or size shows inline as `role="alert"`
  `text-danger-strong` with a `border-danger-border` row.
- Footer: the hint "Sent as this round's instructions; Claude Code starts a
  new run from PR #N[ with the file attached]." and "Send to Claude Code"
  (`buttonClass("primary", "sm")`, "Sending…" while pending), disabled until
  an instruction is typed, while the file uploads or is refused, and after
  sending.
- "Comments" thread (`border-t border-surface-border`, count on the right):
  "You" (`bg-accent-emphasis`) for the owner's instructions and "Claude Code"
  (`bg-navy-raised`, "CC") for the runs reported since, each with its
  relative time. Once the block is answered, the thread alone stays on the
  page with "The instructions you sent Claude Code to unblock this mission,
  and its runs since."

### Missions board (`control-center.tsx`) — replaced by Workflows

Replaced as the main screen by the Workflows control center above: the
sidebar and mobile header no longer have a "Missions" entry. The components
below are still rendered by the legacy `/missions` page (not linked from the
navigation); a project's own Missions tab is unchanged. Do not build new
screens on them.

- `MissionStats`: four tiles in `grid grid-cols-2 gap-3 lg:grid-cols-4`
  (`aria-label="Mission totals"`), each `flex items-center gap-3 rounded-xl
  border border-surface-border bg-surface px-4 py-3 shadow-card` with a `h-9 w-9
  rounded-lg bg-surface-alt` icon holding a `h-2.5 w-2.5` dot, a
  `text-lg font-semibold leading-6 tabular-nums` figure and a `text-xs
  text-muted-foreground` label. Tiles and dots: "Awaiting your decision"
  (`bg-warning`, figure `text-warning-strong`), "Blocked" (`bg-danger`,
  `text-danger-strong`), "No movement for > `STALE_AFTER_HOURS` h"
  (`bg-muted`, `text-warning-strong`), "Shipped this week" (`bg-success`).
  A tone applies only when the figure is above 0.
- `MissionsBoard`: `flex gap-3 p-4`. A column with missions is `min-w-[170px]
  flex-1 basis-0 rounded-xl border border-surface-border bg-surface-alt/50
  p-2`, its header a `h-2.5 w-2.5` dot from `COLUMN_DOT` (`inbox` `bg-muted`,
  `refining` `bg-info`, `ready` `bg-accent`, `in_progress` `bg-warning`,
  `review` `bg-info`, `ready_to_merge` `bg-success`), the label and a count
  chip `rounded-md bg-surface px-1.5 py-px text-[11px] font-semibold
  tabular-nums`. An empty column is collapsed (`data-collapsed="true"`):
  `w-10 shrink-0 flex-col items-center` with a `0` chip and its label in
  `[writing-mode:vertical-rl]`. No mission in any column: one `EmptyState`
  "No missions in the pipeline" (with what makes missions appear) instead of
  the columns.
- `MissionBoardCard`: header row `flex min-w-0 flex-wrap items-center gap-x-2
  gap-y-1`; its `StatusBadge` (`px-1.5 py-px text-[10px]`) is shown only when
  the status differs from the column. Then `#number` (`font-mono text-[11px]`)
  next to the title (`text-sm font-semibold leading-5`, `break-words`); the
  footer is `border-t border-surface-border pt-2 text-[11px]
  text-muted-foreground` with the relative update time and `PR #N` link in
  `font-mono`, `ml-auto`.

### Agents: the flow (`agent-flow.tsx`, `/agents`)

The page opens on the flow; `?view=list` ("List") keeps one card per role
(`AgentsTeam`) with its spend and the period switch. "Agents" is the second
entry of the "Workspace" navigation group.

- One `Card`: the orchestrator on top (a "Rules" badge, Ava's portrait, a
  closed `<details>` "The rules it follows"), then the path, then the legend.
- The path is three stages, "Define", "Build and check", "Ship"
  (`FLOW_STAGES`, `agents/flow.ts`): a numbered dot, the title, the count of
  missions and **one hairline** (`h-px bg-surface-border`) that runs into the
  next stage. No boxes inside the card, no arrows between portraits, no dashed
  or colored line: the way back is a line of text, "Anything to fix goes back
  to Marcus". Each stage ends with one such line.
- A node is the whole portrait (`RoleAvatar`, 72 px wide, 2:3), the first
  name, the role, a `NatureBadge`, the model line and the current mission. An
  agent at work has a `ring-2 ring-accent` around its portrait.
- The three stages stand side by side from `@4xl` (container query); below,
  they stack and each node becomes a row, its portrait on the left.
- "When you ask" lists the agents outside the path, with 48 px portraits.
- `NatureBadge` (`agent-nature.tsx`) says what really runs: "Autonomous"
  (accent), "Specialist" (info), "Rules" (neutral), "Simulated" (warning), "Not
  seated" (neutral). It reads the seat the work takes
  (`AgentRuntime.runningSeats`), which on a Claude plan may differ from the
  saved one.

### Agent page (`agent-detail.tsx`, `/agents/[role]`)

A header (portrait, first name, `NatureBadge`, model line) and three link tabs
(`?tab=`): "Setup" (default), "Runs", "Performance".

- **Setup** (`agent-setup.tsx`): a strip "Receives / Produces / Hands to", then
  two columns from `lg:`. Left: "Prompt" (Kairen's role, locked, then the
  owner's instructions, then what the settings add, as sent), "Skills" and
  "Knowledge" (`agent-library.tsx`). Right: "Engine" (`SeatEditor`, which
  stacks below `@lg`) and "Tools and limits".
- **Skills and knowledge** come from one library for the whole team
  (`agents/library.ts`): an article is written once, given to several agents
  with checkboxes, and turned on or off agent by agent. It is edited in place,
  under its row. Deleting asks first, since it removes it for everyone. Under
  each given article, its effect (`agents/article-effect.ts`): "Too early to
  tell: 2 of the 5 merged missions needed", then the missions sent back by QA
  or review with it and before it, with a pill ("Fewer sent back", "More sent back", "No difference").
- **Suggested skills** (Developer only, `skill-learning.ts`): a card above
  "Skills" with each suggestion's title, reason, the missions it was seen on,
  its full text, then "Give it to Marcus" (`secondary`), "Edit first" and
  "Dismiss" (`ghost`). "Look for repeated defects" asks now; its empty state
  says what it costs. The Agents page links to a waiting suggestion.
- **Runs** (`agent-runs.tsx`): the last 25 runs, each with its mission, what it
  concluded, its duration and a state pill.
- **Performance** (`agent-performance.tsx`): the figures below and the
  recommendations.

### Agent page KPI tiles (`agent-performance.tsx`)

`Kpi`: `rounded-xl border px-3.5 py-3`; label `text-[11px] font-semibold
uppercase tracking-wide text-muted-foreground`, value `text-xl font-semibold
tabular-nums`, optional `detail` (`text-[11px]`) and `gauge` (a `h-1
rounded-full bg-accent-soft` track with a `bg-accent` fill). Plain tiles use
`border-surface-border`; `muted` tiles (the run tiles: "Average run duration",
"Average turns per run", "Permission denials", "Run failure rate") use
`border-transparent bg-surface-alt`. The grid is `grid content-start gap-3 p-5
sm:grid-cols-2 xl:grid-cols-3`.

The page's copy is in English (PR #639): the cards "Performance · Last 7 days"
and "Recommendations" (empty: "No recommendations"; unavailable: "Unavailable",
"Usage unavailable"), a recommendation's "To do: " lead and "Tune the seat →"
link, and the seat editor's "Seat" heading.

Trends and period (`agent-performance.tsx`, `charts.tsx`, `control-center.tsx`):

- `PeriodSwitch`: `<nav aria-label="Usage period" className="inline-flex
  rounded-lg border border-surface-border bg-surface-alt/60 p-0.5">` of links
  "24h", "7d", "30d" (`USAGE_PERIODS`), each `rounded-md px-2 py-0.5
  text-[11px] font-medium transition-colors`; the current one
  (`aria-current="true"`) is `bg-surface-elevated text-foreground shadow-sm
  dark:ring-1 dark:ring-surface-border-strong`, the others
  `text-muted-foreground hover:text-foreground`. The default period is "7d"
  (`DEFAULT_USAGE_PERIOD`, "Last 7 days"; its link has no `?period=`); the
  others link to `/agents/<role>?tab=performance&period=24h|30d`. It sits beside the
  tabs, on "Performance" only.
- `Sparkline` (`charts.tsx`): `role="img"`, `flex h-9 items-end gap-[2px]`
  overridable by `className`; one thin column per bucket, `min-w-0 flex-1
  rounded-t-[2px]`, `bg-accent/30` and the latest `bg-accent`; a bucket with no
  data is an empty gap (`data-gap`). Each column has a `title` tooltip. In a
  `Kpi` with `trend` it is `h-8 w-full` in a `dd mt-2`.
- `ChangeBadge`: `inline-flex items-center gap-1 whitespace-nowrap text-[11px]
  font-medium tabular-nums`, "↓ 12%" against the previous period. A move in the
  good direction is `text-success-strong`, the wrong one `text-danger-strong`,
  no change `text-muted-foreground` ("→"). `better="down"` by default (cost);
  `better="up"` for shares. `withContext` adds `font-normal
  text-muted-foreground` "vs previous 7 days".
- The "Spent over the period" block (`lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]`
  with the KPI grid): figure `text-3xl font-semibold tabular-nums
  tracking-tight text-foreground`, tokens `text-sm font-medium tabular-nums
  text-muted-foreground`, then `ChangeBadge withContext` and a `mt-4 h-[72px]
  w-full` `Sparkline` with "Start of period" / "Now" in `text-[10px]
  text-muted-foreground`.

### Knowledge & settings (`project-settings-sections.tsx`)

- Category sidebar (Mission #366, `settings-sidebar.tsx`): the page content is
  `SettingsShell`, a `grid gap-5 lg:grid-cols-[13rem_minmax(0,1fr)]` below the
  project header and tabs (left unchanged). `SettingsSidebar` is a `nav`
  "Project settings sections" in a card (`rounded-2xl border
  border-surface-border bg-surface shadow-card`, `lg:sticky lg:top-6`) with
  the uppercase `text-[10px] tracking-[0.14em] text-muted` label
  "Configuration" (from `lg:`) and five buttons, each an icon and a label:
  "General & Knowledge", "Integrations", "SaaS & business", "Agent rules",
  "Deployment". The selected one is `bg-accent-soft font-semibold
  text-accent-strong` with `aria-current="page"`; the others
  `text-muted-foreground hover:bg-surface-alt`. Below `lg:` the buttons are
  one horizontally scrolling row. The content column opens with the
  category's title (`text-xl sm:text-2xl font-bold tracking-tight`) and a
  `text-sm text-muted-foreground` line, then only that category's cards
  (`SettingsPanel`, and the `ProjectForm` sections tagged with the category)
  in a `flex flex-col gap-6`; the others stay rendered with `hidden`, so the
  one project form still saves every field. Selecting a category is local
  state, no navigation; a hash (`#github`, `#customers`, `#saas`,
  `#provisioning`, or a category id) opens its category.
- Inside the shell each `ProjectForm` section is its own card (`card-premium
  rounded-2xl border border-surface-border bg-surface px-5 py-6 shadow-card
  sm:px-7`), and the Save bar is a sticky rounded card. General & Knowledge
  holds Project, Knowledge, the Design system card (status, "Create design
  system", "Refresh"), Logo & favicon and the Danger zone. The Knowledge card
  is a read-only summary first: the brief in a `rounded-xl border
  border-surface-border bg-surface-alt/60 p-4` block (six lines at most), then
  chips (`SummaryChip`: `min-w-0 rounded-xl border border-surface-border
  bg-surface-alt/60 px-3.5 py-3`, the label `text-xs font-medium
  text-muted-foreground`, the value `mt-0.5 break-words text-sm font-normal`,
  `text-foreground`, or `text-muted-foreground` when empty) for the persistent
  context itself (`line-clamp-4 whitespace-pre-line`, "Empty" without one,
  not its character count, PR #1023), the technology, the design system path
  (`font-mono text-[13px]`) and status. "Edit knowledge" (`secondary`, `sm`) shows the
  fields, with "Cancel" (puts the saved values back) and "Save" (the form's
  own save, at the loaded revision); a refusal keeps the editor open with its
  message. Outside the shell (the new-project page) the form is unchanged.
- Logo & favicon (`ProjectImagesSettings`, `ProjectForm.tsx`, PR #728): a
  `Section` "Logo & favicon" ("Shown for this project in Kairen. Without one,
  the project keeps its default mark.") with one `ProjectImageField` per
  image, each its own form and save: `flex flex-col gap-3 sm:flex-row
  sm:items-start`. On the left the preview: the image (`FilledImage`) `h-14
  w-14 rounded-2xl border border-surface-border` for the logo, `h-8 w-8
  rounded-lg border border-surface-border` for the favicon; without one, the
  initial — the logo's in `h-14 w-14 rounded-2xl bg-gradient-to-br
  from-accent to-accent-emphasis text-2xl font-bold text-white`, the favicon's
  in `h-8 w-8 rounded-lg border border-dashed border-surface-border-strong
  text-xs font-bold text-muted-foreground`. On the right a `Field` "Logo"
  (hint "Replaces the mark in the project header. Images (PNG, JPEG, GIF,
  WebP), up to 2.0 MB.", from `formatBytes`) or "Favicon" (hint "A small square icon beside the
  project's name in the sidebar. …") holding a file input (`accept=".png,.jpg,.jpeg,.gif,.webp"`,
  `PROJECT_IMAGE_LIMITS`: one file, `2 * 1024 * 1024` bytes) styled `block
  w-full text-sm text-muted-foreground file:mr-3 file:rounded-lg file:border
  file:border-surface-border-strong file:bg-surface file:px-3 file:py-1.5
  file:text-sm file:font-medium file:text-foreground hover:file:bg-surface-alt`.
  The picked file uploads to Vercel Blob first ("Uploading… N%", `mt-1 text-xs
  text-muted-foreground`); then "Save logo" / "Save favicon" (`primary sm`,
  "Saving…", disabled until the upload ends) and, when one is set, "Remove"
  (`secondary sm`, back to the default mark). Without a Blob store the inputs
  are disabled under a `text-xs text-muted-foreground` line "Uploading needs a
  Vercel Blob store connected to this deployment (BLOB_READ_WRITE_TOKEN)."
- `GitHubConnectionCard`: a `Card` with `CardHeader` "GitHub connection"; its
  action is `flex flex-wrap items-center gap-2` holding `ActionButton`s
  (`size="sm"`): "Sync with GitHub" (pending "Syncing…", shown when
  connected) and "Test connection" (pending "Testing…", shown when the project
  has a repository).
- `ArchivedProjectCard`: a `Card`, `CardHeader` "Archived project", with a
  plain "Unarchive" `ActionButton` (`size="sm"`; no danger styling, no
  confirmation).
- `DangerZone`: `Card className="border-danger-border"`, `CardHeader` "Danger
  zone", rows in `divide-y divide-danger-border`, each `flex items-start
  justify-between gap-3 px-5 py-3.5` with a `min-w-0 text-xs
  text-muted-foreground` explanation and the control in `shrink-0`. The first
  row (hidden once archived) is Archive, `ArchiveProjectDialog` (a
  `buttonClass("danger", …)` trigger opening a confirmation dialog: `rounded-2xl
  border border-danger-border bg-surface-elevated`); the second is the
  permanent delete control.
- `ProjectForm.tsx`: while editing a non-archived project, the "Status" field
  carries the hint "To archive this project, use Archive in the Danger zone
  below."
- `PatchReleasesField` (PR #549, #583), in `ProjectForm.tsx` under the
  Releases row: label `block text-sm font-medium text-foreground` "Patch
  releases", hint `mt-0.5 text-xs text-muted-foreground` "How often fixes ship
  as a patch release.", then in `mt-1.5` a `<select id="patchReleaseCadence"
  name="patchReleaseCadence">` with the form's `INPUT` classes plus `max-w-md`.
  Its three options (`PATCH_RELEASE_OPTIONS`): "Every merge" (`every-merge`),
  "Daily" (`daily`), "Weekly" (`weekly`). A project saved without a cadence
  shows "Every merge" (`patchReleaseCadenceOf`). Daily windows open at the next
  00:00 UTC, weekly ones at the next Monday 00:00 UTC (`release-cadence.ts`).

- `ProvisioningSettings` (Mission #325, in `ProjectForm.tsx`), project settings
  after "Logo & favicon": `Card id="provisioning"`, `CardHeader` "Vercel and
  database". Without `KAIREN_VERCEL_TOKEN` it holds only a `role="status"`
  `text-sm text-muted-foreground` line "Vercel is not configured: …" and no
  button. Configured, the steps (Vercel project, Database, Environment
  variables, Preview and production URLs) are rows in `divide-y
  divide-surface-border`, each `flex items-start justify-between gap-3 px-5
  py-3.5` with a pill: To do `bg-surface-alt text-muted-foreground`, Done
  `bg-success-soft text-success-strong`, Failed `bg-danger-soft
  text-danger-strong`; a failed step shows its message in `text-xs
  text-danger-strong` under its name. The header's small `ActionButton` reads
  "Provision" before any run and "Retry" after (pending
  "Provisioning…"); it is hidden once every step is done or without a
  repository. Recorded URLs follow in a `border-t` `dl`.

### Agency and SaaS launch settings (`agency.tsx`, `/agency`, project settings)

- `/agency` (PR #768: no sidebar entry, opened from the account menu's
  "Agency" link): `div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8
  lg:py-8"`, a `PageHeader` eyebrow "Agency", title "Agency", description
  "<name>: billing, your AI team, costs and activity." (or "Billing, your AI
  team, costs and activity."), then stacked sections from
  `agency-overview.tsx`: `BillingSection` (`CardHeader` "Billing", "What
  Kairen's agents spent, estimated from list prices.", its tiles in `grid
  grid-cols-1 gap-3 p-4 sm:grid-cols-3`) wrapping the three `Card`s below,
  then `AgentsSection` ("AI team"), `CostsSection` ("Costs", "Cost trend",
  "Model usage", "By agent") and `ActivitySection` ("Activity"). A section
  whose read failed shows `px-5 py-6 text-sm text-danger-strong` text instead
  ("Could not load your AI team."). `/costs` and `/activity` stay reachable by
  URL. The three billing `Card`s:
  "Legal entities" and "Stripe accounts" list their items in `divide-y
  divide-surface-border`, each a `<details>` whose summary is the name
  (`text-sm font-medium`) over a `text-xs text-muted-foreground` line (legal
  form · number · country; account ID in `font-mono` · currency · Stripe Tax
  · trial), opening its edit form with a `danger` "Delete…" `ActionButton`
  (`size="sm"`, with a confirmation). An empty list is an `EmptyState`. Under
  the list, a `<details>` summary "+ Add a legal entity" / "+ Add a Stripe
  account" (`text-accent-strong`) opens the empty form. The third card,
  "Defaults for every project", holds the agency name, the SaaS settings and
  the two templates, with the card's one primary "Save defaults". Pricing
  plans are not there: each app sets its own on its settings page.
- Plan rows (`PlanRows`): six rows, each Plan / Monthly / Yearly / Includes
  (`sm:grid-cols-[minmax(0,1fr)_6rem_6rem_minmax(0,2fr)]`; on a phone the name
  and the includes line take the full width), prices `tabular-nums`, with
  placeholders on the first row only. An empty row is dropped on save.
- Project settings, card "SaaS launch" (`id="saas"`), after the project form:
  the description counts the settings filled in ("5 of 8 settings filled in")
  and links "agency defaults" to `/agency`. Each setting is a row (`px-5
  py-3`, label `text-xs text-muted-foreground` over the value `text-sm
  truncate`) ending with its source badge (`SaasSourceBadge`, `rounded-full
  px-2 py-0.5 text-[11px] font-semibold`): "From agency" (`border
  border-surface-border bg-surface-alt text-muted-foreground`), "This project"
  (`bg-accent-soft text-accent-strong`), "Not set" (`bg-warning-soft
  text-warning-strong`), or "Deleted — choose again" (`bg-danger-soft
  text-danger-strong`) when the chosen entity or account was deleted. Below,
  a `<details>` "Change for this project" opens the form: each select's empty
  option reads "Agency default (<value>)", an empty text field shows the
  agency's value as its placeholder, and the plan rows set the app's own
  offer (the agency has none). An empty field inherits the agency's value.
- "Get SaaS ready" (`saas-launch.tsx`, `SaasLaunchPanel`, behind the
  `saas-launch` flag), in the same card under a `border-t`: before the launch,
  a title "Get SaaS ready", one sentence on what it does, and the card's
  primary `ActionButton` "Get SaaS ready" (pending "Creating missions…",
  confirmation "Create 8 missions with these settings?"), disabled while a
  `warning-soft` "Before launching" box lists what is missing (the button
  stays on one line: `shrink-0 whitespace-nowrap`); then the
  numbered list of the eight steps. Once started: the start date, the steps as
  rows (`#number title` linking to the mission, its `StatusBadge`, or "Not
  created yet"), a `warning-soft` `role="status"` line naming the settings
  changed since the launch, and a primary `size="sm"` "Create the remaining
  missions" when a creation stopped half-way. "What only you can do" lists
  the owner's own steps (Stripe integration, webhook secret, email domain,
  legal review and live mode) in `text-xs text-muted-foreground`.
- Kairen never shows or asks for a Stripe key: the account ID field says
  "Never an API key", and a pasted `sk_`/`rk_`/`pk_` key is refused.

### Main dashboard (`dashboard.tsx`, `/`)

The cross-project "mission factory" (Mission #285), one `space-y-5` column
and nothing else:

1. `PageHeader`: eyebrow "Welcome to", title "Kairen", description "Your AI
   engineering factory. Multiple agents. Real progress.", actions "+ New
   mission" (`primary`) and "Explore" (`secondary`, `/explorations`).
   Below the stats, before the factory, the way in (M7): `VeqiIdeasCard`
   (`veqi-ideas-card.tsx`), a `Card` with `CardHeader` "New idea with Veqi"
   and its `primary` `sm` button "Start a new idea"
   (`/ideas/new-with-veqi`). Under it, one row per launched session (status
   `lancée`, most recent first): a `flex items-start gap-3 rounded-xl px-3
   py-2.5 hover:bg-surface-alt` link to the session, Veqi's 28 px portrait,
   the title (`text-sm font-medium`) with the time of Veqi's latest message
   on the right, and that message as plain text (`line-clamp-2 text-xs
   text-muted-foreground`, `veqiExcerpt`), or "No message from Veqi yet.".
   No launched session: the header alone.
2. `DashboardStats`: four tiles `rounded-xl border border-surface-border
   bg-surface px-4 py-3 shadow-card`, a `h-9 w-9 rounded-full` icon tile
   each: Active projects, Missions running (`bg-accent-soft
   text-accent-strong`), Delivered (7d) (`bg-success-soft
   text-success-strong`), AI cost (7d) with its `ChangeBadge`.
3. `AiFactory`: a `Card className="theme-ink"`, `CardHeader` "AI Factory"
   with the count, "N missions being worked on right now", a `‹ 1 / 3 ›`
   pager (`?page=`, `FACTORY_PAGE_SIZE` rows a page) and "View all missions →"
   (`/workflows`). Each `FactoryRow` is `flex items-center gap-3 rounded-xl
   bg-surface-alt/60 px-5 py-3`: the `ProjectMark` (to the project's
   Overview), `#number` in `font-mono text-muted-foreground` and the title
   (to the mission, stretched link), a `text-xs text-muted-foreground` line
   "Project · 2 min ago · Role", then the mode pill (md+), the stage
   `MeterBar` (lg+), `WorkingDot` + `StatusBadge`, and the mission's cost
   (sm+). Nothing in motion: `EmptyState` "Nothing running right now" with
   "+ New mission". Loading (`loading.tsx`): `FactoryRowsSkeleton`. Error
   (`error.tsx`): a `bg-danger-soft text-danger-strong` line with "Try again".
4. Projects: `Card` with "Projects" / "Your AI teams working on each
   project." and "View all →"; `DashboardProjectCard`s (banner, mark, name,
   description, "N running · N in review", `MeterBar`).

`ProjectMark` (`project-mark.tsx`): the project's favicon, else its logo
(`projectMarkSrc`), a `rounded-full h-8 w-8` `FilledImage` (`sm`: `h-6 w-6`).

`FilledImage` (`filled-image.tsx`) shows every uploaded logo and favicon
(sidebar, project cards, project header, settings previews): an
`overflow-hidden` slot that carries the size, rounding and border, with the
image `h-full w-full object-cover` inside. A ratio that differs from the slot
is cropped, and a transparent margin inside the file is zoomed past the edges
(up to 4×), so the slot is always filled edge to edge: never `object-contain`
or a padded background behind an upload.
Without either, or once the image fails to load, a `rounded-full border
border-surface-border bg-surface-alt text-muted-foreground` circle with the
project's initial: never a broken image or an empty slot. Decorative
(`aria-hidden`) beside a written name; `label` names it otherwise.

### Overview command center (`project-overview.tsx`, `/projects/[slug]`)

The Overview is a compact cockpit (Missions #205–#209). The project layout
(`projects/[slug]/layout.tsx`) renders `ProjectHeader` above every project
page; the Overview page (`projects/[slug]/page.tsx`) is then one `space-y-5`
column, top to bottom:

1. `OverviewStatusLine` (`project-overview.tsx`)
2. `AttentionStrip` (`project-overview.tsx`; only when something waits)
3. `NextOutcome` (`project-overview.tsx`)
4. `InMotion` (`in-motion.tsx`)
5. `PoRecommends` (`po-recommends.tsx`)
6. `SinceLastVisit` (`project-overview.tsx`)

The content comes from pure helpers: `statusLine`, `nextOutcome`,
`recommendations` (at most `MAX_RECOMMENDATIONS`) and `aiTeamNow` in
`command-center.ts`; `attentionItems()` in `attention.ts`; `inMotion`,
`designSystemNotice` and `pendingFlagRows` in `overview.ts`; the backlog's
`topBacklogItems` in `backlog.ts`.

This documentation change is a breaking mission registered under the feature
flag `cockpit-overview` in `feature-flags.json` at the repository root (the
`FEATURE_FLAGS_FILE` that Code Review's gate checks and that the release
approval flips), with `enabled: false` until its release activates it;
`FEATURE_FLAG_COCKPIT_OVERVIEW=on` turns it on before then. No runtime code
reads design docs, so the flag gates this change at merge and release, not
in the app.

Shared pieces:

- **Section card**: `<section aria-labelledby="…-title">` `rounded-2xl border
  border-surface-border bg-surface`, padded `px-5 py-4`. Next outcome, In
  motion and Since your last visit are the shared `Card` (adds `shadow-card`);
  Next outcome and In motion title themselves with a `CardHeader`. This look
  ships behind the `modern-light-tech` flag (`feature-flags/modern-light-tech.json`,
  off by default; Mission #354): while it is off, those three sections keep the
  flat bordered section, the version-and-counts line and the plain pills, and
  In motion is `LegacyInMotion` (`in-motion-legacy.tsx`).
- **Section title**: `<h2>` `flex flex-wrap items-center gap-2.5 text-base
  font-semibold text-foreground` (In motion and Product Owner recommends drop
  `flex-wrap`) with a `flex h-8 w-8 shrink-0 items-center justify-center
  rounded-lg` icon tile, `aria-hidden`, holding a 16×16 stroke SVG `h-4.5
  w-4.5`. `SectionTitle` (`project-overview.tsx`) defaults the tile tone to
  `bg-accent-soft text-accent-strong`.
- **Header link**: `whitespace-nowrap text-sm font-medium text-accent-strong
  hover:underline` ending in `→` (`aria-hidden`).
- **Count pill** next to a title: `rounded-full px-2 py-px text-xs
  font-semibold tabular-nums`.
- **Status pill**: `rounded-full px-2 py-px text-[11px] font-semibold`, tinted
  `bg-<role>-soft text-<role>-strong`.
- **Empty block**: a block with nothing to show collapses to a single line in
  a `px-5 py-4` card (Product Owner recommends: `px-5 py-2.5`) instead of an
  empty card.

Blocks:

- **`ProjectHeader`**: rendered by the project layout above every project
  page, the Overview included; see "Project header" below.
- **`OverviewStatusLine`** (`data-testid="overview-status-line"`): `<p>` `flex
  flex-wrap items-center gap-x-2.5 gap-y-1 px-1 text-sm`, segments separated
  by a `text-surface-border-strong` "·". "N items need you" is `font-semibold
  text-warning-strong`; "Nothing needs you" `font-semibold
  text-success-strong`; "<version> is X% complete" `text-foreground`; "N
  agents working" `text-foreground` after a `WorkingDot` ("No agent working"
  `text-muted-foreground`, no dot); "$X spent this week"
  `text-muted-foreground`.
- **`AttentionStrip`** ("Needs your attention", `id="attention"`), rendered
  only when `attentionItems()` returned items (with none, nothing renders and
  the status line's "Nothing needs you" is the only confirmation). Every
  attention item comes first, as returned; the "Kairen recommends" rows no
  item covers (under an `<h3>` `px-1 text-xs font-semibold uppercase
  tracking-wide text-muted-foreground`) and the design-system notice are
  added after them. The card is `rounded-2xl border border-warning/40
  bg-warning-soft px-5 py-4`; a `h-8 w-8 rounded-lg bg-warning text-navy` "!"
  tile and a count pill `bg-danger-soft text-danger-strong` holding the
  number of attention items, the same as the status line's. Rows
  (`mt-3 space-y-2`) are `rounded-xl border border-surface-border bg-surface
  px-3.5 py-3`, a grid `grid grid-cols-1 items-center gap-x-4 gap-y-2` that
  becomes `md:grid-cols-[9.5rem_minmax(14rem,1fr)_auto]` (PR #594). The title
  column keeps at least 14rem: the actions column is an `auto` track, and with
  several wide decision buttons it would otherwise grow to their full width,
  squeeze the title to a few characters and draw the buttons over it; the
  buttons wrap in the remaining space instead. Category `text-[11px]
  font-semibold uppercase tracking-wide text-warning-strong` over "Mission #N ·
  age" `text-[11px] text-muted-foreground`; the title link `text-sm
  font-semibold` over the explanation `truncate text-[13px]
  text-muted-foreground`; then the actions — `AttentionActions` for an
  attention item, "Create update mission" for the design-system row, an "Open
  ›" `buttonClass("secondary", "sm")` for a recommendation ("Kairen
  recommends"). A documentation update's diff shows under its row.
- **`NextOutcome`**: a `Card` (`labelledBy="outcome-title"`) with a
  `CardHeader` (`id="outcome-title"`, icon `outcome`, title "Next outcome",
  action "View releases →"), then a body `grid grid-cols-1 gap-6 p-5
  lg:grid-cols-[minmax(0,1fr)_22rem]`. Left: the KPI row
  (`data-testid="outcome-kpis"`, `grid grid-cols-1 gap-3
  lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]`, one column
  below `lg:`) of three `Stat` tiles: Release (the version, hint "X of Y
  missions done · Z remaining"), Progress (`tone="accent"`, the percent, hint
  "A active · N not started") and Blocked (`tone="attention"` when above 0,
  hint "Nothing blocked" otherwise); the bar `mt-4 flex h-2.5 gap-0.5
  overflow-hidden rounded-full bg-surface-alt` (`role="img"`, aria-label "6
  merged, 2 active, …"), segments sized by `flexGrow`: merged `bg-success`,
  active `bg-accent`, not started `bg-accent/50`, blocked `bg-danger`; the
  status pill (`StatusToneBadge`, `data-testid="outcome-status"`: On track and
  Ready to ship `success`, Needs you `warning`, Not planned `pending`)
  followed by its reason `text-[13px]
  text-muted-foreground`; then, per pending breaking flag, the major-release
  line `rounded-xl border border-warning/40 bg-warning-soft px-3 py-2 text-xs`
  (flag in `code`, a "Mission #N" link, "Override: `FEATURE_FLAG_<NAME>=on`").
  Right "Remaining" column (`border-t pt-4`, `lg:border-l lg:border-t-0
  lg:pl-6 lg:pt-0`): heading `text-xs font-semibold uppercase tracking-wide
  text-muted-foreground`; each mission a `h-4.5 w-4.5 rounded-full border-2`
  marker (active `border-accent bg-accent-soft`, not started
  `border-surface-border-strong`, blocked `border-danger bg-danger-soft`), "#N
  title" `truncate text-sm font-medium` and "<stage> · <role>" `text-xs
  text-muted-foreground`. Without a release: one `Card className="px-5 py-4"`
  line "Next outcome · No release is being prepared. Plan one →".
- **`InMotion`** (`in-motion.tsx`, a client component, right after Next
  outcome; read model `inMotion()` in `overview.ts`): the active missions and
  open explorations in one table, most recently active first, at most 8
  (`IN_MOTION_LIMIT`). A `Card` (`labelledBy="in-motion-title"`) whose
  `CardHeader` (`id="in-motion-title"`, play icon on the accent tile, title "In
  motion") takes as its action a segmented filter (`role="group"` "Work type",
  `rounded-lg border border-surface-border bg-surface-alt p-0.5`; buttons
  `rounded-md px-2.5 py-1 text-xs font-medium` with `aria-pressed`, the active
  one `bg-accent-soft text-accent-strong ring-1 ring-accent/40`, each with its
  count) "All", "Missions", "Explorations", and "View all in Workflows →",
  wrapping under the title on a narrow screen. The table is the shared `Table`
  with `scroll={false}` and `label="In motion"` (it fits by hiding columns, so
  no sideways scroller), its outer cells padded `pl-5`/`pr-5` and its header
  row `bg-surface-alt/60`. Columns Type, Work item, Who, Status, Spend,
  Updated; Who and Spend are `hidden lg:table-cell`, Updated `hidden
  sm:table-cell` (below `sm:` the time sits under the title). Titles are
  `line-clamp-2 wrap-anywhere` with the full title in `title`. The Type marker
  is `rounded-md px-1.5 py-0.5 font-mono text-[11px]`: "M #N" `bg-accent-soft text-accent-strong`
  with a square `bg-accent` glyph, "E #N" `bg-info-soft text-info-strong` with
  a round `bg-info` glyph. Who: the `RoleAvatar` (24 px) with the role over
  "<agent> · <model>", or a "Y" disc and "You" `text-warning-strong` when the
  owner holds it, or "—". Status for a mission: a `WorkingDot` when its run is
  live, a `StatusToneBadge` with the row's status label (live `in_progress`,
  otherwise `pending`, waiting `warning`, blocked `failed`) and, when the
  runner reports a plan, a `ProgressBar className="w-12"` with its
  percentage; for an exploration the
  `ExplorationActivityBadge` and `ExplorationNextActionBadge`, plus one
  "Review draft" link when its draft is ready. Spend is the mission's cost,
  "—" for an exploration. A waiting row is `bg-warning-soft/40
  shadow-[inset_3px_0_0_var(--warning)]`, a blocked one the same in danger.
  Footer: "→ Next autonomous action" (`aiTeamNow().next`) in a `rounded-lg
  border border-success/35 bg-success-soft` box, then "<shown> of <total>
  shown · View all in Workflows →" linking to `/workflows?project=<slug>`.
  With nothing in motion, the card keeps its header and an `EmptyState` "No
  mission or exploration is in motion." replaces the table and footer; a
  filter that keeps no row shows an `EmptyState` "Nothing of this kind among
  the latest work.".
- **`PoRecommends`** ("Product Owner recommends", after In motion): see
  "Product Owner recommends" below.
- **`SinceLastVisit`** ("Since your last visit", tone `bg-info-soft
  text-info-strong`, icon `visit`, `px-5 py-4`): a change-count pill
  `bg-accent-soft text-accent-strong` and "View all activity →" in the header.
  At most 5 changes (`CHANGES_SHOWN`); `li` (`data-kind`) `grid
  grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-2.5 py-1.5`: a `h-5.5
  w-5.5 rounded-full text-[11px] font-bold` glyph marker (✓ ↑ × → ◎ ! ~) tinted
  by kind — success (merged, released, QA passed), danger (QA failed), accent
  (PR ready, release progress), info (exploration drafted/kept), warning
  (urgent decision), neutral `bg-surface-alt text-muted-foreground` (usage
  change); the label link `truncate text-[13px] font-medium`; a `<time>`
  `text-xs text-muted-foreground`. Empty: one `mt-3 text-sm
  text-muted-foreground` line.
- **`AttentionActions`** (`attention-actions.tsx`, used by the Needs your
  attention strip; `large` is the mobile shell): a decision with options (or
  free text) renders `DecisionForm`; a merge renders `ActionButton` `primary`,
  `size="sm"` (`lg` when large), "Merge" ("Merging…", with a confirm for a real
  PR) or "Update branch" ("Updating…"), in `flex flex-wrap gap-2` (`flex flex-col
  gap-2` when large) plus, unless large, an "Open merge queue"
  `buttonClass("secondary", "sm")`; anything else is a link
  `buttonClass("primary", "sm")` ("Answer", "Open mission" or "Open").

### Project header (`ProjectHeader`, `project-overview.tsx`)

The top of every project page (PR #533). `projects/[slug]/layout.tsx` renders
it first in its full-width `space-y-6 px-4 py-6 sm:px-6 lg:px-8`
wrapper, above the page, with `health` (`summary.health`), `usage`
(`view.usage.total`), `github` and `tabCounts` (`projectTabCounts(view)`).

- Card: `<header className="rounded-2xl border border-surface-border bg-surface
  p-5 pb-0">`; its top row is `flex flex-col gap-4 sm:flex-row sm:items-start`.
- Project mark: `<span aria-hidden="true">` `flex h-14 w-14 shrink-0
  items-center justify-center rounded-2xl bg-gradient-to-br from-accent
  to-accent-emphasis text-2xl font-bold text-white shadow-sm`, holding the
  name's first letter in upper case ("?" when the name is blank).
- Text column `min-w-0 flex-1`; the name row is `flex flex-wrap items-center
  gap-2.5`:
  - Name: `<h1 className="truncate text-xl font-semibold tracking-tight
    text-foreground">`.
  - "Needs you" pill (`NeedsYouPill`, `navigation.tsx`, PR #1103), only when
    `health === "attention"` (the project has open decisions waiting for the
    owner) and never on a mission or exploration's own page
    (`isItemDetailPath`: `/projects/<slug>/missions/<id>` or
    `/projects/<slug>/explore/<id>`, where the item already shows its state;
    the pill renders `null` there): `inline-flex shrink-0 items-center
    whitespace-nowrap rounded-full bg-warning-soft px-2 py-px text-[11px]
    font-semibold text-warning-strong`. No pill for any other health.
  - `ArchivedBadge` when the project is archived, or, for another non-active
    status, a `rounded-md bg-warning-soft px-1.5 py-0.5 text-[10px]
    font-semibold uppercase text-warning-strong` chip with the status.
- Description, when the project has one: `<p className="mt-1 max-w-3xl
  text-sm text-muted-foreground">`.
- Meta row: `<p className="mt-2.5 flex flex-wrap items-center gap-x-4
  gap-y-1.5 text-xs text-muted-foreground">`. Each `MetaItem` is `inline-flex
  items-center gap-1.5 whitespace-nowrap` with a 16×16 stroke icon
  (`shrink-0`, `h-3.5 w-3.5`): the repository (`ExternalLink` to GitHub, or
  "No repository"), the default branch (with a repository),
  `v<currentVersion>`, and "Spent $X": a `tabular-nums` span whose amount is
  `font-semibold text-foreground` (`formatCost(usage)`, "$0" with no model
  call) and whose `title` reads "N model calls, estimated from list prices".
  The row shows no tokens figure. Then Production (`inline-flex items-center
  gap-1.5 whitespace-nowrap`, an `h-2 w-2 rounded-full` dot `bg-success`, or
  `bg-muted/60` with "No production URL"), QA behind a production branch (dot
  `bg-accent` or `bg-muted/60`, "No QA URL") or else a Preview link, and the
  GitHub reason `text-warning-strong` when GitHub is not connected.
- Actions: `flex shrink-0 gap-2 sm:ml-auto`, two `Link`s: "+ New mission"
  `buttonClass("primary", "sm")` to `/projects/<slug>/missions#new-mission`,
  then "Exploration" `buttonClass("secondary", "sm")` to
  `/projects/<slug>/explore`.
- Tabs: `ProjectTabs` (`navigation.tsx`) with the tab counts, in a `mt-4`
  wrapper at the bottom of the card (the card has no bottom padding, `pb-0`).

### Product Owner recommends (`PoRecommends`, `po-recommends.tsx`)

The Overview block after In motion (PR #546): the top active backlog items by
ROI (`topBacklogItems`). `projects/[slug]/page.tsx` passes `items` and
`analysis` from the backlog, the Refresh button and the item actions.

- Card: `<section aria-labelledby="po-recommends-title">` `rounded-2xl border
  border-surface-border bg-surface px-5 py-4`.
- Header: `flex flex-wrap items-center gap-3`. Title `<h2
  id="po-recommends-title">` `flex items-center gap-2.5 text-base
  font-semibold text-foreground` with a `flex h-8 w-8 shrink-0 items-center
  justify-center rounded-lg bg-accent-soft text-accent-strong` tile holding a
  spark SVG (`h-4.5 w-4.5 shrink-0`). Then `ml-auto flex items-center
  gap-2.5`: a `<p className="text-right text-xs leading-tight
  text-muted-foreground">` state — running: `role="status"` `inline-flex
  items-center gap-1.5 font-medium text-accent-strong` `WorkingDot`
  "Analysis in progress…"; done: "Updated <age>"; failed: "Last analysis
  failed <age>" `text-danger-strong`; nothing before a first analysis — over
  a `<small className="block text-[11px]">` "Refresh runs the Product Owner
  and the Business Coach"; then the Refresh button.
- Refresh: `ActionButton` `label="↻ Refresh"` `pendingLabel="Starting…"`
  `size="sm"` (default variant, `secondary`) bound to `refreshBacklogAction`, `disabled`
  while `analysis.kind === "running"`. It starts the analysis at once.
- List: `<ol className="mt-3.5 flex flex-col gap-2.5">`. Each item `<li
  data-testid="po-recommendation">` is `grid grid-cols-[2rem_minmax(0,1fr)]
  items-start gap-x-3.5 gap-y-3 rounded-xl border border-surface-border
  px-3.5 py-3 md:grid-cols-[2rem_minmax(0,1fr)_auto]`:
  - Rank disc (`aria-hidden`): `flex h-8 w-8 items-center justify-center
    rounded-full bg-accent-soft text-[13px] font-semibold text-accent-strong`.
  - Text `min-w-0`: title `text-sm font-semibold text-foreground
    wrap-anywhere`; the value rationale (or the summary when unvalued)
    `mt-0.5 text-[13px] text-muted-foreground wrap-anywhere`.
  - Chip row `mt-2 flex flex-wrap items-center gap-1.5`; chips are `inline-flex
    items-center rounded-full px-2 py-px text-[11px] whitespace-nowrap`: the
    priority pill first (`PriorityPill`, as on the Backlog page; P0 and P1
    items head the list), "≈ $X/month" `bg-success-soft font-semibold text-success-strong` (when
    valued), "<Size> · $X.XX" `bg-surface-alt font-semibold text-foreground`,
    "Default estimate" `bg-surface-alt font-medium text-muted-foreground`;
    then "Grounded in" `text-[11px] text-muted-foreground` and at most 3
    (`GROUNDED_FILES_SHOWN`) file names as `<code>` `rounded-md
    bg-surface-alt px-1.5 py-px font-mono text-[11px] text-foreground` (full
    path in `title`).
  - Unvalued item that is not an audit finding: `mt-1.5 text-xs
    text-warning-strong` "No value estimate: the Business Coach was
    unavailable, so this item has no ROI."
  - Actions: `col-start-2 flex flex-wrap items-start gap-1.5 md:col-start-3`
    holding `OverviewItemActions` (`backlog-actions.tsx`).
- Item actions shared with the Backlog page: `OverviewItemActions` renders
  `BacklogItemActions` (`backlog-item-actions.tsx`) and the Backlog page's
  detail panel `backlogPanelItemActions`, both on the same targets
  (`backlogItemTargets`: `exploreBacklogItemAction`,
  `launchBacklogItemAction`); only the labels and placement differ. Here, two `ActionButton`s,
  `size="sm"`: explore (default variant, `secondary`) then launch
  (`variant="ghost"`).
  Overview labels (`OVERVIEW_ACTION_LABELS`): "Explore" ("Opening…") and
  "Create mission" ("Creating…").
- Footer: `Link` "View backlog →" to `/projects/<slug>/backlog`, `mt-3
  inline-block text-sm font-medium text-accent-strong hover:underline`.
- No item: no title, list or footer; one `<section aria-label="Product Owner
  recommends">` `flex items-center gap-3 rounded-2xl border
  border-surface-border bg-surface px-5 py-2.5` with a `text-sm
  text-muted-foreground` line ("No recommendations yet.", or the running
  state) and Refresh in a `ml-auto` wrapper.

### Deliverables (`deliverables.tsx`, `DeliverableList`, Releases page)

Inside a `Card` titled "Deliverables" (`CardHeader` with a count). Each
deliverable is an `li` `px-5 py-4`: name `text-sm font-semibold`, optional
summary `text-xs text-muted-foreground`, and an "n/m merged" pill `rounded-full
bg-surface-alt px-2 py-0.5 text-[11px] font-semibold tabular-nums
text-muted-foreground`. Missions are rows (✓ `text-success-strong` when merged,
○ `text-muted`, link, `StatusBadge`); below `sm:` the move control stacks under
the row. Rename is an inline input with a `buttonClass("secondary", "sm")`
button; each mission has a "Move to…" select (`rounded-md border
border-surface-border-strong bg-surface text-xs`) with a "No deliverable"
option. Under the rename, `ReleaseFlagField` (`release-flag-field.tsx`): a
`text-xs font-medium text-muted-foreground` "Release flag" label, the current
flag as a `code` pill `rounded-full bg-surface-alt px-2 py-0.5 text-[11px]
font-semibold` (or "None"), a `font-mono` input like the rename one, a "Set
flag" button and, when a flag is set, a "Remove" button (both
`buttonClass("secondary", "sm")`). A flag the Release Manager proposed shows
below, only while no flag is set, as a proposal row `<div
data-proposed-release-flag="<flag>" class="flex basis-full flex-wrap
items-center gap-2 rounded-md bg-surface-alt px-3 py-2 text-xs
text-muted-foreground">`: "The Release Manager proposes <flag>: nothing is
gated until you accept it.", the name as a `code` pill `rounded-full bg-surface
px-2 py-0.5 text-[11px] font-semibold text-foreground`, then an "Accept"
`buttonClass("primary", "sm")` (`name="intent" value="accept"`, `aria-label`
"Accept release flag <flag> for <deliverable>") and a "Dismiss"
`buttonClass("secondary", "sm")` (`value="dismiss"`, `aria-label` "Dismiss
release flag <flag> for <deliverable>"). The form sends the clicked button's
`intent` (set, remove, accept or dismiss) with the hidden `updatedAt` of the
page as last rendered, and no proposal field; once the flag is accepted, the
row and its two buttons are gone and the flag shows as the `code` pill above.
Inputs and buttons carry `pointer-coarse:min-h-11`. Without a release-flag action, a deliverable that has
a flag shows it read-only instead: `<p class="mt-2 text-xs
text-muted-foreground">` "Release flag" followed by the same `code` pill
`rounded-full bg-surface-alt px-2 py-0.5 text-[11px] font-semibold
text-foreground`. Unlinked bug,
improvement and chore missions follow in a "Fixes & improvements" section under
`border-t border-surface-border px-5 py-4`.

### Flags registry (`project-flags.tsx`, `flags/`, `/projects/[slug]/flags`)

A `PageHeader` (eyebrow "Feature flags", title "Flags"), a `text-xs
text-muted-foreground` line saying where a toggle commits ("Production follows
the default branch (main)…" without a production branch), then one `Card` per
macro-feature group in the owner's order, an "Ungrouped flags" `Card`
(`CardHeader` with a count) and, outside any card, a "+ Create a macro-feature
group" `buttonClass("secondary", "md")`, full width below `sm:` (`w-full
sm:w-auto sm:self-center`); it opens an inline name field (`rounded-lg border
border-surface-border-strong bg-surface`, placeholder "Billing & Invoicing")
with Create `primary sm` / Cancel `ghost sm`. Without a repository, an
`EmptyState` card ("Connect a repository to manage its feature flags."); when
GitHub could not be read, a `CardHeader` "Feature flags unavailable" and a
`role="alert"` `text-sm text-danger-strong` message. Neither shows any
control. No flag declared: an `EmptyState` card, the Create button stays.

The hierarchy has three levels, each one step quieter than the one above:
macro-feature group (a card, `bg-surface-alt` header, `text-sm
font-semibold`), flag (`font-mono text-sm`) and sub-option (`font-mono
text-xs`, indented, tied to its flag by a connector). Every value is an
existing token of [tokens.json](tokens.json); the registry adds no color, no
radius and no CSS variable:

| Part | Tokens |
| --- | --- |
| Group header band | `bg-surface-alt`, `border-surface-border`, name `text-foreground`, count `text-muted-foreground` |
| Release-flag pill (group header) | `bg-accent-soft text-accent-strong` |
| Flag / sub-option name | `text-foreground`; second lines `text-muted-foreground` |
| Row dividers | `border-surface-border` |
| Connector (rule and elbow) | `border-surface-border-strong` |
| Chip On | `bg-success-soft text-success-strong` |
| Chip Off | `bg-surface-alt text-muted-foreground` |
| Chip Absent | `bg-warning-soft text-warning-strong` |
| Pending activation pill | `bg-info-soft text-info-strong` |
| Release link | `text-accent-strong` |
| Ungroup button, toggle failure | `text-danger-strong`, `bg-danger-soft` |
| Disclosure focus ring | `outline-accent` |
| Grouping proposal banner | `bg-info-soft`, `border-surface-border`, text `text-info-strong` |
| Flag additions banner | `bg-info-soft`, `border-surface-border`, text `text-info-strong` |
| Refresh outcome | loading `text-muted-foreground`, error `text-danger-strong`, answer `text-success-strong` |

- **Refresh feature flags** (`RefreshFlags`, `flags/refresh-flags.tsx`):
  beside the commit note, in a `flex flex-col gap-3 sm:flex-row
  sm:items-start sm:justify-between` row, a "Refresh feature flags"
  `buttonClass("secondary", "sm")` with `pointer-coarse:min-h-11`, full
  width below `sm:`. While the Release Manager analyzes the code it is
  disabled (`aria-busy`), reads "Analyzing the code…" and a `role="status"`
  `text-xs text-muted-foreground` line says what it reads. Then the
  `ActionResult` below it: the `role="alert"` error (no agent on the seat, a
  failed model call) or the answer ("No missing flags were found…").
- **Flag additions proposal** (`FlagAdditionProposalBanner`,
  `flags/flag-addition-proposal.tsx`): under that row while a proposal from
  the refresh is pending and still fits the declared flags, the same box as
  the grouping proposal (`<div role="status" data-flag-addition-proposal>`):
  a bold "The Release Manager found features missing from the flag plan."
  lead, the rationale, "N changes proposed.", one line per flag ("Add" or
  "Extend", `font-mono` flag and file, description, group) with its
  sub-options nested `ml-4`, then Dismiss (`secondary sm`) and Accept
  (`primary sm`). Accept commits the flag files; Dismiss changes none.

- **Grouping proposal** (`FlagGroupProposalBanner`,
  `flags/flag-group-proposal.tsx`), behind the `feature-flag-hierarchy`
  flag: first under the header and only while a language-model Release Manager's proposal is pending and still fits the
  declared flags: `<div role="status" data-flag-group-proposal>` `flex
  flex-col gap-3 rounded-xl border border-surface-border bg-info-soft px-5
  py-3.5`, a row from `sm:`. Its text is `text-xs text-info-strong`: a bold
  "The Release Manager suggests a regrouping." lead, the rationale, "N flags
  affected.", then one line per proposed group (bold name, `font-mono`
  flags). On the right Dismiss (`secondary sm`) and Accept (`primary sm`),
  both `pointer-coarse:min-h-11`; Accept replaces the groups, Dismiss changes
  none.
- **Group header** (`FlagGroupCard`, `flags/flag-group-card.tsx`): a `Card
  className="overflow-hidden"` whose first band is `flex flex-wrap
  items-center gap-2 border-b border-surface-border bg-surface-alt px-5
  py-3`. The name sits in an `h2` wrapping a disclosure `button` (`text-sm
  font-semibold text-foreground`, `aria-expanded`, `aria-controls` → the flag
  list, a `w-3.5 text-[11px] text-muted-foreground` ▾ chevron rotating
  `-rotate-90` when closed, `rounded-lg focus-visible:outline-2
  focus-visible:outline-offset-2 focus-visible:outline-accent`,
  `pointer-coarse:min-h-11`); open by default, collapsing only sets `hidden`
  on the list and changes no data. Then "n flags" (or "1 flag") `text-xs
  text-muted-foreground`, one release-flag pill per release flag among its
  flags (`data-release-flag`, `rounded-full bg-accent-soft px-2 py-px
  font-mono text-[11px] font-semibold text-accent-strong`), and `ml-auto` on
  the right Rename (`ghost sm`, opens an inline name field in a `border-b`
  band below the header with Save `primary sm` / Cancel `ghost sm`) and
  Ungroup (`ghost sm`, `text-danger-strong`, confirmed: "Its flags move to
  Ungrouped; no flag is deleted."). An empty group shows "No flag in this
  group yet." `px-5 py-4 text-xs text-muted-foreground`.
- **Ungrouped flags**: a plain `Card className="overflow-hidden"` with a
  `CardHeader` (title "Ungrouped flags", count, description "Flags not
  attached to a macro-feature yet."), no disclosure; the same rows and
  toggles as a group. It renders only when a flag has no group.
- **Columns** (`FlagColumnsHeader`, `flags/flag-row.tsx`): decided once for
  the page so every row lines up. From `sm:` each row is a grid,
  `sm:grid-cols-[minmax(0,1fr)_7rem_11rem_minmax(7rem,auto)]` with a
  production branch (name, QA, Production, toggle) and
  `sm:grid-cols-[minmax(0,1fr)_7rem_minmax(7rem,auto)]` without one,
  `sm:items-start sm:gap-4`. The headings ("Flag", "QA (<default branch>)",
  "Production (<branch>)") are an `aria-hidden` band `border-b
  border-surface-border px-5 py-2 text-[11px] font-medium
  text-muted-foreground`, `hidden` below `sm:`, where the row stacks
  (`flex flex-col gap-2`) and each chip names its environment.
- **State chip** (`FlagStateChip`, `data-flag-state="on|off|absent"`):
  `inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5
  text-[11px] font-semibold`. Label "QA On"/"Prod On", "QA Off"/"Prod Off",
  or "Absent" alone (the branch does not declare the flag; a missing
  Production value also shows Absent). Colors in the table above: success
  for On, neutral `surface-alt` for Off, warning for Absent, never a filled
  `success`/`warning` background. Under the Production chip (`flex flex-col
  items-start gap-1`), "Goes to production with the next release"
  `text-xs text-muted-foreground` when the next release changes what
  production runs, followed by the planned value in parentheses when it
  differs from QA.
- **Flag row** (`FlagRow`, `li data-flag`): `px-5 py-3`, rows divided by
  `border-b border-surface-border last:border-b-0`; name `min-w-0 truncate
  font-mono text-sm font-medium text-foreground`, then "Release flag of
  <deliverable>" (link `font-medium text-accent-strong hover:underline` to
  Releases) and the description, each `mt-0.5 text-xs
  text-muted-foreground`. A complete, not yet activated release flag adds a
  `whitespace-nowrap rounded-full bg-info-soft px-2 py-px text-[11px]
  font-semibold text-info-strong` pill "Pending activation on the next
  release" next to its name.
- **Sub-option rows** (`li data-sub-option`, in a `ul aria-label="Sub-options
  of <flag>"` inside the flag's `li`): one level only. Each row is `relative
  border-t border-surface-border`; its content is indented `pl-11 sm:pl-13`
  (the flag's `px-5` plus 24 px, 32 px from `sm:`) with `pr-5 py-3`, the
  same grid as the flag so the chips line up. Name `min-w-0 truncate
  font-mono text-xs font-medium text-foreground`, then "Sub-option — <description>"
  `mt-0.5 text-xs text-muted-foreground`.
- **Connector**: drawn with border utilities on pseudo-elements, so both
  themes draw it and it needs no SVG or color value. The vertical rule is
  `before:absolute before:inset-y-0 before:left-7 before:border-l
  before:border-surface-border-strong` (28 px from the card edge, under the
  flag name); the elbow is `after:absolute after:left-7 after:top-5 after:w-3
  after:border-t after:border-surface-border-strong`, level with the
  sub-option name. On the last sub-option the rule stops at the elbow
  (`last:before:bottom-auto last:before:h-5`), drawing an └.
- **Toggle** (`FlagToggle`, `flags/flag-toggle.tsx`): "Turn on"/"Turn off"
  (`secondary sm`, `pointer-coarse:min-h-11`), the opposite of the QA value.
  It swaps inline to a confirm step naming the commit ("Commit `Turn <flag>
  on` to main?") with Confirm (`primary sm`, "Turning on…" with a
  `WorkingDot` while the commit runs) and Cancel (`ghost sm`). The chips only
  change once the commit succeeded; a failure shows a `role="alert"` line
  `rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-strong` with a
  Retry button. Sub-options carry the same toggle; the commit names
  `<flag>/<option>`. The toggle cell is `sm:justify-self-end`, its buttons
  `sm:items-end`.

### Next patch release (`NextPatchRelease`, `control-center.tsx`, Releases page)

The first line of the Releases page (`releases/page.tsx`, PR #570), above the
next release's card, in its `space-y-6` column: `<p className="text-sm
text-muted-foreground">` "Next patch release: <date>", the date written
`YYYY-MM-DD HH:MM UTC` (for example "Next patch release: 2026-10-12 00:00
UTC", `nextPatchReleaseLabel`). It shows only behind the
`patch-release-cadence` flag and on a "Daily" or "Weekly" cadence: the window
counted from the last release or the first merge still waiting for one,
whichever is later (`patchWindowSince`), or now when that window is already
due. With "Every merge", or the flag off, nothing renders. While a release is
in preparation the same date shows inside the Next Release panel as its target
date instead, and this line is left out.

### Next Release panel (`next-release.tsx`, `NextReleasePanel`, Releases page)

The first block of the Releases page (Mission #280). A `Card` with a
`CardHeader` "Next release" whose action is the status pill (`rounded-full
px-2 py-0.5 text-[11px] font-semibold`): "Planned" `bg-accent-soft
text-accent-strong`, "Waiting on missions" `bg-warning-soft
text-warning-strong` (an included mission is not merged), "Ready to publish"
`bg-success-soft text-success-strong`.

- Top row `flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start
  sm:justify-between`: the version `font-mono text-2xl font-semibold
  tabular-nums`, the Coordinator's plan summary under it `mt-1 text-sm
  text-foreground` (left out without one); on the right one primary
  `ActionButton` and the ⋯ menu. Below `sm:` the primary button is full width
  and 44 px high.
- Primary action, from `releaseStep`: "Prepare release" (nothing to ship, or an
  included mission in flight), "Generate Notes" (included missions, no notes),
  "Publish" (notes written, or a patch of commits alone; keeps its
  confirmation).
- ⋯ menu (`ReleaseActionsMenu`, `release-actions-menu.tsx`): a
  `buttonClass("secondary")` trigger with `aria-haspopup="menu"`,
  `aria-expanded` and `aria-label` "More release actions"; the menu `absolute
  right-0 top-full z-30 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-xl border
  border-surface-border bg-surface-elevated p-1.5 shadow-lg`, `role="menu"`,
  kept mounted with `hidden` while closed. Items are ghost `sm` `ActionButton`s
  with `role="menuitem"`: the actions that are not primary (Prepare release,
  Generate/Regenerate release notes, Publish the release), a separator, then
  "Publish major version vX.0.0". Each keeps its confirmation. Escape closes,
  ArrowUp/ArrowDown move between items, a click outside closes.
- Tracker `ReleaseProgress` (`border-t px-5 py-3`): an `ol` "Release progress",
  `flex flex-col gap-2 sm:flex-row`, four steps Prepare → Generate Notes →
  Review → Publish, each a `h-6 w-6` dot: done `bg-success-soft
  text-success-strong` with ✓, current `bg-accent-soft text-accent-strong`
  (`aria-current="step"`), upcoming `bg-surface-alt text-muted-foreground`,
  joined from `sm:` by a `border-t border-surface-border` rule. Review is
  current while the release is "planned", Publish once Kairen marked it
  "ready".
- Meta row `text-xs text-muted-foreground`: a calendar icon and "Target date"
  (the next patch window, `tabular-nums`), "Included n missions · n commits",
  "Readiness n/m missions ready"; each only when it has a value.
- Included missions: rows with the number as a pill `text-[11px]
  font-medium` (success tones once merged), the title linked, `StatusBadge`.
  Commits: the short SHA `font-mono text-xs text-muted-foreground` and the
  message linked. Blockers in `text-xs text-warning-strong`. Release notes,
  the Coordinator's plan details and "Plan more missions" are `<details>`
  rows (notes open at Review and Publish).
- Loading (`releases/loading.tsx`, `NextReleaseSkeleton`): the same card with
  `bg-surface-alt` bars for the version, the four steps and the button,
  `motion-safe:animate-pulse`.
- Empty (`NextReleaseEmpty`): `EmptyState` "No upcoming release yet" with
  "Prepare the next release"; no tracker, no menu.
- Error (`NextReleaseError`): `role="alert"` `rounded-lg bg-danger-soft px-3
  py-2 text-sm text-danger-strong` "Couldn't load the next release: …", and
  nothing else in the card.

### Release history (`release-history.tsx`, `ReleaseHistory`, Releases page)

A paginated, searchable table of published releases (PR #733), in a `Card`
with `CardHeader` "Release history", the release count, and the description
"Published releases, newest first. Open a release for its missions and
notes." (`sortReleasesNewestFirst`, `filterReleases` and `paginate` in
`release-history-model.ts`, `RELEASES_PER_PAGE = 10`).

- Controls row (only without an error and with at least one release): `flex
  flex-col gap-3 border-b border-surface-border px-5 py-3 sm:flex-row
  sm:items-center sm:justify-between`. A `type="search"` field (sr-only label
  "Search releases", placeholder "Search by version or title…") with `h-8
  w-full rounded-lg border border-surface-border-strong bg-surface px-2.5
  text-xs text-foreground focus:border-accent focus:outline-none
  pointer-coarse:min-h-11 sm:w-56`, and an `aria-live="polite"` `text-xs
  text-muted-foreground tabular-nums` count: "N releases", or "M of N
  releases" while a search narrows it.
- From `sm:`, a `table-fixed` `text-sm` table (`data-release-history="table"`)
  whose header row is `border-b border-surface-border text-left text-xs
  font-medium uppercase tracking-wide text-muted-foreground`: Version
  (`w-28`), Title, Status (`w-28`), Released (`w-32`), Missions (`w-24`) and an
  sr-only "Actions" column (`w-56`); rows `divide-y divide-surface-border`,
  cells `px-3 py-2.5` (`px-5` first and last), the version `font-mono
  font-semibold tabular-nums` "v1.4.0", the title `truncate` with its full text
  in `title`. The date is a `<time>` (`flex flex-col tabular-nums`) with a
  `text-[11px] text-muted-foreground` relative time under it for releases less
  than 7 days old; an empty value is a muted "—".
- Below `sm:`, the same rows as cards (`data-release-history="cards"`, `flex
  flex-col gap-2 p-3`, each `rounded-xl border border-surface-border p-3
  text-sm` with a `grid-cols-[auto_minmax(0,1fr)]` `dl`).
- Actions per row: "Details" / "Hide details" (`ghost sm`, a `▸` that turns
  `rotate-90`, `aria-expanded`, `aria-controls`) and "GitHub release" (`ghost
  sm`) when the release has one, both `pointer-coarse:min-h-11`.
- Pagination: `<nav aria-label="Release history pages">` `flex flex-col gap-2
  border-t border-surface-border px-5 py-3 sm:flex-row sm:items-center
  sm:justify-between`, "Page N of M" and Previous / Next (`secondary sm`,
  `flex-1 pointer-coarse:min-h-11 sm:flex-none`, disabled at the ends).
- Empty: an `EmptyState` titled "Nothing released through Kairen yet — vX is
  in production" ("A release appears here once Kairen publishes it, from the
  Next release panel above."); no match: "No release matches “query”" ("Search
  by version (1.4.0) or by title."); a failed read: a `role="alert"` `m-5
  rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-strong` message.

### Merged behind a flag (`release-flag-field.tsx`, `MergedBehindFlags`, Releases page)

In the next release's card, under the "Included" list
(`releases/page.tsx`), the missions that ship dark (merged behind the release
flag of a deliverable that is not complete yet) are listed apart, one section
per flag; nothing renders when there is none. In the Next Release panel they
sit in a `border-t border-surface-border px-5 pb-4` row under the included
missions.

- Wrapper `mt-4 space-y-3`; each group is a `section` with
  `data-merged-behind="<flag>"`.
- Heading `h3` `text-[11px] font-semibold uppercase tracking-wide
  text-muted-foreground` (same as "Included"): "Merged behind" then the flag as
  a `code` pill `rounded-full bg-surface-alt px-2 py-0.5 normal-case
  text-foreground`.
- Explanation `mt-1 text-xs text-muted-foreground`: "<deliverable> is not
  complete: these missions stay out of the release notes until the release
  that completes it turns the flag on."
- Missions `ul` `mt-2 space-y-1.5`, each `li` `text-sm` holding a link
  "Mission #N — <title>" to the mission page, `block truncate hover:underline
  pointer-coarse:min-h-11`.

### Backlog (`backlog.tsx`, `/projects/[slug]/backlog`)

`BacklogPanel` is `space-y-6`: the page heading, then `BacklogBoard`
(`backlog-board.tsx`, a client component): the list `Card` and the selected
idea's detail panel. It follows the "AI recommendations" mockup (missions
#297 and #300). The page has no Audits card any more: the CISO and DPO
findings already in the backlog show as Security and Privacy ideas.

- **Heading** (`space-y-3`): `PageHeader` eyebrow "Backlog", title "AI
  recommendations", description "Ideas and improvements proposed by your
  specialized agents. Review, prioritize and launch the ones that create the
  most value.", the analysis button as `actions`. The page passes `ActionButton`
  `variant="primary"` `size="sm"`: "Start the analysis" (or "Analyze again" once
  a job exists), "Starting…", disabled while the job is pending. Beneath it:
  pending → `<p role="status">` `flex items-center gap-2 rounded-xl border
  border-surface-border bg-accent-soft px-5 py-3 text-sm text-accent-strong`
  with a `WorkingDot`, "Analysis in progress… the backlog updates when it
  finishes."; failed → `<p role="alert">` `rounded-xl border
  border-danger-border bg-danger-soft px-5 py-3 text-sm text-danger-strong`
  "The last analysis failed: <error>".
- **Layout** (`data-testid="backlog-board"`): `grid grid-cols-1 items-start
  gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]
  lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]`. Below `md:` the detail panel
  (`<aside data-testid="backlog-detail" class="min-w-0 md:sticky md:top-4">`)
  stacks under the list; from `md:` it sits at the right. Both columns are
  `min-w-0` and every row wraps, so nothing scrolls sideways.
- **Derived data** (`backlog-view.ts`, pure, no stored field):
  - Category: from the proposer's role, CISO → **Security**, DPO →
    **Privacy**; a Product Owner item is **Infrastructure** when its title or
    summary names deploys, CI, pipelines, hosting, Vercel, Docker, the
    database, Postgres/Neon, migrations, monitoring, logging, backups, caching
    or latency, or one of its files is under `.github/`, `infra/` or
    `scripts/` (or is a `Dockerfile`, `vercel.json`, `next.config.*`);
    **Product** otherwise.
  - **Impact** from the estimated monthly value: **High above $500/month**,
    **Medium above $100/month** (up to $500), **Low** at $100/month or less.
    Without a value estimate (an audit finding, or the Business Coach
    unavailable) it follows the priority: P0 and P1 High, P2 Medium, otherwise
    Low.
  - **Effort** from the estimated cost: **Low below $5**, **High above $12**,
    **Medium** from $5 to $12 (the default costs by size are $2, $6 and $15).
  - Constants `IMPACT_HIGH_ABOVE_USD`, `IMPACT_MEDIUM_ABOVE_USD`,
    `EFFORT_LOW_BELOW_USD`, `EFFORT_HIGH_ABOVE_USD`; `backlog.test.tsx`
    checks each boundary.
- **List card** (`Card min-w-0`), a toolbar `flex flex-col gap-3 border-b
  border-surface-border px-3 py-3 sm:px-4`:
  - Category tabs `<div role="tablist" aria-label="Categories" class="flex
    flex-wrap gap-1.5">`: "All ideas", "Product", "Security", "Privacy",
    "Infrastructure", each a `role="tab"` styled by the shared `tabClass`
    (`rounded-lg px-3 py-1.5 text-sm font-medium`; selected `bg-accent-soft
    text-accent-strong`, else `text-muted-foreground hover:bg-surface-alt
    hover:text-foreground`) with its count in a `rounded-full text-[11px]
    font-semibold tabular-nums` badge (`bg-surface text-accent-strong` on the
    selected tab, `bg-surface-alt text-muted-foreground` otherwise). Counts are over
    the items of the chosen status; "All ideas" is their total.
  - Two native selects `h-8 rounded-lg border border-surface-border-strong
    bg-surface px-2 text-xs`: "Sort" — "Sort by priority" (default: P0, then
    P1, then the rest by descending ROI, as `rankBacklogItems`), "Sort by
    newest" (creation date, descending), "Sort by ROI" (descending ROI alone;
    no ROI last, stored order kept on ties); "Status" — "All statuses",
    "Active" (default), "Explored", "Launched", "Obsolete".
  - Rows `<ol class="flex flex-col gap-2.5 p-3 sm:p-4">`, each `<li
    data-testid="backlog-item">` holding one `<button aria-pressed>` that
    selects it: `grid grid-cols-[2.5rem_minmax(0,1fr)_1rem] items-center
    gap-x-3 rounded-xl border px-3 py-3 md:grid-cols-[3rem_minmax(0,1fr)_1rem]
    md:px-4`, `border-surface-border bg-surface
    hover:border-surface-border-strong`, selected `border-accent
    bg-accent-soft`. Inside: the proposer's portrait (`RoleAvatar`, `rounded-full`,
    40 px below `md:` and 48 px from it: two fixed-size portraits, one hidden
    per layout; the auditor's for an audit finding, the
    Product Owner's otherwise); the title `text-sm font-semibold`, with no
    description text under it (PR #770: the summary is left to the detail
    panel, where it is `text-[13px] leading-5 text-muted-foreground
    wrap-anywhere` under the title); chips (role "PO" / "CISO" /
    "DPO" `bg-surface-alt`, category `bg-accent-soft text-accent-strong`, and
    the status pill for an item that left the queue: Explored `info-soft`,
    Launched `accent-soft`, Obsolete `surface-alt`); then a wrapping row with
    the priority pill ("P1 · High": P0/P1 High `danger-soft`, P2 Medium
    `warning-soft`, P3 Low `surface-alt`; none without a priority), "High
    impact" and "Low effort" each with a `LevelBar`, and the age
    (`relativeTime`); a chevron at the right. No action sits in a row.
  - `LevelBar`: `role="img" aria-label="Impact: High"`, three `h-1.5 w-2.5
    rounded-full` segments, as many `bg-accent` as the level (High 3, Medium
    2, Low 1), the rest `bg-surface-border-strong`.
  - Empty: `EmptyState` "No analysis yet" (no job) or "No active items" (job
    present); "No ideas match" when a tab or status leaves nothing.
- **Detail panel** (the selected row, the first one until the owner clicks
  another), a `Card`:
  - Head `border-b px-4 py-4`: the proposer's 32 px portrait and role, the
    category chip and the age; the title `<h2>` `text-base font-semibold`; the
    summary.
  - Tabs `role="tablist" aria-label="Idea"`: Overview, Details, Analysis
    (`border-b-2`, selected `border-accent text-accent-strong`).
    - Overview: "Why this matters" (`rounded-xl bg-surface-alt`: the value
      rationale, else the auditor's severity, confidence, area and fix, else
      the missing-estimate note); three tiles (`rounded-xl border bg-surface-alt`)
      Impact, Effort and Priority with their `LevelBar`; "Acceptance criteria"
      as a checklist (a `text-success-strong` check per criterion), or "None
      yet: the mission's specification writes them when you create it."
    - Details: a `<dl>` of status, size, estimated cost (and "default
      estimate"), and for an audit finding severity, area, rule and fix; the
      files (`font-mono text-[11px]`); then the owner's priority select
      (`BacklogPrioritySelect`: "None" except for an audit finding, "P0 ·
      Immediate" … "P3 · When there is room", saved on change) and "Open an
      exploration" ("Opening…", `exploreBacklogItemAction`).
    - Analysis: ROI "N×", Value "≈ $X/month", estimated cost, ROI rank "#N"
      (P0 and P1 items sit ahead of the ranking), and why Impact and Effort
      read as they do, with the thresholds above.
  - Footer `border-t px-4 py-3`: for an active item "Create mission"
    (`ActionButton variant="primary" size="sm"`, "Creating…",
    `launchBacklogItemAction` on the same `backlogItemTargets` the rows used)
    and "Keep in backlog" (`buttonClass("secondary", "sm")`, client-only: it
    calls no action, the item stays active, and a `role="status"` line reads
    "Kept in the backlog: the idea stays active."). For an explored or
    launched item, the link to "Exploration #N" or "Mission #N" instead.
  - The page passes these per item through `actions` (`backlogPanelItemActions`
    in `backlog-actions.tsx`, labels `BACKLOG_PANEL_ACTION_LABELS`).

### Assistant (`assistant-chat.tsx`, `/projects/[slug]/assistant`)

The page (`assistant/page.tsx`) is a `Card className="p-5"` with `CardHeader`
"Assistant" and `ProjectAssistantChat` (`assistant-provider.tsx`) inside. The
project overview lists it as a shortcut: title "Assistant", tone
`bg-accent-emphasis text-white`, card `bg-surface-alt`.

- **Dock layout** (`AssistantDockView`, `assistant-dock.tsx`; the page
  renders through the dock too). `<aside>` `theme-ink flex flex-col
  bg-surface`: an ink panel like the sidebar (Mission #286, after the
  dashboard mockup's Veqi panel), on the desktop panel and the mobile sheet
  alike; every class inside keeps its token name. Top to bottom, with no band
  besides these four (Veqi's opening message and the starter questions, below,
  are part of the thread):
  1. **Header**: one row `flex h-12 shrink-0 items-center gap-2 border-b
     border-surface-border bg-surface px-3` with three blocks (Exploration #44,
     option A):
     - *Identity* (`flex min-w-0 flex-1 items-center gap-2`): a 32 px
       `RoleAvatar role="assistant"` (`h-8 w-8 rounded-full`) in
       `BadgedAvatar`, badged only by a `WorkingDot` while a reply streams: no
       status dot at rest (no `bg-success` dot). Beside it the non-clickable
       `<h2 text-sm font-semibold>` "Veqi", with no seat line (no provider or
       model label, no link to `/agents/assistant`). Empty seat: the portrait
       at `opacity-50`, no badge, and a "Not seated" pill `mt-0.5 rounded-full
       bg-warning-soft px-1.5 text-[11px] font-semibold text-warning-strong`
       under the title.
     - *Project*: a `relative h-8 rounded-full border border-surface-border
       bg-surface-alt` pill around the native select
       (`aria-label="Project"`, `appearance-none
       rounded-full bg-transparent pl-8 pr-6 text-base sm:text-xs`), with an
       initial square (`h-[22px] w-[22px] rounded-md bg-accent-soft
       text-accent-strong`) and a custom SVG chevron over it
       (`pointer-events-none`). Without a target project the pill is
       `opacity-50` and the select disabled.
     - *Actions*: a segmented group `rounded-lg border border-surface-border
       bg-surface-alt p-0.5 gap-0.5` holding one SVG icon button (`ICON_BUTTON`:
       `h-8 w-8 rounded-md hover:bg-surface pointer-coarse:min-h-11
       pointer-coarse:min-w-11`), a chevron (`aria-label="Minimise Veqi"`,
       always enabled). There is no "New conversation": a project has one
       conversation, its thread, shared with WhatsApp and calls, loaded when it
       opens. No help sentence here.
  2. **Conversation list** (Mission #270; the same on every width, desktop
     panel and mobile sheet, no `<select>` variant): a vertical
     `role="tablist"` (`aria-label="Conversations"`,
     `aria-orientation="vertical"`) `flex max-h-36 shrink-0 flex-col gap-0.5
     overflow-y-auto border-b border-surface-border bg-surface p-1.5`, so past
     about four rows it scrolls by itself and never grows the panel. Each
     **conversation row** (`data-conversation-row`) is `flex min-w-0 shrink-0
     items-center gap-1 rounded-lg pr-1`:
     - *Active*: `bg-accent-soft text-accent-strong` (the Badges pairing);
       *inactive*: `bg-surface text-muted-foreground`, no accent.
     - *Hover / keyboard focus*, active or not: `hover:bg-surface-alt` and
       `has-[:focus-visible]:bg-surface-alt has-[:focus-visible]:ring-2
       has-[:focus-visible]:ring-accent` on the row (the tab button itself
       carries `focus-visible:bg-surface-alt focus-visible:outline-none`).
     - The tab button (`role="tab"`, `aria-selected`, `aria-label` = the full
       label) is `flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5
       pl-2.5 pointer-coarse:min-h-11`; its title (first question, or
       "Untitled" without messages) is one line, `min-w-0 flex-1 truncate
       text-sm font-medium`, ending in an ellipsis instead of wrapping.
     - Secondary metadata sits apart from the title as `text-xs
       text-muted-foreground`: the project name (`max-w-24 shrink-0
       truncate`, right of the title), shown only when the open conversations
       span at least two projects; the accessible name then reads "Alpha ·
       title".
     - The close "×" (`aria-label="Close"`, `h-6 w-6 rounded-md
       hover:bg-surface pointer-coarse:min-h-11 pointer-coarse:min-w-11`)
       ends the row; reopening the project loads its thread again.
  3. **Thread**: the one scrolling element, `data-assistant-scroll` `min-h-0
     flex-1 overflow-y-auto bg-surface p-4`, holding `AssistantThreadPane`.
     `UnseatedNotice` or the empty state (below) replace it when there is
     nothing to show.
  4. **Composer**: `<footer class="shrink-0 border-t border-surface-border
     bg-surface p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">` outside
     the scrolling element, so the field stays visible whatever the thread's
     height; the field is `rounded-xl border-surface-border-strong
     bg-surface-elevated`, lifted off the ink panel; the bottom padding honours the iOS safe area in the mobile sheet.
     Not rendered when the seat is empty.
- **Veqi's opening message** (`ProactiveAttentionMessage`,
  `assistant-chat.tsx`; only while the `ren-attention-cards` flag is on;
  replaces the former "En attente de vous" banner): when the project of the
  conversation shown (the selected project's before any) has attention items,
  the thread's first entry is a Veqi reply, laid out as any other (`<li
  data-message-role="assistant" data-proactive-message>`, portrait, "Veqi"
  author line), saying "You have N things waiting on you" ("You have 1 thing
  waiting on you" for one, `attentionSummary`) followed by one **Attention card** per
  item, with its buttons. It is built from attentionItems() on the server
  with no model call, and is never one of the conversation's messages: not
  stored, not sent to the model. Its items are read when the conversation is
  shown (the dock opened, another conversation or project selected) and kept
  while it stays shown, so a card just handled keeps its result after a
  refresh. Switching the dock's project lands on that project's latest
  conversation (a new one with none), so the message follows. With the seat
  empty it shows above `UnseatedNotice`; with no item there is none, and an
  empty conversation shows its help sentence as before.
- **Launcher** (the dock collapsed): Veqi's portrait card, 56 px wide, and no
  visible text, `<button type="button" aria-label="Open Veqi"
  data-assistant-launcher>` `fixed bottom-20 right-6 z-[19] flex h-[84px]
  w-14 shrink-0 cursor-pointer items-center justify-center rounded-[5px] p-0
  leading-none shadow-lg` (no border or background of its own), with a subtle
  `hover:ring-2 hover:ring-accent-soft` and a visible `focus-visible:ring-2
  focus-visible:ring-accent focus-visible:ring-offset-2
  focus-visible:ring-offset-background` (`focus-visible:outline-none`).
  `cursor-pointer` shows the pointer on hover (PR #694). Inside, `VeqiOrb
  size={56} portrait` with the launcher's mood: a `relative inline-flex
  shrink-0 rounded-[5px] [&>img]:block` span, `portraitHeight(56)` (`Math.round(width * 1.5)`, 84 px) high,
  holding `RoleAvatar role="assistant" size={56}` and the mood's ring around
  the card. Centering (PR #952): the button is `flex items-center
  justify-center p-0 leading-none shrink-0`, the round (non-portrait) `VeqiOrb`
  span is `relative inline-flex shrink-0 items-center justify-center
  rounded-full [&>img]:block`, and `.animate-attention-arrival` pivots on
  `transform-origin: 50% 50%`, so the icon is back in the middle when the
  wiggle ends.
  **Attention arrival** (Mission #267, option B): when the selected
  project's attention items (`attentionItems()`, the dock's `attention`
  prop for `active?.slug ?? targetSlug`) hold a key not yet seen for that
  project, the closed launcher plays `animate-attention-arrival` once
  (`globals.css`: `@keyframes attention-arrival`, a 0.7 s wiggle, rotate
  ±12° and scale up to 1.08, iteration count 1). The class is added to the
  launcher button and removed on `animationend`; the keys are then seen
  (`noteAttentionArrival`, one set per project, kept for the dock's life),
  so the same item never animates again, even after it leaves and comes
  back, and nothing loops while items stay pending. Switching project
  checks that project's own set. Keys arriving while the dock is open are
  marked seen without animating. With `prefers-reduced-motion: reduce` the
  class is never added (and is listed in the reduced-motion block) but the
  keys still count as seen. It is distinct from the streaming `WorkingDot`
  (a looping `animate-pulse-dot` badge in the open dock's header) and does
  not touch the notification bell.
- **`AssistantThreadPane`**: the thread part (follows the stream near the
  bottom, `JumpToLatest`; a new owner message goes back to the bottom).
  **`AssistantComposer`**: the composer part (draft, notice, send).
  The composer's notice (why the last question was refused) is `role="alert"`
  `rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs
  text-danger-strong`, above the form.
- **Long-message flag** (`AssistantComposer`, `assistant-chat.tsx`): a draft
  longer than `ASSISTANT_MAX_MESSAGE_CHARS` is not sent and stays in the field;
  the same notice element above shows `MESSAGE_TOO_LONG` ("This message is over
  {ASSISTANT_MAX_MESSAGE_CHARS} characters, which is more than the Assistant
  takes. Shorten it, or split it into several messages, then send again."). It
  replaces any other notice and clears when the draft changes. Only the most
  recent messages the server accepts are sent as history (`conversationOf`);
  the displayed thread keeps every message and has no extra element for this.
- **`UnseatedNotice`** (no agent holds the seat): `role="status"` `rounded-2xl
  border border-warning-soft bg-warning-soft p-5 text-sm text-warning-strong`;
  "The Assistant seat is not filled." is `font-semibold`; the reason is `mt-1`;
  the link to `/agents/assistant` is `font-semibold underline
  underline-offset-2`.
- **`AssistantThread`**, empty: Veqi's portrait at 40 px (`RoleAvatar
  role="assistant" size={40}`, `h-10 w-10 rounded-full`) above the lead-in
  "Ask Veqi anything about this project" (`mt-1 text-sm font-semibold
  text-foreground`) and the help sentence `text-xs
  text-muted-foreground` ("<agent> answers from this project’s state. Nothing
  is created until you confirm a card."), shown in an empty conversation and
  nowhere else. With messages: `<ol role="log" aria-label="Conversation">`
  `mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-5 sm:px-5`;
  `aria-live="polite"` for the active conversation, `"off"` otherwise, and
  `aria-busy` true while any message is streaming (so the full reply is
  announced once, at the end).
- **Thread layout**: the dock's scroller (`data-assistant-scroll`) is `flex
  min-h-0 flex-1 flex-col overflow-y-auto overflow-x-clip bg-surface` with no
  padding; the `<ol>` inside is `mx-auto flex w-full max-w-3xl flex-col gap-5
  px-4 py-5 sm:px-5` (it simply fills the narrow dock). Nothing scrolls
  horizontally: bubbles and replies use `min-w-0` and `[overflow-wrap:anywhere]`.
- **Project selector** (Mission #429, PR #1116): before the composer's field
  (`leading`, `assistant-chat.tsx`) the dock shows the same `ContextPicker` as
  Veqi Focus (`veqi-focus.tsx`): a round "+" button (`aria-label="Bring
  projects into the conversation"`, `h-9 w-9`, `pointer-coarse:h-11
  pointer-coarse:w-11`) opening a `w-72` list of checkboxes, "Projects in this
  conversation" (the same `FOCUS_MAX_PROJECTS = 8` cap: once reached the
  unchecked ones are disabled). It closes on Esc or a pointer-down outside.
  The picks (`selectedProjects`, none by default) are sent with each message
  as `projects`; with none the dock stays on the page's project, with some
  Veqi looks at those first, as in Focus.
- **Empty state**: `flex min-h-full flex-1 flex-col items-center
  justify-center gap-2 px-6 py-10 text-center`. An empty conversation shows the
  40 px portrait and the sentence `max-w-xs text-xs text-muted-foreground`.
  There is no start button (PR #620): the former "Nouvelle conversation sur
  {projet}" button is gone, and the header's "+" is the only way to start a
  conversation by hand. With no project at all the dock stacks the 48 px
  Assistant `RoleAvatar` (`h-12 w-12 rounded-full`), the title "Pas encore de
  projet" (`text-sm font-semibold`, the copy in `assistant-dock.tsx`) and "No
  project yet. Veqi talks about a project: create one first." (`max-w-xs
  text-xs text-muted-foreground`). For the instant before the conversation
  starts by itself, the scroller only centres the 40 px portrait (`flex
  min-h-full flex-1 flex-col items-center justify-center px-6 py-10`), with
  nothing to click. No dashed box.
- **Starter questions** (`StarterQuestions`, `STARTER_QUESTIONS` in
  `assistant-chat.tsx`; Mission #286): a conversation with zero messages
  offers three fixed questions ("What is the status of this project?", "What
  needs my attention?", "What should I do next?"), the same in the dock panel
  and the mobile sheet. A `data-starter-questions` block: the eyebrow "Start
  with" (`text-[11px] font-semibold uppercase tracking-widest
  text-muted-foreground`) over a `<ul>` `mt-2 flex flex-col gap-0.5 rounded-xl
  border border-surface-border bg-surface p-1`; each row is a `<button>` `flex
  w-full items-center gap-3 rounded-lg px-3 py-2.5 hover:bg-surface-alt`, with
  the `buttonClass` focus outline and `pointer-coarse:min-h-11`: the question
  (`text-sm font-medium text-foreground`) over a hint (`text-xs
  text-muted-foreground`), and a right chevron. Without an opening message
  it sits under the help sentence (`mt-4 w-full max-w-sm`); with one, below
  the log (`mx-auto w-full max-w-3xl px-4 pb-5 sm:px-5`): Veqi's opening
  message is not a message, so it does not hide them. A click sends the
  question through the composer's own send (`onSend`, the same streaming,
  page item and persistence as a typed one); the first message, picked or
  typed, removes the list for good. None while a reply streams, with the
  seat empty or without a project.
- **Opening on a conversation** (PR #620): the dock, the mobile sheet and the
  `/projects/[slug]/assistant` page land directly in a conversation of the
  target project: the one with the latest activity (`latestConversation`;
  each conversation records an `activity` ordinal when created and on each
  question, the later one in the list on a tie), or a new empty one when that
  project has none (`conversationToOpen`, and `autoStartProject` in the dock;
  other projects' conversations do not count). The launcher calls `openDock`
  with the target project. Nothing starts by itself while the dock is
  minimised, without a target project, or when the project's Veqi seat is empty
  (`UnseatedNotice` shows instead).
- **Default to the page's item** (PR #609): each message carries the item of
  the page it is sent from, read at send time (`pageItemFromPath`):
  `/projects/<slug>/missions/<N>` → Mission #N,
  `/projects/<slug>/explore/<N>` → Exploration #N, `/ideas/<id>` → that idea;
  any other page sends none. The server validates it (`pageItem`, a malformed
  one is dropped) and appends a "Current page" section to Veqi's system prompt:
  a request that names no mission, exploration or idea is about the page's
  item, and one named in the request takes precedence over the page. Nothing
  is drawn for it in the dock.
- **`Message`** (an `<li data-message-role="user|assistant">`). Owner: `<li
  class="flex justify-end">` with a `<p>` `min-w-0 max-w-[85%] whitespace-pre-wrap
  rounded-2xl rounded-br-md bg-accent-soft px-3.5 py-2.5 text-[13px] leading-6
  text-foreground [overflow-wrap:anywhere]` (plain text) starting with an
  `sr-only` "You: ". No avatar. Assistant: `<li class="flex min-w-0 gap-3
  text-[13px] leading-6 text-foreground">`, full width, no bubble and no
  border: Veqi's portrait at 28 px (`RoleAvatar role="assistant" size={28}`,
  `h-7 w-7 rounded-full`, decorative), then `min-w-0 flex-1` holding "Veqi"
  (`text-[11px] font-semibold text-muted-foreground`) and the reply through
  `RichAnswerText` (see "Rich formatting in Explorer and Assistant replies" below, called
  with `references={{ slug }}` for the conversation's project). A
  streaming row carries `aria-busy="true"` (`undefined` otherwise).
- **Streaming states**: thinking (streaming, no text yet) is one line `flex
  items-center gap-2 text-xs text-muted-foreground` with a `WorkingDot` and
  "Thinking…" (`role="status"` on the active conversation only) and no author
  row; while text
  arrives it simply grows under the author line; failed
  shows `role="alert"` `mt-2 rounded-lg border border-danger-border
  bg-danger-soft px-3 py-2 text-xs text-danger-strong`, prefixed "The answer stopped before the end. " when text
  was received or "No answer. " when not, then the error. Received text stays.
- **`ProposalCard`** (under the Assistant reply, a secondary accented block):
  `<form>` `my-3 flex flex-col gap-2 rounded-xl border border-l-2
  border-surface-border border-l-accent bg-surface p-4`. Eyebrow
  "Proposed exploration" / "Proposed mission": `text-[11px] font-semibold
  uppercase tracking-widest text-muted-foreground`. Fields (`FIELD`): `w-full rounded-lg
  border border-surface-border bg-surface px-3 py-2 text-sm text-foreground
  focus:border-accent focus:outline-none`; an exploration has a 3-row
  "Question to explore" textarea, a mission a "Mission title" input and a 4-row
  "Mission request" textarea; all `readOnly` once created. Footer: `flex
  flex-wrap items-center gap-2` (`mt-1`) with `buttonClass("primary", "sm")`
  (`w-full sm:w-auto pointer-coarse:min-h-11`) — "Open
  this exploration" / "Create this mission", "Creating…" while pending,
  "Created" (disabled) after — and `ActionResult`.
- **Attention card** (`AttentionProposalCard`, the `attention` variant of
  `ProposalCard`, shown when Veqi calls `show_attention_item`; the app shell
  always wires its action buttons): a `<div data-attention-card="{key}">`, not a form,
  with the same block classes `my-3 flex flex-col gap-2 rounded-xl border
  border-l-2 border-surface-border border-l-accent bg-surface p-4`. Eyebrow:
  the category's `ATTENTION_LABEL` in `text-[11px] font-semibold uppercase
  tracking-widest text-muted-foreground`; then "Mission #N" (`text-xs
  text-muted-foreground`, only when the item has a mission), the title (`text-sm
  font-semibold text-foreground [overflow-wrap:anywhere]`) and the explanation
  (`text-xs text-muted-foreground`). Footer: `mt-1 flex flex-wrap items-center
  gap-2` holding the item's own buttons (`AttentionButtons`, the body of
  `AttentionActions`: the decision options as `buttonClass("primary"|"secondary",
  "sm")`, or "Merge"/"Update branch" with "Open merge queue"). An unblock-flow
  blocker (a `blocked_mission` decision with options) adds an "Open mission"
  link (`buttonClass("secondary", "sm")`). A `knowledge_update` or
  `architecture` item, any other item with nothing to press here, and every
  card when the shell provides no actions, show only "View on desktop"
  (`buttonClass("secondary", "sm")`) to the item's page. Once a click settles
  the item, the buttons give way to `<p role="status">`: the action's message
  in `text-xs text-success-strong`, or "Already handled" (`ALREADY_HANDLED`) in `text-xs
  text-muted-foreground` when the decision was answered or the merge done
  before the click (no error shown, nothing left to click).
- **Mockup card** (`MockupCard`, shown when Veqi's `draw_mockup` drew and kept a
  screen version; after the proposal cards): `<div data-mockup-card="{versionId}">`
  `my-3 rounded-xl border border-surface-border bg-surface p-3` around
  `MockupFrame` (`mockup-frame.tsx`: `sandbox=""`, never `allow-same-origin`;
  the frame loads `/mockups/{versionId}`, served under
  `MOCKUP_RESPONSE_HEADERS`). Caption: the version label "Accueil v2" (`text-xs
  font-semibold text-foreground`) and "Open full size ↗" (new tab). With
  several versions of the screen drawn in the thread up to it, a `role="group"`
  "Versions of {screen}" row `mt-2 flex flex-wrap gap-1` of `v1`, `v2`…
  buttons (`rounded-md px-2 py-0.5 text-[11px] font-semibold tabular-nums`,
  `aria-pressed`; pressed `bg-accent-soft text-accent-strong`, others
  `text-muted-foreground hover:bg-surface-alt`) switches the frame to that
  version. While the call runs (`drawing` frame to `drawn`), the reply's text
  keeps streaming and a pending block (`data-mockup-pending`, same block
  classes) shows `WorkingDot` "Veqi dessine…" with the screen's name over an
  `h-40 animate-pulse rounded-lg bg-surface-alt` placeholder; it shows instead
  of "Thinking…" when no text came yet. A drawing that fails or is not kept
  adds no card.
- **Composer**: `<form class="flex flex-col gap-2">` with a `VoiceTextarea`
  (`rows={1}`, growing to 6 lines then scrolling: an effect sets the height
  from `scrollHeight` on each draft change, capped by `max-h-[calc(6lh+1rem)]`;
  no placeholder; `w-full resize-none overflow-y-auto rounded-xl border
  border-surface-border-strong bg-surface px-3 py-2 text-base
  text-(color:--input-foreground) focus:border-accent focus:outline-none
  sm:text-sm field`: 16 px below `sm:` so iOS does not zoom on focus; `.field`
  paints `--input-background`, which `:root` resolves from its own
  `--surface-elevated`, and `--input-foreground` is the `--foreground` token
  resolved in the same block, so the typed text keeps the theme's foreground
  on that field instead of the ink dock's light foreground on white; label
  "Message the Assistant", dictation label
  "Dictate your message"), `aria-describedby="assistant-composer-hint"` and
  `aria-keyshortcuts="Enter Shift+Enter Control+Enter Meta+Enter"` (omitted on
  a coarse pointer). The Send icon button sits at the right inside the field
  (`VoiceTextarea`'s `actions` slot: `absolute bottom-2 right-2 flex
  items-center gap-1`, field padding `pr-12`); the microphone sits outside
  the field, beside it (`VoiceTextarea` never draws it inside: a parent can
  place it elsewhere with `useVoiceInput` and `DictationButton`). Send is a
  `h-8 w-8 rounded-lg bg-accent text-white` icon button (an up-arrow `svg`,
  `aria-label="Send"`) with `pointer-coarse:min-h-11 pointer-coarse:min-w-11`
  (and `min-h-11 min-w-11` when the script detects `(pointer: coarse)`);
  disabled while busy or the draft is blank; its `aria-label` is "Answering…"
  while busy. Below the field, the hint `<p id="assistant-composer-hint"
  className="text-xs text-muted-foreground">`.
  - **Keyboard** (`composerKeyAction`): Enter sends; Shift+Enter and
    Ctrl/Cmd+Enter insert a newline at the selection (`insertNewline`, caret
    placed just after it); an Enter that confirms an IME composition
    (`isComposing` or `keyCode` 229) is left alone; on a coarse pointer Enter
    is not intercepted (it adds a new line) and only the Send button sends.
  - **Hint text**: "Enter to send · Shift+Enter or Ctrl/Cmd+Enter for a new
    line" with a fine pointer; "Tap Send to send; Enter adds a new line." on a
    coarse pointer.
  - **Log semantics**: the thread is `<ol role="log" aria-label="Conversation">`
    with `aria-live="polite"` only for the active conversation (`active`),
    `"off"` otherwise; the "Thinking…" `<p>` carries
    `role="status"` only when active.
- **Assistant avatar and seat card** (`role-avatar.tsx`): `ROLE_PORTRAIT`
  maps the `assistant` role to `/agents/assistant-mascot.webp` (Veqi's neon
  ringed-planet mascot on a round starry badge, a 512 px square WebP cropped
  to the badge's circle with transparent corners, larger than the other
  roles' 256 px files and scaled by next/image). Ava (`coordinator`) is the
  attached portrait `/agents/ava.png` (PR #1096). On the Agents role list only,
  `ROLE_LIST_PORTRAIT` (PR #1124) maps `assistant` to `/agents/veqi.png`, the
  new Veqi portrait, which `RoleAvatar` uses when its `list` prop is set, framed
  on the face (`object-position: left center`, the file is a square); the
  orb, the dock and chats keep the mascot. `RoleAvatar` is decorative (`alt=""`), `shrink-0 object-cover`;
  `size` is required and is set inline (`width`, `height`, `min-width`,
  `min-height` in px), so a portrait never grows with the screen or its
  container: no `%`, `vw`, `w-full` or breakpoint size. The Assistant uses the same sizes as the other roles:
  the roster card (`AgentCards`) shows it at `CARD_AVATAR_SIZE` (112 px,
  `self-start`) beside the card's text at every width; the agent page header as `h-16 w-16
  rounded-full` (64 px); 40 px `rounded-full` and 24 px in the Workflows lists.
  No Assistant-specific classes or colors exist; the dock shows it at 56 px
  in the launcher bubble, 32 px in the header, 48 px when there is no project,
  40 px in an empty conversation and while one starts, and 28 px beside the author line of each
  reply.
- **Shell provider** (`AssistantProvider` in `src/app/(app)/layout.tsx`): it
  wraps `FlashProvider` and the page inside `<main className="flex-1">` and
  renders no element, so it adds no layout box. It keeps the conversation (one
  per project) above the pages so a stream continues across navigation;
  returning to the page shows the same thread. Only the active conversation is a
  live region.

### Voice call view (`VeqiVoicePanel.tsx`, Veqi dock)

While a spoken conversation with Veqi runs, the dock shows the call view over
everything under its header (the header, with Veqi and the project picker,
stays). Veqi's organism (`speech/organism/`, three.js, loaded only when a call
opens) fills the panel; under it:

- a 7-bar waveform following the voice that is heard, then the phase in
  letter-spaced `text-base` and its hint in `text-sm text-muted-foreground`,
  as a `role="status"`: "Connecting / Veqi is joining the call…",
  "Listening / Veqi is hearing you…", "Thinking / Veqi is working on it…",
  "Speaking / Veqi is answering…", and "Muted / Veqi can't hear you";
- how hard Veqi thinks about a spoken question, a segmented control
  (`role="group"` "Voice effort", `rounded-lg border border-surface-border
  bg-surface-alt p-0.5`; buttons `rounded-md px-2.5 py-1 text-xs font-medium
  pointer-coarse:min-h-11` with `aria-pressed`, the active one
  `bg-accent-soft text-accent-strong ring-1 ring-accent/40`): "Fast"
  (default), "Balanced", "Deep", kept in the browser
  (`veqi-voice-effort`); "réfléchis bien", "analyse en profondeur", "think
  hard", "think carefully" or "in-depth analysis" in the question asks for
  Balanced, "réfléchis vraiment à fond" or "think really hard" for Deep;
- three 56 px round buttons with a label under each: **Mute** (pressed:
  accent tint, label "Unmute"), **Keyboard** (hides the call view, the call
  goes on; the composer's wave button brings it back) and **End call**
  (danger tint, the only destructive action).

**Action cards under the face** (PR #1085, `VoiceCards`): the cards Veqi
proposes during the call (`cards`, from `useVeqiVoice`'s `sessionCards`: the
cards of the answers from the call's first message on) show under its face,
in `<div role="region" aria-label="Veqi's cards" data-veqi-voice-cards=""
className="relative mt-auto max-h-[45%] min-h-0 overflow-y-auto px-4">` with a
`mx-auto w-full max-w-md` column. They are the thread's own `ProposalCard`s
(an attention card has its `AttentionButtons`, and reads "Already handled"
once handled), confirmed with the `confirm` action passed to
`VeqiVoicePanel` (without it no card shows), without going back to the
thread. While cards show, the status and buttons block loses `mt-auto`, so the
cards sit at the bottom edge. **Auto-close** (PR #1121): `useOpenCards` keeps
the keys of closed cards; a card's `onSettled` (called by
`AttentionProposalCard` once its action succeeded or found the item "Already
handled") closes it, so an accepted or dismissed card leaves the call view
at once, with no timer. A failed action keeps its card and its error.

Each phase has its own organism palette: listening blue, thinking gold,
speaking magenta. With reduced motion or without WebGL 2 the organism is
not drawn and the panel keeps its status and buttons.

### Veqi Focus (`veqi-focus.tsx`, `veqi-focus-layer.tsx`, `veqi-focus-avatar.tsx`, `?veqi=`)

Kairen's main conversation space with Veqi, taking over from explorations.
It is a layer over the page the owner is on, not a page: it opens while the
address carries `?veqi=` (a conversation's id, or `new`; `veqi-project=`
names the project a new conversation starts with), from the sidebar's
**Veqi** entry (`VeqiFocusLink`) or Explore's button. Its close button (the
exit of PR #1027) is `<button type="button" aria-label="Close Veqi"
title="Close (Esc)">` `flex h-8 w-8 items-center justify-center rounded-lg
text-muted-foreground transition-colors hover:bg-surface-alt
hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent
pointer-coarse:min-h-11 pointer-coarse:min-w-11` with the close icon; it
(`closeFocus`) stops the voice call, closes the answer streams' session and
closes the layer. It closes with Esc,
its × ("Close Veqi") or a click on the backdrop, the page behind unchanged.
An old `/veqi` link redirects to the dashboard with the layer open. The
layer is portalled into `<body>`: the page dims (`.veqi-focus-backdrop`,
`backdrop-blur-sm`) behind a sheet of frosted glass (`.veqi-focus-sheet`,
`backdrop-blur-2xl backdrop-saturate-150`, inset 12 px, 20 px from `lg`,
full screen on a phone), "Opening Veqi…" while the conversations load. The
blurs are utilities, not CSS: the build keeps only the `-webkit-` prefix of
a `backdrop-filter` written in `globals.css`. The assistant dock hides while
the layer is open. An immersive deep-blue space (`.veqi-focus`, the same in both themes, as the
navy panels are): it redefines the theme tokens inside, so its components
still use `bg-surface`, `text-foreground` and the rest. The history is a
`.veqi-focus-panel` (the glass of the app's sidebar); the composer, the
starters and Veqi's answers are `.veqi-focus-glass`. Under the Instrument
skin Focus keeps its glass and its rounded corners (the history panel
included).

- **History** (left, `lg:w-72`, a drawer below `lg`): Veqi's 26 px mark and
  name (a dot when answers wait) with a bare "Hide conversations" («), then
  **New conversation** (⇧⌘O, an accent-tinted row), the search field
  ("Search conversations...", ⌘K), the tabs All / Pinned / Today / This week
  as a segmented control, then the conversations grouped Pinned, Today,
  Yesterday, This week, Older under uppercase captions. A row: title (a pin
  before it when pinned), time, and the last answer's first words; the
  current row is `accent-soft` with a 2 px accent bar on its left. What the row waits for
  sits at its end: a `WorkingDot` while Veqi answers (the line says the step,
  "Reading src/app/page.tsx"), a "Decision" warning pill when the answer holds
  a card not acted on, an accent dot when it is unread. **Delete
  conversation** (PR #1107): each row (`<li className="group/row relative">`)
  carries a trash button, `absolute right-1.5 top-1.5 flex h-7 w-7
  items-center justify-center rounded-lg bg-surface-elevated
  text-muted-foreground opacity-0 transition-opacity hover:text-danger-strong
  group-hover/row:opacity-100 focus-visible:opacity-100
  pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:opacity-100`
  (`aria-label="Delete conversation: <title>"`, `title="Delete
  conversation"`): shown on hover or focus, always on touch. It is absent
  while Veqi answers or streams in that conversation. It opens
  `DeleteConversationDialog` (a modal `<dialog>`): nothing is removed until
  "Delete conversation" is chosen, Cancel or Esc only closes it, it stays open
  while the `DELETE /api/veqi/focus/conversations/<id>` runs and reports a
  failure inline; a 404 counts as deleted. "New conversation"
  (⇧⌘O) closes the panel. A new conversation is listed once its first
  message is sent.
- **Veqi** (alone in the middle of an empty conversation, 144 px on a phone,
  224 px from `sm`; once the thread has messages, from `lg` in a column
  beside it (`w-[38%]`, a hairline between), so a spoken conversation is
  read as it goes, and below `lg` a 48 px Veqi in the header):
  the organism in Focus's blues, screened onto the page over an accent glow,
  then "Veqi", "Your AI partner, everywhere." (or the phase: Ready,
  Listening, Thinking, Speaking, Muted, Connecting…) and the pill **Talk to
  Veqi** between two waveforms. A click on Veqi or on the pill starts the
  spoken conversation, another ends it ("End conversation"); "Mute
  microphone" shows during a call. In an empty conversation the thread area is a
  size container and the avatar takes the height left by the pill and its
  status row, so the pill shows without scrolling. When the chosen voice has
  no API key, the pill is a link, **Add a key to talk**
  (`/settings/connection`), over "Talking with Veqi uses an OpenAI API key." What the owner says is transcribed live
  as a dashed bubble ("Listening…") until it is sent. Reduced motion or no
  WebGL 2: a still accent sphere. The face is drawn by `VeqiFocusAvatar`
  (`veqi-focus-avatar.tsx`) in characters on a canvas that overflows its
  button (`pointer-events-none absolute inset-[-25%] h-[150%] w-[150%]`) at
  full opacity: no fade mask over it (PR #1091) and no halo behind it (PR
  #1120). The face is enlarged (PRs #1093, #1120): `FOCUS_FACE_SCALE = 0.6`
  of the canvas height (it was 0.44; `compact` keeps 0.5), and the button is
  `aspect-square w-[min(100%,26rem)]` (`size="lg"`) or `aspect-square w-36
  sm:w-56` (`size="md"`, a phone's empty conversation) or `h-12 w-12`
  (`compact`).
- **Header** (56 px, a hairline below): « when the history is hidden, the
  conversation's title, then the 48 px Veqi (below `lg`), the … menu and ×
  as bare icon buttons. An incognito conversation shows `IncognitoBadge`
  after its title for the whole session (`inline-flex rounded-full border
  border-surface-border bg-surface-alt px-2 py-px text-[11px] font-semibold
  text-foreground`, an eye-off icon then "Incognito", truncating when the
  header is narrow): informational, never a status color. It has no … menu
  (nothing to pin or rename).
- **Incognito** (`IncognitoToggle`): above the composer of a new
  conversation, until its first message (or file) only, a checkbox
  `role="switch"` (`h-4 w-4 accent-accent`, the settings toggles' pattern,
  `focus-visible:outline-accent`) labelled "Incognito mode", with a hint
  that says what it does; off by default, it flips at once. On, nothing of
  the conversation is kept by the server, it is never listed in the history
  (no placeholder, the empty state unchanged), its address stays
  `?veqi=new`, and its files are deleted from the store when the session
  ends: another conversation opened, a new one started, Focus closed or the
  page left. An existing conversation never offers it.
- **Thread** (centred, `max-w-3xl`, like the composer): the owner's messages right-aligned in glass bubbles with their
  initial; Veqi's answers in a glass panel beside its mark, Markdown through
  `RichAnswerText` (`.veqi-focus-answer`: a top-level numbered list is drawn
  as steps, filled circles on a thin line), the time at the bottom right.
  While Veqi works: "Thinking…", then what it is doing. Cards (a mission
  names its project above it) and mockups follow the text; a card acted on
  becomes a success line with **Open**. A file the owner attached is a
  message of its own on their side, shown as `AttachmentGallery` (an image's
  thumbnail, or a card reading "PDF", "Word", "Excel", "PowerPoint", "CSV",
  "Markdown" or "Text"; name and size below; a click opens the file).
  A PDF, Word, Excel or PowerPoint file whose content was extracted when
  attached (Mission #446, `FocusDocumentExtract`) adds a closed `<details>`
  under the gallery (`ml-auto mt-2 w-full max-w-xl rounded-lg border
  border-surface-border bg-surface text-xs`): its summary "▸ Extracted
  content of **name** · N pages / sections / sheets / slides" (plus " (cut
  to fit)"), and open, a `max-h-96 overflow-y-auto` list of sections, each
  an uppercase `text-[11px]` title over its text (`whitespace-pre-wrap`); a
  sheet is a table (`overflow-x-auto`, first row `font-semibold`, rows
  divided by `border-surface-border`).
- **Composer** (bottom, `max-w-3xl`): the projects brought into the
  conversation sit above the bar as removable glass chips in one row that
  scrolls sideways. The bar (glass, `rounded-[1.75rem]`) is laid out as
  ChatGPT's: the text on its own full-width row, growing to 12 lines
  (288 px) then scrolling, with no box of its own in any skin
  (`.veqi-focus-bare`); below it **+** (the projects) on the left, the
  paperclip "Attach a file" beside it (only with a Blob store; images, PDF,
  TXT, MD, CSV, DOCX, XLSX, PPTX up to 25 MB, also pasted into the bar),
  then the
  effort picker (**Simple** "A quick answer, in seconds.", **Balanced**
  "Checks the code and the facts, then answers clearly.", **Complex**
  "Investigates in depth on a stronger model. Can take a few minutes.") as a
  bare text button and the round accent Send (36 px, 44 on touch) on the
  right. Nothing else: no model, tool or connector is shown. Above the bar,
  a refused file reads `role="alert"` "“name” was not attached: <kinds>
  only." in a `border-danger-border bg-danger-soft` row (× dismisses), and
  each file uploading is a glass chip "Uploading… N%" (`role="status"`),
  a danger chip with the reason and × when it failed. An upload never
  disables the field, Send or the spoken conversation; the chip goes once
  the file is in the thread.
- **Empty conversation**: Veqi alone, no suggested prompts.
- **Menu** (… top right): Pin / Unpin, Rename (the title becomes a field),
  Veqi settings (`/veqi/settings`).

### Rich formatting in Explorer and Assistant replies (`answer-text.tsx`, `RichAnswerText`)

The Explorer’s answers (exploration page, idea transcript) and the Assistant’s
bubble text are rendered by `RichAnswerText` as React elements, never HTML.
Wrapper: `min-w-0 break-words text-[13px] leading-6 text-foreground`. Both
agents are told the same subset (`FORMATTING_RULES`,
`src/lib/control-plane/agents/answer-format.ts`). The Explorer’s answer prompt
fixes the shape of an answer so it is read in seconds: a verdict line opening
with a tone badge (`:success[Feasible]`, `:warning[Feasible with caveats]`,
`:danger[Not as asked]`, `:info[Explained]`, in the human’s language), a
**Key points** list of 3 to 5 one-line bullets, then the detail in collapsed
sections the reader opens on demand. Blocks:

- Paragraph: `<p className="mb-2 last:mb-0">`; consecutive lines are joined with
  `<br />`.
- Heading (`#` to `######`): `#`/`##` is `<h3 className="mb-1.5 mt-4 text-sm
  font-semibold text-foreground first:mt-0">`; `###` and deeper is `<h4>` with
  `text-[13px]` instead of `text-sm`.
- Unordered list: `<ul className="list-disc space-y-1 pl-5
  marker:text-muted-foreground">`; ordered: `list-decimal`, same classes;
  items are `<li>`, nesting by indentation.
- Quote (`>`): `<blockquote className="border-l-2 border-surface-border-strong
  pl-3 text-muted-foreground">` with a `<p>` per line.
- Code block (fenced): `<pre className="my-2 max-w-full overflow-x-auto
  rounded-lg border border-surface-border bg-surface-alt p-3 font-mono text-xs
  leading-5">`.
- Table: `<div className="my-2 max-w-full overflow-x-auto">` around `<table
  className="w-full border-collapse">`; `<thead
  className="bg-surface-alt">`; header cell `<th scope="col">` and body cell
  `<td>` share `border-b border-surface-border px-2 py-1 text-xs` plus `text-left`,
  `text-center` or `text-right` from the separator row, the `<th>` adding
  `font-semibold`.
- Collapsible section (a `<details>` line, or `<details open>`, an optional
  `<summary>Title</summary>` line, Markdown blocks, a `</details>` line; the
  only HTML form understood): `<details className="my-2 rounded-xl border
  border-surface-border px-3.5 py-2.5">`, folded unless `open`, with
  `<summary className="cursor-pointer select-none text-[13px] font-semibold
  text-foreground hover:text-accent-strong pointer-coarse:min-h-11
  pointer-coarse:leading-[2.75rem]">` (the title’s inline Markdown rendered;
  "Details" when there is none) and the content in `<div className="mt-2">`.
  Sections nest; a section not closed yet (streaming) shows what it has.

Inline elements:

- Inline code: `<code className="rounded bg-surface-alt px-1.5 py-px font-mono
  text-[12px]">`.
- Link (http/https only): `<a target="_blank" rel="noopener noreferrer"
  className="font-medium text-accent-strong underline
  decoration-accent-soft underline-offset-2 [overflow-wrap:anywhere]
  hover:decoration-accent-strong hover:underline">`.
- Mission / Exploration reference ("Mission #N", "Exploration #N", with
  `references`): a `Link` chip `inline-flex rounded-md bg-accent-soft px-1.5
  py-px text-[12px] font-semibold text-accent-strong`, to
  `/projects/<slug>/missions/N` or `/projects/<slug>/explore/N`. Only plain
  text is linked: the label of any other Markdown link (relative, `mailto:`, …)
  stays plain text, and so do `Mission #N` inside inline code.
- Bold `<strong>`, italic `<em>`, strikethrough `<del>`: no class.
- Highlight (`==text==`): `<mark className="rounded bg-warning-soft px-0.5
  text-foreground">`.
- Tone (`:success[…]`, `:warning[…]`, `:danger[…]`, `:info[…]`, `:accent[…]`):
  a `<span>` with `font-medium text-success-strong`, `text-warning-strong`,
  `text-danger-strong`, `text-info-strong` or `text-accent-strong`.

### Live Brief (`project-brief-panel.tsx`, `/ideas/new-with-veqi`)

- Placement: the page's right column (`lg:w-96 lg:border-l`), the Brief
  scrolling on top and "Ideas in progress" below it (`lg:max-h-56`); below `lg:`
  the column stacks under the conversation (`max-h-72 overflow-y-auto`).
- Header: "Brief" (`text-[11px] font-semibold uppercase tracking-widest
  text-muted-foreground`) and the **`BriefReadyIndicator`** pill "Brief ready":
  ready `bg-success-soft text-success-strong` with a `bg-success` dot, not
  ready `border border-surface-border bg-surface-alt text-muted-foreground`
  with a `bg-muted` dot and a title naming the missing sections.
- Sections, in order: Vision, Problem, Target, Value proposition, Business
  model, MVP scope, Out of scope, Selected screens, Long-term plan (an `<ol>`),
  Open questions; each a row `border-b border-surface-border px-4 py-3` with
  its uppercase label, an "Edited by you" chip once edited by hand, and a
  ghost "Edit" button. An empty section shows exactly "To discuss" (`text-sm
  italic text-muted-foreground`). Editing opens a textarea (one entry per line
  for lists) with "Save" / "Saving…" and "Cancel".
- Stack, the last row: "To discuss" until Veqi proposes one, then one entry per
  choice (`Framework:` muted, the name `font-medium text-foreground`, its
  justification below in `text-xs text-muted-foreground`), a primary "Validate
  stack" ("Validating…") with the muted hint "To change a choice, ask Veqi
  in the conversation.", and once validated a "Validated" chip
  (`bg-success-soft text-success-strong`) instead. "Brief ready" also waits
  for a validated stack ("Validated stack" in its missing list).
- **`BriefProposalCard`**: after the thread's messages, Veqi's change on a
  section edited by hand, in the proposal-card frame (`rounded-xl border
  border-l-2 border-l-accent bg-surface p-4`): "Veqi proposes a change to
  <Section>", the new value, and a primary "Apply" ("Applying…", "Applied").

### Launch the project (`project-launch-flow.tsx`, `/ideas/new-with-veqi`)

- **`LaunchProjectBar`**: once "Brief ready" is green and nothing is
  launching, a sticky row above the composer (`border-t border-surface-border
  bg-surface px-4 py-3 flex justify-end`) holding "Launch the project",
  `buttonClass("primary", "lg")` full width on mobile, `md` sizing from `sm:`.
  Not rendered otherwise (no disabled state), nor while the recap is open.
- **`LaunchRecap`**: a Veqi message (avatar, "Veqi" label) whose body is a
  `rounded-2xl border border-surface-border bg-surface-alt p-4` list of
  label/value rows (`text-xs text-muted-foreground` / `text-sm font-medium
  text-foreground`): Name, Target, MVP scope, Stack, then the GitHub
  repository to create (an `owner/name` field, prefilled from the owner's
  linked projects). "Confirm" (`primary sm`, focused when the recap appears)
  and "Cancel" (`secondary sm`); once acted on, a static `text-xs
  text-muted-foreground` "Confirmed" or "Cancelled".
- **`LaunchStepMessage`**: one Veqi message per pipeline step, in order, up
  to the running or failed one: its title, then an `aria-live="polite"`
  status pill (`rounded-full px-2 py-0.5 text-[11px] font-semibold`): Pending
  `bg-surface-alt text-muted-foreground`, running `bg-accent-soft
  text-accent-strong` with a `WorkingDot` and the present-tense text
  ("Creating the project…"), Done `bg-success-soft text-success-strong`,
  Failed `bg-danger-soft text-danger-strong` followed by Veqi's explanation
  (`text-sm text-foreground`) and "Retry this step" (`buttonClass("danger",
  "sm")`). A retry reuses the same message.
- **`LaunchedMessage`**: Veqi's closing message, "<Name> is live…", with
  "Open the project" (`text-sm font-semibold text-accent-strong
  hover:underline`) to `/projects/<slug>`. **`LaunchedSessionStatus`**, in the
  session header: a "Launched" pill (`bg-success-soft text-success-strong`)
  and the same link.
- **Veqi during the build** (M7, `veqi-thread.ts`): the launched session stays
  the project's thread. Veqi posts a short reply there, laid out as any other,
  for a merged milestone (its name and a link to the pull request), a
  deployed preview (its link), a blocker waiting for the owner and a release
  ready to approve. The last two carry the decision's `AttentionProposalCard`
  under the text, with the same buttons as the Overview and Veqi's dock. The
  owner keeps asking in the composer; Veqi answers from the project's read
  tools.

### Create a mission from an idea (`idea-detail.tsx`)

- **`IdeaMissionAction`** (idea page, and each `IdeaList` row inside `mt-2`):
  once the idea has a mission it is a `Link` "Mission #N" with
  `buttonClass("secondary", "sm")` to `/projects/<slug>/missions/N`; else, for
  a `saved` idea, a `<div className="space-y-3">` with the trigger button
  "Create a mission" (`buttonClass("secondary", "sm")`, `aria-expanded`,
  `aria-controls`, disabled while the form is open); other statuses render
  nothing. Cancelling closes the form and returns focus to the trigger.
- **`CreateMissionForm`**: `<form className="space-y-3 rounded-xl border
  border-surface-border bg-surface p-4">`. Field: `<div className="space-y-1">`
  with label "Request" (`text-xs font-medium text-foreground`) and a 6-row
  `<textarea name="request">` prefilled with the idea’s title, a blank line and
  its summary (`ideaRequest`): `w-full rounded-lg border
  border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground
  focus:border-accent focus:outline-none sm:text-sm`, `aria-invalid` on error.
  Then `MissionModeSelect name="mode"` (default: the idea’s mode, else
  "guided").
- **States**: error `<p role="alert" className="text-xs
  text-danger-strong">` under the mode select; buttons in `flex items-center
  gap-2`: submit `buttonClass("primary", "sm")` "Create mission" ("Creating…"
  and disabled while pending) and `buttonClass("secondary", "sm")` "Cancel"
  (disabled while pending). Success flashes "Mission created" and opens the
  mission.

### Friction review (`friction-review.tsx`, `/friction`)

The page (`friction/page.tsx`) is `space-y-5 px-4 py-6
sm:px-6 lg:px-8 lg:py-8` with a `PageHeader` (eyebrow "Product Owner", title
"Friction review", description "Where your projects lost time, and what to
improve."). `FrictionReviewPanel` is `space-y-6` with two `Card`s (`ui.tsx`):

- **Header card**: `CardHeader` title "Friction review"; the description names
  the seat ("<agent> reads where your projects lost time over the last 30 days
  and proposes 3 to 5 leads for improving Kairen.") or, with no seat, "The
  Product Owner can't run: <reason>. Seat a Product Owner on the Agents
  screen.". The launch button is the `action` unless the review is blocked; the
  page passes `ActionButton` `variant="primary"` `size="sm"`: "Run the review"
  (or "Run the review again" once a review exists), "Reviewing…". When blocked
  with a seat, a `<p role="status" data-field="friction-blocked" class="px-5
  pb-4 text-sm text-muted-foreground">` says why: seat unavailable (the
  description above), "A friction review is already running." or "There is not
  enough usage data yet to review friction.".
- **Latest leads card**: `CardHeader` "Latest leads" with the lead count and,
  once reviewed, the description "Reviewed <relative time>.". Leads are an `<ol
  class="space-y-3 px-5 py-4">`; each `<li data-field="friction-lead">` is
  `rounded-xl border border-surface-border px-4 py-3`:
  - a `flex flex-wrap items-center gap-2` row: "#N" (`text-xs font-semibold
    text-muted-foreground`) and the title (`text-sm font-semibold
    text-foreground`);
  - "Friction observed: " (label `font-semibold text-foreground`) in `mt-1
    text-xs leading-5 text-muted-foreground`;
  - the signals as `<ul class="mt-1 list-disc space-y-0.5 pl-5 text-xs
    leading-5 text-muted-foreground">`;
  - "Proposed improvement: " (label `font-semibold`) in `mt-1 text-xs
    leading-5 text-foreground`;
  - the **lead actions**, when `leadActions` is passed, in `mt-3 flex flex-wrap
    items-center gap-2`. The page passes two `ActionButton`s, `size="sm"`:
    "Open an exploration" ("Opening…", default `secondary` variant,
    `exploreFrictionLeadAction`) and "Save as idea" ("Saving…",
    `variant="ghost"`, `keepFrictionLeadAction`).
  - Empty: `EmptyState` "No friction review yet", with "Launch it to get 3 to
    5 leads, each with the signals it rests on." when there is enough data, or
    "There is not enough usage data yet: use Kairen on your projects for a
    while, then come back." otherwise.

### Kairen Pocket (`(mobile)/`, `/m`, `/m/[item]`, `/m/capture`)

Pocket is the mobile PWA. It uses the same color tokens as the app (no
Pocket-only token) and its own shell, with no sidebar and no TopBar.
`app/manifest.ts` serves `/manifest.webmanifest`: name "Kairen Pocket",
short_name "Pocket", `start_url` `/m`, `scope` `/`, `display` `standalone`,
SVG icons `/icons/pocket-192.svg` (192×192) and `/icons/pocket-512.svg`
(512×512, `any` and `maskable`). Its `background_color` is `white` and its
`theme_color` is `midnightblue`: CSS color names, not tokens (a manifest cannot
read CSS variables), so they do not follow `tokens.json` or the dark theme.

- **Shell** (`(mobile)/layout.tsx`): a `div` `mx-auto flex min-h-screen
  w-full max-w-lg flex-1 flex-col overflow-x-clip bg-background
  text-foreground` with a sticky `h-12` brand header (LogoMark, KAIREN,
  "Pocket" pill) above `<main>`; title "Kairen — Pocket". Rules in
  `responsive.md`, "Kairen Pocket".
- **Home** (`m/page.tsx` loads, `m/pocket-home.tsx` renders), in English, top
  to bottom: the **summary row** (`flex items-baseline gap-1.5`): the count
  `text-xl font-semibold tabular-nums`, `text-warning-strong` above 0 and
  `text-foreground` at 0, then "waiting" (`text-sm text-muted-foreground`) and
  "all projects" (`ml-auto text-xs text-muted-foreground`). A confirmation after
  an action (`?done=`, cut to 300 characters) is `<p role="status"
  class="rounded-xl border border-surface-border bg-success-soft px-4 py-3
  text-sm font-medium text-success-strong">`. The list, then the notifications
  card, then the bottom capture bar.
- **Pocket item card**: `<ul class="flex flex-col gap-2">`, each item one whole
  link to `/m/<key>`: `flex min-h-11 items-center gap-3 rounded-xl border
  border-surface-border bg-surface py-3 pl-4 pr-3 hover:bg-surface-alt`. The
  body is `flex min-w-0 flex-1 flex-col gap-1 break-words`: a meta line
  (`flex min-w-0 items-center gap-2`) with the project name (`truncate
  text-[11px] font-medium uppercase tracking-wide text-muted-foreground`), the
  **Pocket pill**, and the age (`ml-auto text-[11px] text-muted-foreground`,
  `relativeTime`); the title (`text-sm font-semibold leading-5 text-foreground`)
  and the explanation (`line-clamp-2 text-xs leading-5 text-muted-foreground`).
  A `›` chevron (`aria-hidden w-4 shrink-0 text-center text-xl
  text-muted-foreground`) closes the row.
- **Pocket pill**: the category label from `POCKET_ATTENTION_LABEL`, `inline-flex
  shrink-0 items-center whitespace-nowrap rounded-full bg-warning-soft px-2
  py-px text-[11px] font-semibold text-warning-strong`. One color for every
  category (no urgency colors).
- **Empty state**: `<div role="status" class="flex flex-col gap-1 rounded-xl
  border border-surface-border bg-surface px-4 py-8 text-center">` with
  "Nothing waiting" (`text-sm font-medium text-foreground`, shown once) and a
  `text-xs leading-5 text-muted-foreground` line.
- **Bottom capture bar**: always visible, `fixed inset-x-0 bottom-0 z-20 mx-auto
  w-full max-w-lg border-t border-surface-border bg-surface px-4 pt-3
  pb-[max(0.75rem,env(safe-area-inset-bottom))]`, holding the "+ Capture an
  idea" link to `/m/capture`: `flex min-h-11 w-full items-center justify-center
  gap-1.5 rounded-xl bg-accent text-sm font-semibold text-accent-foreground
  hover:bg-accent-emphasis`. The page ends with a spacer `h-[calc(4.5rem+env(safe-area-inset-bottom))]`
  so the bar never covers the last content.
- **Notifications card** (`notification-optin.tsx`, `NotificationCard`):
  `<section class="flex min-w-0 flex-col gap-3 break-words rounded-xl border
  border-surface-border bg-surface p-4">` with an `h2` "Notifications"
  (`text-sm font-semibold`). On load it calls `hasSubscriptionAction` (as
  `PushToggle` does): with a stored subscription it shows a success dot
  (`h-2 w-2 rounded-full bg-success`) and "Notifications enabled"
  (`text-sm font-medium text-success-strong`) instead of the button. Otherwise:
  the iPhone install hint outside standalone mode (`<p role="note"
  class="rounded-xl border border-surface-border bg-info-soft px-4 py-3 text-xs
  leading-5 text-info-strong">`), the button "Enable notifications"
  (`inline-flex min-h-11 items-center justify-center rounded-xl border
  border-surface-border-strong bg-surface px-4 text-sm font-medium
  text-foreground hover:bg-surface-alt disabled:opacity-60`) and the outcome
  line (`<p role="status" class="text-xs text-muted-foreground">`: "Permission
  denied" or "Activation failed").
- **Item screen** (`m/[item]/page.tsx`, one-thumb): a `<header class="space-y-1">`
  with the back link "← Kairen" (`inline-flex min-h-11 items-center text-sm
  text-muted-foreground hover:text-foreground`), the kicker "<project> ·
  <category>" (`text-[11px] font-medium uppercase tracking-wide
  text-muted-foreground`) and `<h1 class="text-xl font-semibold">`; then the
  explanation `text-sm leading-6 text-muted-foreground` and
  `MobileItemActions`. An item that is gone shows `<div role="status"
  class="space-y-3 rounded-xl border border-surface-border bg-surface px-4
  py-8 text-center">`: "Already resolved" (`text-sm font-medium
  text-foreground`), "This item is no longer waiting for you." (`text-xs
  text-muted-foreground`) and a "Back to the list" link styled like the
  "Capture an idea" link.
- **`MobileItemActions`** (`attention-actions.tsx`), resolved by
  `itemMobileActions`; the wrapper is `flex flex-col gap-3` and every control
  is `large` (`size="lg"`: `buttonClass` `min-h-11 w-full px-4 py-3 text-base`,
  and `ActionButton`'s form is `flex w-full flex-col gap-1`):
  - desktop-only item (a merge-less item with no decision, a `knowledge_update`
    or `architecture` decision, or a decision with no option, no free text and
    no unblock): only a link `buttonClass("secondary", "lg")` "Voir sur
    desktop" to the item's desktop page;
  - decision options or a clarification: `AttentionActions` `large` →
    `DecisionForm` `large`, whose options are `flex flex-col gap-2`, the first
    `primary` and the others `secondary`, `lg`; a clarification adds the
    dictated answer field;
  - a merge: `AttentionActions` `large` → `ActionButton` `primary` `lg` "Merge"
    / "Update branch" in `flex flex-col gap-2`, with no "Open merge queue" link;
  - a stalled developer (`stalled_development`): two `ActionButton`s, default
    `secondary` variant, `lg`, pending label "Sending…": "Hand over" and "Open
    pull request" (`unblockDevelopmentAction`).
  After a success they return to `/m?done=<message>`.
- **Quick capture** (`m/capture/page.tsx`, `capture.tsx`): same header as the
  item screen with `<h1>` "Capture". Without a project: the empty `<p>` of the
  list with "No projects". `CaptureForm` is `space-y-4`:
  - text: `<label class="block text-base font-semibold text-foreground">` "What
    is on your mind?" and a `VoiceTextarea` (6 rows, dictation label "Dictate
    your capture") `w-full resize-y rounded-xl border
    border-surface-border-strong bg-surface px-3.5 py-3 text-sm leading-6
    text-foreground focus:border-accent focus:outline-none focus:ring-2
    focus:ring-accent-soft`;
  - project: label `block text-sm font-semibold text-foreground` "Project" and
    a `<select>` `min-h-11 w-full rounded-xl border border-surface-border-strong
    bg-surface px-3 text-sm text-foreground` with the same focus classes;
  - two buttons in `flex gap-2`, each `inline-flex min-h-11 flex-1 items-center
    justify-center rounded-xl px-4 text-sm font-medium
    focus-visible:outline-2 focus-visible:outline-offset-2
    focus-visible:outline-accent disabled:cursor-not-allowed`: "Explore"
    (`border border-surface-border-strong bg-surface text-foreground
    hover:bg-surface-alt disabled:text-muted`) and "Launch a mission"
    (`bg-accent text-accent-foreground hover:bg-accent-emphasis
    disabled:bg-disabled-fill`); both are disabled while sending;
  - the result is `ActionResult`: error `<p role="alert" class="text-xs
    text-danger-strong">` ("Write or dictate something first", "Choose a
    project first"), success `<p role="status" class="text-xs
    text-success-strong">`. Text is cleared on success; the Explorer capture
    returns to `/m/capture`.

### Customers (`customers.tsx`, `/customers`, `/projects/[slug]/customers`)

What each application says about its customers ([docs](../docs/control-center/customers.md)).

- **Figures**: a row of `Stat` tiles — Customers (hint "N new in 30 days"),
  Active ("seen in the last 30 days"), and for a selling application Paying
  (`success` tone when above zero), Trials, Paid to date; Needs attention
  (`attention` tone when above zero). An application that does not sell yet
  shows only Customers, Active and Needs attention.
- **Needs attention**: a `Card` listing every customer with an alert, most
  severe first; each alert is a pill — `bg-danger-soft text-danger-strong`
  (critical), `bg-warning-soft text-warning-strong` (warning),
  `bg-surface-alt text-muted-foreground` (info). Empty: "Nothing to follow up".
- **All customers**: a `Card` with a search field (and an *All applications*
  select on the overview), a count, and a table that scrolls inside the card
  (`max-h-[36rem] overflow-auto`, sticky header); every header is a button
  that sorts (`aria-sort`). Status pills: Free, Trial (`info`), Paying
  (`success`), Complimentary (`accent`), Past due (`danger`), Canceled
  (neutral). Credits of 1,000,000 or more read *Unlimited*. Times are relative
  to the answer's own clock ("3 d ago").
- **Overview cards**: one per active project; the pill says Connected
  (`success`), Error (`danger`) or Not connected (neutral), with a link to the
  project's tab or its settings.
- **Not connected / failed**: an `EmptyState` naming the route to add and
  linking to `settings#customers`; a failed read is a `danger-soft` banner
  with the reason and "Check the connection".

### Branch map (`branch-map.tsx`, Dashboard and project overview)

The branches of every project's repository on one timeline, laid directly on
the page (no card behind it): one `main` line per project (`--surface-border-strong`,
3 px), each branch leaving it in a curve and merging back. Colors carry the
state only: `accent` a mission running, `warning` waiting on the owner (its head
breathes), `danger` a merge conflict (its head shakes, a dashed bridge to
`main`), `success` merged (the line fades to 50 %), `info` a branch opened
outside Kairen. Idle stretches over two hours shrink to a 44 px
`--surface-border` band labelled "N h idle".

- Motion: only what a new event added moves, once — a new branch draws itself
  (`animate-branch-draw`), a commit or head pops (`animate-branch-pop`), a merge
  ripples on `main` (`animate-branch-ripple`). All through `motion-safe:`.
- Time travel: the slider or a drag on the timeline shows the state at that
  moment; a `warning-soft` banner says which, with "Back to now". The future
  is veiled with `--background` at 70 %.
- No event feed below the map and no hover card (PR #1042). A click on a
  branch selects it: the others drop to `opacity={0.2}` and its stroke goes
  from `1.6` to `2.5`; its mission, pull request and last event show under the
  map (`data-branch-detail`), with "Open mission #N" as the primary action
  when it waits on the owner or is in conflict. A click on a release shows
  its version, project, time and missions, with "Open releases" (`secondary
  sm`) and "On GitHub" (`ghost sm`).
- Vertical size (PR #1034): the lane gap is `single ? 10 : 7` and each lane is
  `Math.max(single ? 0 : 38, (maxSlot * 2 + 1) * gap + (single ? 12 : 6))` px
  high (`maxSlot` `single ? 5 : 3`), so with several projects a lane never drops
  below the two label lines (name + "main · n open").
- Dashboard: tabs "All projects" and one per project. Project overview: no tabs.
- Empty: "No branch activity yet", with how to add the GitHub webhook.

### Connected apps (`connected-apps.tsx`, `/settings/apps`, `/connect/authorize`)

- `/settings/apps`, from the account menu: the card "Connect Claude" (numbered
  steps, `text-sm`; the address in a `font-mono text-xs` box with **Copy
  address**, the screen's only `primary` action, and a `role="status"` line
  that says "Copied"), then the card "Connected" with one row for each app: its
  name, "Connected <date>, last used <date>", and **Disconnect** (`secondary`
  `sm`, confirmed). Empty: "No app yet".
- `/connect/authorize` uses the centred card of `/login`: the question as the
  title, who the app will act as, what it can and cannot do in one bordered
  box, then **Allow** (`primary` `lg`) above **Cancel** (`ghost` `lg`), both
  full width. An app on the person's computer is never presented under the name
  it gives itself: the title says "an app on this computer", and the name comes
  after as its own claim. An invalid request shows one `danger-soft` line and
  no button.

### Navigation

The mobile header, its active link (`aria-current="page"` with
`bg-accent-soft text-accent-strong`), the account menu and the 44px touch
targets (`pointer-coarse:min-h-11`) are described in
[responsive.md](responsive.md).

The sidebar (`SidebarNav`) shows a project's tabs as an indented sub-list
under its row: `PROJECT_TABS`, the tabs of the project header (Overview,
Missions, Explore, Backlog, Merge queue, Releases, Flags, Customers, Coach, Knowledge
& settings; the Assistant has no tab, Veqi is reached through the dock
launcher); every project's tabs carry the header's counters (below). The
sidebar's scroll container hides its scrollbar so it never covers them. A chevron `<button>` (`rounded-md p-1.5
text-muted hover:bg-surface-alt`, `aria-expanded`, `aria-label` "Show/Hide
<name> tabs"), sibling of the project link, toggles it; the active project is
expanded on arrival. The sub-list is `ml-7 border-l border-surface-border pl-2`
with `flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-muted-foreground
hover:bg-surface-alt` entries; the matching tab (`isTabActive`) carries
`aria-current="page"` with `bg-accent-soft font-medium text-accent-strong`,
and the project row turns `font-medium text-foreground` without
`aria-current`. Details in [responsive.md](responsive.md), "Project tabs in the
sidebar".

- One project open at a time (PR #1019): opening a project closes the one that
  was open, and the open one is saved on the owner's record, so it stays open
  across navigation and reloads. The main entries (`MAIN_NAV`, without
  Explorations, Ideas and Pull requests since PR #699) and the row anatomy
  (status dot after the name, none when idle, PR #792) are in
  [responsive.md](responsive.md), "Main entries" and "Project tabs in the
  sidebar".
- Persistent header with Ren search (PR #767), then removed (PR #1015): PR
  #767 moved the desktop `TopBar` from the dashboard-only layout into the app
  shell, sticky at the top from `lg:` on every screen, reading Kairen mark,
  breadcrumb, search field, bell and account menu; the search field
  (`header-search.tsx`, no placeholder, only an `aria-label`) opened the Ren
  dock on a new conversation with the typed text sent as its first message,
  and a blank submission did nothing. PR #775 then dropped the Kairen mark
  from that header, since the sidebar already shows the logo, so the
  breadcrumb opened it. PR #1015 removed the desktop `TopBar` with its search
  field and breadcrumb (searching goes through Veqi): in the current code
  (`src/app/(app)/layout.tsx`) the bell is a `NotificationCenter
  align="start"` beside the sidebar's top-row `Logo` (`Logo.tsx`: `LogoMark`
  `h-8 w-8 shrink-0` and "Kairen" in `text-[17px] font-bold tracking-wide
  uppercase`, `inline-flex items-center gap-2.5`), so the one logo on
  desktop is the sidebar's, and the account menu sits at the sidebar's foot
  (below). The 48 px mobile header, unchanged by both, shows `LogoMark
  className="h-7 w-7"`, the `NotificationCenter` and a compact
  `AccountMenu`.
- Logo mark and favicon (PR #700): `LogoMark` is the brand's K icon,
  `LOGO_MARK_SRC = "/brand/kairen-k.png"` (`next/image`, intrinsic
  `width={64} height={64}`, the `className` sets the rendered size), also
  served as the favicon (`src/app/icon.png`).
- Outside click (PR #752): the account menu is a `DismissibleDetails` and the
  notification panel calls `useOutsideDismiss` (`outside-dismiss.tsx`): a
  `pointerdown` or `focusin` outside the open `<details>` closes it. Links in
  the menu are `MenuLink`s, which remove the `open` attribute when followed.
- The account menu at the sidebar's foot (`mt-3 border-t border-surface-border
  pt-3`, `AccountMenu placement="above"`) holds the e-mail, Settings, Agency,
  Mac app and Sign out; its entries are `block w-full
  rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground
  hover:bg-surface-alt pointer-coarse:min-h-11`.

#### Sidebar tab counters

Every project's Missions, Explore and Merge queue entries
(`SIDEBAR_COUNTED_TABS` in `navigation.tsx`) end with the project header's
counter pill, after the label (`min-w-0 flex-1 truncate`), whether the project
is the active one or was expanded through its chevron (PR #614):
`<span className="shrink-0 rounded-full bg-surface-alt px-1.5 text-[11px]
font-semibold text-muted-foreground">` — the header's `ProjectTabs` pill
(`rounded-full bg-surface-alt px-1.5 text-[11px] font-semibold
text-muted-foreground`) plus `shrink-0`. Same rule as the header: no pill at
zero or without a value. Releases and the other tabs show no counter.

- Values: `tabCounts` (`src/lib/control-plane/views.ts`), the pure helper the
  header's `projectTabCounts(view)` also uses — `missions` is the active
  mission count, `explore` the open explorations, `merge-queue` the merge
  plan's steps.
- Loading: `(app)/layout.tsx` calls `loadSidebarTabCounts(ownerId)`, and
  `service.sidebarTabCounts` returns every non-archived project's counters
  keyed by slug, from aggregated queries for all projects at once (mission
  counts by status, open-exploration counts) and a merge plan only for the
  projects with a mission ready to merge (any other's queue is 0) — never
  `loadWorkspace`, which a test guards. When those queries fail it returns
  `{}` and the sidebar just shows no counters.
- `SidebarNav` takes them as its optional `counts` prop (a record by slug) and
  looks each project's counters up by its slug. Once the open project's
  header `ProjectTabs` publishes its own `counts` through
  `TabCountsProvider`, the sidebar shows those for that project, so both
  refresh together; every other project keeps the loader's values.
- Scrollbar (PR #603): `SidebarNav` sits in `SidebarScrollArea`
  (`navigation.tsx`), `scrollbar-none mt-7 min-h-0 flex-1 overflow-y-auto`.
  `scrollbar-none` is a utility in `globals.css` (`scrollbar-width: none`, and
  `display: none` on `::-webkit-scrollbar`): the list still scrolls, but no
  scrollbar is drawn over the counters at the right edge of the entries.
