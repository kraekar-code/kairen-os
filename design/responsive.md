# Responsive rules

Kairen uses Tailwind's default mobile-first breakpoints; unprefixed classes
apply to the smallest screens and larger prefixes add to them.

| Prefix | Min width |
| --- | --- |
| `sm:` | 640px |
| `md:` | 768px |
| `lg:` | 1024px |
| `xl:` | 1280px |
| `2xl:` | 1536px |

## Page width

The main column beside the sidebar has no width cap: a page wrapper is
`space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8` (no `mx-auto max-w-*`), so the
content fills the window on wide screens and its grids reflow (more columns,
wider rows) instead of leaving empty gutters. Below 1280px no former cap was
reached, so narrow layouts are unchanged. Only the forms keep a reading cap:
`projects/new/page.tsx` and `idea-lab/settings/page.tsx` stay `mx-auto
max-w-5xl`. The `(mobile)` shell keeps its own `max-w-lg` column.

## Rules

- Design for the narrow layout first; add `sm:`/`md:`/`lg:` overrides only
  where the wide layout differs.
- Stack multi-column content into one column below `lg:`.
- Never rely on hover alone; touch screens have none.
- Text and surfaces use the theme tokens in [tokens.json](tokens.json), so both
  the light and the dark theme stay legible at every width.
- Touch targets: interactive items in the mobile header carry
  `pointer-coarse:min-h-11` (44 px, `min-h-11`) so they stay 44 px high on
  coarse pointers; do the same for new compact controls.
- Motion respects `prefers-reduced-motion: reduce` (see `globals.css`).

## Navigation: sidebar from `lg:`, mobile header below

The shell's row is `APP_SHELL_CLASS` (`navigation.tsx`): `flex min-h-dvh
flex-1 overflow-y-clip`. `dvh`, not `screen` (`100vh`), so a phone's
collapsing toolbars add no scroll below a short page; the vertical `clip`
keeps a positioned or transformed descendant from stretching the document
past the end of the content (never `hidden`, which breaks `position: sticky`).
The desktop sidebar (`APP_SIDEBAR_CLASS`) and the docked assistant are
`sticky top-0 h-dvh`, so neither is taller than the row's minimum.

Defined in `src/app/(app)/layout.tsx`. From `lg:` (1024px) the sidebar
(`SidebarNav`) is shown, with the notifications bell beside the logo and the
account menu at its foot (`AccountMenu placement="above"`: full width, the
e-mail under the first name, the menu opening upwards); there is no desktop
header. (The persistent desktop header of PR #767, with its search field
that asked Ren, and the `.app-topbar` rule of PR #787 that sat under it were removed in PR #1015: no `header-search.tsx`, no `.app-topbar` in
`globals.css`.) The sidebar's top row is the `Logo` linking to `/`
(`aria-label="Kairen dashboard"`, `px-2.5`) with the caption "AI Engineering
Control Center" (`mt-1 block pl-[42px] text-[10px] font-medium leading-3
text-muted-foreground`) and `NotificationCenter align="start"` beside it. Below `lg:` it is replaced by one compact mobile header, `MobileHeader`
(`navigation.tsx`):
`sticky top-0 z-30 flex h-12 w-full min-w-0 items-center gap-3 border-b
border-surface-border bg-surface px-4 lg:hidden`, where `h-12` is 48px. Only
`MobileNav` gives up width: the logo and the controls group (bell and account
menu, `flex shrink-0 items-center gap-1`) keep theirs, so a long nav scrolls
rather than squeezing them. It holds, left to right:

- `MobileHomeLink`: the `LogoMark` (`h-7 w-7`) linking to `/`, with
  `aria-label="Kairen dashboard"`, `shrink-0` and `pointer-coarse:min-h-11`
  (44px).
- `MobileNav` (`<nav aria-label="Main">`, `flex min-w-0 flex-1 items-center
  gap-1 overflow-x-auto`): one horizontally scrolling line with the main
  screens, then the projects, then a `+` link (`aria-label="New project"`).
  Each item is `px-2 py-1 text-xs` with `pointer-coarse:min-h-11`. A project's
  attention count is a `bg-warning text-[10px] font-bold text-navy` pill.
- `AccountMenu` with `compact`: the initial on `bg-accent` (`h-7 w-7`), no first
  name and no chevron, `aria-label="Account menu"`, `pointer-coarse:min-h-11`.
  It opens a menu (`w-52 … bg-surface-elevated … shadow-lg`, `z-30`) with the
  e-mail, "Settings" (the Settings overlay), "Agency" (`/agency`), "Mac app"
  (`/mac-app`), "Browser extension" (`/extension`) and a "Sign out" form; the
  links are `MenuLink`s, which fold the menu away when followed. The desktop
  sidebar uses the same `AccountMenu` without `compact`. The menu is a
  `DismissibleDetails` (`outside-dismiss.tsx`, PR #752): a `pointerdown` or a
  `focusin` outside it closes it, and the notification panel closes the same
  way (`useOutsideDismiss`).
- `NotificationCenter` (between `MobileNav` and `AccountMenu`): its panel is
  anchored under the bell (`absolute right-0 top-full w-80`) from `lg:`; below
  `lg:` the bell is not at the header's right edge, so the panel is
  `max-lg:fixed max-lg:inset-x-4 max-lg:top-12 max-lg:w-auto` and spans the
  viewport under the 48px header instead of overflowing its left side.

### Active link

The current page's link has `aria-current="page"` and the classes
`bg-accent-soft font-medium text-accent-strong`; the others use
`text-muted-foreground hover:bg-surface-alt hover:text-foreground`. A main
screen is active on an exact path match (`isMainActive`); a project is active
on `/projects/<slug>` and everything under it (`isProjectActive`). `SidebarNav`
and `MobileNav` share both rules, except for the active project in the
sidebar, described below.

### Project tabs in the sidebar

`SidebarNav` can show a project's tabs as a sub-list under its row; `MobileNav`
does not. The tabs are `PROJECT_TABS` (`navigation.tsx`), the list the project
header's `ProjectTabs` reads: Overview, Missions, Explore, Backlog, Merge
queue, Releases, Coach, Knowledge & settings (no Assistant tab: Veqi is
reached through the dock launcher). A tab is active by
`isTabActive`: Overview on `/projects/<slug>` exactly, the others on their path
and everything under it.

- Each project row is a `flex items-center gap-0.5` holding the project
  `Link` (`min-w-0 flex-1`, name `truncate`) and, as its sibling, a chevron
  `<button type="button">` (`rounded-md p-1.5 text-muted hover:bg-surface-alt
  hover:text-foreground`) with `aria-expanded`, `aria-controls` and an
  `aria-label` ("Show <name> tabs" / "Hide <name> tabs"). The chevron (`h-3
  w-3`) points right and turns `rotate-90` when open. The button toggles the
  sub-list without navigating.
- The sub-list is `<ul aria-label="<name>">` with `mb-1.5 ml-7 mt-0.5 space-y-px
  border-l border-surface-border pl-2`; each entry is `flex items-center
  gap-1.5 rounded-md px-2 py-1 text-[13px]` (label `min-w-0 flex-1 truncate`),
  `text-muted-foreground hover:bg-surface-alt hover:text-foreground` at rest,
  and the active tab `bg-accent-soft font-medium text-accent-strong` with
  `aria-current="page"`.
- Every project's Missions, Explore and Merge queue entries
  (`SIDEBAR_COUNTED_TABS`) show the counters of the project header, in the
  header's pill (`shrink-0 rounded-full bg-surface-alt px-1.5 text-[11px]
  font-semibold text-muted-foreground`), and none at zero or without data:
  the active project's sub-list and any other project's sub-list expanded
  through its chevron alike, not only the active one (PR #614). Details in
  [README.md](README.md), "Sidebar tab counters".
- The sidebar's scroll container (`SidebarScrollArea`, `scrollbar-none mt-7
  min-h-0 flex-1 overflow-y-auto`) hides its scrollbar (PR #603):
  `scrollbar-none` (`globals.css`) sets `scrollbar-width: none` and hides
  `::-webkit-scrollbar`. The project list still scrolls (wheel, trackpad,
  touch, keyboard), and the counter pills at the right edge of the entries
  stay visible instead of sitting under a scrollbar.
- One project is open at a time (PR #1019): `SidebarNav` keeps a single
  `expandedSlug`, and `toggleExpanded(expanded, slug)` returns `null` when the
  open project's chevron is pressed again, else `slug`, so opening one closes
  the other. Clicking a closed project's link opens it too. Every change is
  saved on the owner's record (`saveSidebarExpandedAction`, `null`: none
  open), and `(app)/layout.tsx` passes the saved one back as
  `initiallyExpanded={expandedSlug ? [expandedSlug] : []}`, so the same project
  is open after a navigation or a reload. On the first render the saved
  project wins, then the active one; with neither, every project is
  collapsed.
- On `/projects/<slug>/…` the active project opens on each arrival at a
  project (and that becomes the saved one), and its row is `font-medium
  text-foreground hover:bg-surface-alt` with no `aria-current` and no
  `bg-accent-soft`: the matching tab is the only `aria-current="page"` of the
  sidebar.
- Each project row's link holds, left to right: the favicon (`FilledImage`
  `h-4 w-4 rounded-sm`) or, without one, the initial in a tile of the same
  size (`flex h-4 w-4 shrink-0 items-center justify-center rounded-sm
  text-[10px] font-bold uppercase`, `bg-accent-soft text-accent-strong` when
  active, else `bg-surface-alt text-muted-foreground`); the name (`truncate`)
  in a `flex min-w-0 flex-1 items-center gap-1.5` group followed by the
  status `HealthDot` (`h-2 w-2 shrink-0 rounded-full`), which is not rendered
  when the project is `idle` (PR #792); then the attention pill.

### Main entries

`MAIN_NAV` (`nav-items.ts`) holds, in order: "New idea with Veqi"
(`/ideas/new-with-veqi`, group `veqi`), then the **Workspace** group
(Dashboard, Projects, Workflows) and the **Studio** group (Idea Lab, Agents,
Customers, Veqi). Explorations, Ideas and Pull requests are not in it (PR
#699): their pages stay reachable by URL. Agency, Costs and Activity are not
in it either (PR #768): they are gathered on `/agency`, opened from the
account menu; `/costs` and `/activity` stay reachable by URL.

- In the sidebar, the `veqi` entry comes first, as a bordered field: `flex
  h-9 items-center gap-2 rounded-lg border px-2.5 text-sm
  pointer-coarse:min-h-11`, `border-surface-border bg-surface-alt
  text-muted-foreground hover:border-surface-border-strong
  hover:text-foreground` at rest, `border-accent bg-accent-soft font-medium
  text-accent-strong` when active, with the Veqi icon in `text-accent`. Then
  `NeedsYou`, then each group under a `px-2.5 text-[11px] font-semibold
  uppercase tracking-widest text-muted` title, its entries in `mt-1
  space-y-0.5`, each `flex items-center gap-2.5 rounded-lg px-2.5 py-1.5
  text-sm`. The whole `<nav>` is `space-y-5`.
- `MobileNav` lists the same `MAIN_NAV` entries in that order, without group
  titles, each `flex shrink-0 items-center rounded-md px-2 py-1 text-xs
  font-medium pointer-coarse:min-h-11`.

## Layout patterns by screen

- **Workflows** (`workflows/page.tsx`, `workflows.tsx`; see README,
  "Workflows control center"): the wrapper is `space-y-4
  px-4 py-6 sm:px-6 lg:px-8 lg:py-8`. Metric cards: `grid-cols-2`,
  `sm:grid-cols-3`, `lg:grid-cols-6`. The filter bar is `flex-col` and becomes
  `lg:flex-row lg:items-end lg:justify-between`; its fields are `grid-cols-2`,
  `sm:grid-cols-3`, `lg:flex lg:flex-wrap` and the search spans the row
  (`col-span-2 sm:col-span-3 lg:col-span-1`, `lg:w-72`). The content is one
  column until `lg:grid-cols-[minmax(0,1fr)_20rem]`, which puts the insight
  widgets in a side column. Attention rows are `flex-col` and become
  `lg:flex-row` (`lg:w-1/3` blocks). The pipeline is `grid-cols-1`,
  `sm:grid-cols-2`, `lg:grid-cols-5`. The Active work table keeps `min-w-[56rem]`
  inside `overflow-x-auto`, so it scrolls sideways on a narrow screen.
- **Missions board** (legacy `/missions` page, replaced by Workflows in the
  navigation; `MissionsBoard`): a `flex gap-3 p-4` row of columns;
  a column with missions is `min-w-[170px] flex-1 basis-0`, an empty one is
  collapsed to `w-10 shrink-0` (see README, "Missions board"). Summary tiles
  (`MissionStats`): `grid grid-cols-2 gap-3 lg:grid-cols-4`.
- **Exploration detail** (`explore/[number]/page.tsx`): the title row is not
  pinned and scrolls with the page: `flex flex-col gap-3 border-b
  border-surface-border pb-3`, `sm:flex-row sm:items-start
  sm:justify-between` from `sm:`. The title is `truncate`. The decision card
  is `w-full shrink-0 … sm:w-96`. `JumpToLatest` (`explore.tsx`) is `fixed
  bottom-6 right-6 min-h-11 min-w-11`; its "Jump to latest" text is
  `hidden sm:inline`, so below `sm:` only the `↓` shows.
- **Explorations list** (`exploration-list.tsx`): the toolbar is `flex-col`
  and becomes `sm:flex-row sm:items-center sm:justify-between`; the search is
  `w-full` and `sm:w-56`; the tabs `flex-wrap`. A row is `flex-col` and becomes
  `sm:flex-row sm:gap-3`. The page wrapper (`explorations/page.tsx`) is
  `space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8`.
- **Notification panel** (`notification-center.tsx`): the bell is `h-9 w-9`,
  `pointer-coarse:h-11 pointer-coarse:w-11`; the panel is `w-80
  max-w-[calc(100vw-2rem)]`, so it never overflows a narrow screen, and its
  buttons, items and the push checkbox label carry `pointer-coarse:min-h-11`.
  On desktop the bell sits in the sidebar, beside the logo.
- **Assistant chat** (`/projects/[slug]/assistant`, `assistant-chat.tsx`; see
  README, "Assistant"): a single column at every width, with no `md:`, `lg:` or
  `xl:` rule of its own (layout: see "Assistant dock" below). The only
  breakpoint is `sm:` (640px): the composer field is `text-base` (16px, no iOS
  zoom) below it and `sm:text-sm` from it. An owner bubble is `max-w-[85%]`
  at every width. On a coarse pointer
  (`pointer-coarse:` variant) the Send icon button, inside the field at the
  right (the microphone is outside the field, beside it), is `min-h-11 min-w-11` (44px). The field grows
  from 1 to 6 lines (`max-h-[calc(6lh+1rem)]`) and then scrolls. The
  composer also reads `(pointer: coarse)` in script (`useCoarsePointer`): on a
  coarse pointer Enter is a newline (the browser's own handling), the Send
  button also gets `min-h-11 min-w-11` and the hint reads "Tap Send to send;
  Enter adds a new line." (see README, "Assistant"). The roster card of the Assistant role, like every
  agent card, has no breakpoint: its portrait is a fixed 112px beside the
  text at every width (mission #299: it no longer grows with the screen).
- **Diagnose button** (`diagnose-button.tsx`, on the mission page; see README,
  "Diagnose button"): no breakpoint. On a coarse pointer the button is
  `pointer-coarse:min-h-11`.
- **Project Overview cockpit** (`projects/[slug]/page.tsx`,
  `project-overview.tsx`, `in-motion.tsx`, `po-recommends.tsx`; see README,
  "Overview command center"): one `space-y-5` column of full-width blocks at
  every width — status line, attention strip, Next outcome, In motion,
  Product Owner recommends, Since your last visit. Below `lg:` (1024px) the
  cockpit is a single column: no block sits beside another, Next outcome's
  Remaining column drops under the progress, and In motion loses two columns.
  Only the rows inside the attention strip and Product Owner recommends spread
  their actions into a side column, from `md:` (768px). Nothing on the page
  scrolls sideways.
  - Project header (`ProjectHeader`, rendered by `projects/[slug]/layout.tsx`
    on every project page; see README, "Project header"): the mark, the text
    and the actions stack (`flex-col`) and become one row from `sm:` (640px;
    `sm:flex-row sm:items-start`, actions `sm:ml-auto`). The name row and the
    meta line wrap (`flex-wrap`); each meta item stays on one line
    (`whitespace-nowrap`) and the name truncates (`truncate`). The actions
    (`flex shrink-0 gap-2`) do not wrap and are not full-width: "+ New
    mission" and "Exploration" keep `buttonClass(…, "sm")` at every width,
    with no `pointer-coarse:min-h-11`. The tabs (`mt-4`) sit under the top row at every width.
    The 48px mobile header (`h-12`, above) is unchanged.
  - Status line: wraps (`flex-wrap`).
  - Attention strip: a row is `grid-cols-1` (category, text, actions stacked)
    and becomes `md:grid-cols-[9.5rem_minmax(14rem,1fr)_auto]` from `md:`
    (768px): the title column keeps at least 14rem, so wide actions wrap
    instead of squeezing the title (PR #594).
  - Next outcome: `grid-cols-1`, the Remaining column under the progress with
    a top border (`border-t pt-4`); from `lg:` it becomes
    `lg:grid-cols-[minmax(0,1fr)_22rem]` with a left border (`lg:border-l
    lg:border-t-0 lg:pl-6 lg:pt-0`).
  - In motion: no minimum width and no `overflow-x-auto`. Below `lg:` the
    **Who** and **Spend** columns (header and cells) are hidden by
    `hidden lg:table-cell`, leaving Type, Work item, Status and Updated; the
    Status column gets `lg:w-52` only from `lg:`. Long titles and notes wrap
    (`wrap-anywhere`). The header (title, filter, link) wraps
    (`flex-wrap`); the footer is `flex-col` and becomes `sm:flex-row
    sm:items-center` from `sm:`. "Review draft" carries
    `pointer-coarse:min-h-11`.
  - Product Owner recommends: an item is `grid-cols-[2rem_minmax(0,1fr)]`
    with its actions under the text (`col-start-2`), and becomes
    `md:grid-cols-[2rem_minmax(0,1fr)_auto]` with the actions in a third
    column (`md:col-start-3`) from `md:`. The header, the chip row and the
    item actions wrap (`flex-wrap`); chips stay on one line
    (`whitespace-nowrap`) and titles and rationales break anywhere
    (`wrap-anywhere`). Refresh and the item actions are `size="sm"`
    `ActionButton`s at every width, with no `pointer-coarse:min-h-11`.
  - Since your last visit: the same `grid-cols-[1.5rem_minmax(0,1fr)_auto]`
    row at every width; the label truncates.
- **Backlog** (`backlog.tsx`, `backlog-board.tsx`): below `md:` one column,
  the list card then the selected idea's detail panel beneath it; from `md:`
  `grid-cols-[minmax(0,1fr)_minmax(0,20rem)]` (`24rem` from `lg:`) with the
  panel at the right, `md:sticky md:top-4`. Each row is
  `grid-cols-[2.5rem_minmax(0,1fr)_1rem]` (`3rem` portrait from `md:`), its
  priority, Impact, Effort and age in a `flex-wrap` row under the text. The
  category tabs, the two selects and the chip rows `flex-wrap`, titles and
  summaries use `wrap-anywhere`, and both columns are `min-w-0`, so nothing
  scrolls sideways on a narrow screen.
- **Settings overlay** (`settings-panel.tsx`; see README, "Settings
  overlay"): `fixed inset-0 z-50` with the panel at the right. The panel is
  `h-dvh w-full` (full-screen) below `lg:` and `lg:w-[460px]` with a left
  border from `lg:`. Header, tablist and footer are `shrink-0`; only the body
  scrolls (`min-h-0 flex-1 overflow-y-auto`). The tablist scrolls sideways
  (`overflow-x-auto scrollbar-none`) if its tabs outgrow the width. The ✕,
  the tabs, the Settings entry and the "Apply" buttons carry
  `pointer-coarse:` 44 px targets. The footer's bottom padding is
  `max(1rem, env(safe-area-inset-bottom))`.
- **Agent page KPI tiles**: `<dl class="grid content-start gap-3 p-5
  sm:grid-cols-2 xl:grid-cols-3">`.
- **Assistant dock** (`assistant-dock.tsx`, rendered by `(app)/layout.tsx`):
  from `lg:` a `lg:sticky lg:h-dvh lg:w-96` right panel in the page's flex
  row (it reserves its width) with an `h-9` underline tablist (active tab
  `border-b-2 border-accent text-foreground`, others `text-muted-foreground`
  with a transparent border); below `lg:` a `fixed inset-x-0 bottom-0
  top-12 z-20` sheet, so the 48px mobile header stays visible, with a
  conversation `<select>` instead of the tabs. Both are `bg-surface` columns:
  an `h-12` one-line header (32 px avatar with status badge, title and seat
  line; a `rounded-full` project pill around the native select, `text-base
  sm:text-xs`; a segmented group holding one SVG icon button, "Minimise
  Veqi", `pointer-coarse:min-h-11
  pointer-coarse:min-w-11`), the tablist, the
  `min-h-0 flex-1 overflow-y-auto` thread and a `shrink-0 border-t` composer
  footer outside the scroll, so the field stays pinned at the bottom; its
  bottom padding is `pb-[max(0.75rem,env(safe-area-inset-bottom))]` for the
  iOS home indicator. The select and the field are 16px (`text-base`) below
  `sm:` to avoid iOS zoom. Minimised, a `fixed bottom-20 right-6` launcher
  remains. Opening the dock or the sheet lands on the target project's latest
  conversation, or a new empty one, at every width: there is no start button
  (PR #620). With no project the scroller centres a 48 px portrait, a title
  and a sentence. While it is open, `JumpToLatest` adds `lg:right-[25.5rem]`.
  The thread's own "Jump to latest" lives inside the dock's `overflow-y-auto`
  area (desktop dock and mobile sheet alike): `sticky bottom-2 z-10 h-0`
  wrapper, button `min-h-11 min-w-11` (44px touch target below `lg:`), shown
  when the owner is more than 100px above the bottom.
  The dock's composer carries the project selector before its field
  (`ContextPicker`, as in Veqi Focus): a round `h-9 w-9` "+" button, `h-11
  w-11` on a coarse pointer, opening a `w-72` list above it with
  `pointer-coarse:min-h-11` rows (see README, "Project selector").
- **Mission detail** (`mission-timeline.tsx`, `TimelineTrack`; see README,
  "Mission timeline"): the stage row is `overflow-x-auto`, so it scrolls
  sideways on a narrow screen. The stage detail below it (`min-w-0 px-5 py-5`)
  has no fixed height and no inner scroll at any width: it grows with the
  selected stage and the page scrolls instead. The project header's "Needs
  you" pill is not rendered on a mission or exploration page (`NeedsYouPill`,
  `isItemDetailPath`), at any width.
- **Veqi voice view and Veqi Focus** (`VeqiVoicePanel.tsx`,
  `veqi-focus-avatar.tsx`; see README, "Voice call view" and "Veqi Focus"):
  the voice view's cards (`data-veqi-voice-cards`) are `max-h-[45%]
  overflow-y-auto px-4` with a `max-w-md` column, so they scroll inside the
  panel when tall, whatever the width. Focus's face is `w-36` on a phone's
  empty conversation (`size="md"`), `sm:w-56` from `sm:`, `w-[min(100%,26rem)]`
  beside the thread, `h-12 w-12` below `lg:` once the thread has messages. A
  conversation's delete button (`h-7 w-7`) is hidden until hover on a mouse
  and always visible on a coarse pointer, where it is `min-h-11 min-w-11`.
- **Friction review** (`/friction`, `friction-review.tsx`; see README, "Friction
  review"): no breakpoint in the panel. The page wrapper is
  `space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8`; the `PageHeader` is `flex-col`
  and becomes `sm:flex-row` from `sm:`. The lead actions are `flex flex-wrap
  items-center gap-2`, so they wrap on a narrow screen; their buttons are
  `size="sm"` (no 44px target rule).
- **Merged behind a flag** (Releases page, `MergedBehindFlags` in
  `release-flag-field.tsx`; see README, "Merged behind a flag"): no breakpoint.
  Each mission link is `block truncate`, so a long title stays on one line
  and is cut on a narrow screen, and carries `pointer-coarse:min-h-11` (44px
  on a coarse pointer).
- **Flags registry** (`/projects/[slug]/flags`, `project-flags.tsx` and
  `flags/`; see README, "Flags registry"): the only breakpoint is `sm:`
  (640px). Below it each flag or sub-option row stacks (`flex flex-col
  gap-2`): name, QA chip, Production chip (with its "Arrive en production…"
  note), then the toggle, left-aligned; the column headings are `hidden`, so
  every chip names its environment ("QA On", "Prod Off"). From `sm:` the row
  is a grid shared by the whole page, `minmax(0,1fr) 7rem 11rem
  minmax(7rem,auto)` with a production branch and `minmax(0,1fr) 7rem
  minmax(7rem,auto)` without, `gap-4`, and the toggle aligns right
  (`sm:justify-self-end`, confirm text `sm:text-right`). Sub-options are
  indented `pl-11` (24px past the flag text) below `sm:` and `sm:pl-13`
  (32px) from it; the connector sits at a fixed `left-7` at every width.
  Names are `truncate` in a `min-w-0` cell; group headers and the confirm
  step are `flex-wrap`, so Rename/Ungroup and Confirm/Cancel wrap under the
  text on a narrow screen. "+ Create a macro-feature group" is `w-full`
  below `sm:` and `sm:w-auto sm:self-center` from it. On a coarse pointer
  every button, the disclosure and the name fields carry
  `pointer-coarse:min-h-11` (44px).
- **Idea Lab history import** (`/idea-lab/settings`, `HistoryImportForm` in
  `idea-lab-settings-forms.tsx`, flag `idea-lab-launch`; see README, "Idea Lab
  settings"): one column at every width. The only breakpoint is `sm:` (640px):
  the file input is `text-base` (16px) below it and `sm:text-xs` from it; it
  is `w-full min-w-0`. On a coarse pointer the file input and the "Import"
  button carry `pointer-coarse:min-h-11`.
- **Kairen Pocket** (`/m`, `/m/[item]`, `/m/capture`; see README, "Kairen
  Pocket"): the layout never changes with the viewport: no `sm:`, `md:` or
  `lg:` rule. The `(mobile)` shell is one column, `mx-auto w-full max-w-lg`
  (512px, centered on a wider screen), `min-h-screen`, `gap-4 px-4 py-6`, with
  no sidebar and no TopBar. Touch targets are fixed, not conditional on a
  coarse pointer (no `pointer-coarse:` variant): every link, button and the
  project `<select>` is at least 44px high (`min-h-11`): the "Capture an idea"
  and "Back to the list" links, each attention list row, the back links
  ("← Kairen"), the opt-in button, and the two capture buttons (`flex-1`, side
  by side in `flex gap-2`). The item screen's action buttons use
  `buttonClass(…, "lg")` (`min-h-11 w-full px-4 py-3 text-base`), stacked
  one per line (`flex flex-col gap-3`, options `gap-2`) so each is full width.
  The capture textarea is `w-full resize-y`, 6 rows. The manifest sets
  `display: standalone`, `start_url` `/m`.

## Kairen Pocket

Rules of the `(mobile)` shell (`src/app/(mobile)/layout.tsx`) shared by `/m`,
`/m/[item]` and `/m/capture`.

- **Shell and header.** The layout is a `div` (`mx-auto flex min-h-screen
  w-full max-w-lg flex-col overflow-x-clip`, `max-w-lg` kept on desktop) holding
  one sticky brand header, then `<main>` (`min-w-0 gap-4 px-4 py-6`). The header
  is `sticky top-0 z-30 flex h-12 items-center gap-3 border-b
  border-surface-border bg-surface px-4`: a link to `/m` (`aria-label="Kairen
  Pocket"`, `min-h-11`, 44 px) with the `LogoMark` (`h-7 w-7`) and the KAIREN
  wordmark (`font-bold uppercase tracking-wide text-foreground`), then a
  "Pocket" pill (`rounded-full bg-accent-soft text-[11px] font-semibold
  text-accent-strong`). Tokens only. Pages do not repeat the brand in their own
  header; they keep the "← Kairen" back link.
- **16 px fields.** iOS Safari zooms the page when a focused field is under
  16 px. The capture textarea, the capture project `<select>` and the
  DecisionForm answer field carry `text-base sm:text-sm` (16 px on a phone,
  14 px from `sm:`). Each keeps its label and has no placeholder.
- **Anti-overflow.** The shell clips with `overflow-x: clip`, never `hidden`
  (which makes the container a scroll container and breaks `position:
  sticky`). Never size with `100vw` (it includes the scrollbar and overflows).
  Flex children that hold text carry `min-w-0`, and long text `break-words`.
- **No zoom lock.** The viewport sets no `maximumScale` and no `userScalable`:
  pinch zoom stays available for accessibility; the 16 px rule above is what
  prevents the focus zoom.
- **Language.** Pocket detail and capture screens are in English; category
  labels come from `POCKET_ATTENTION_LABEL` (the desktop `ATTENTION_LABEL` is
  unchanged).

## Language

English strings change no layout rule at any width. In English: the
exploration list, its badges, the path chooser and the MVP plan disclosure
(PR #637); the control-center, Backlog and agent-page strings (PR #639); the
notification panel, the Assistant dock and its chat (PR #651); the Unblock
button and the unblock plan card (PR #638, which also pins the path chooser's
English copy with a test). The exact copy
is in [README.md](README.md), "Language".
