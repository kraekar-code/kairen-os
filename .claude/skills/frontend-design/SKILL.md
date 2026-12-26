---
name: frontend-design
description: How Kairen's screens look and behave, for designing a screen, drawing a mockup or writing UI code (React, Tailwind) in this repository. Use when building or changing a page, a component, a card, a form, a list or a dialog, when restyling something, or when asked what a screen should look like.
---

# Kairen frontend design

Kairen is a work tool: people come to see what their agents are doing and to
decide what happens next. A screen succeeds when the one thing waiting on the
human is obvious within a second, and everything else stays calm around it.

The exact values live in the design system: `design/README.md` (tokens,
component patterns, the copy of each screen), `design/responsive.md`
(breakpoints, navigation) and `src/app/globals.css` (the source of truth).
This skill says how to use them; when it and the design system disagree, the
design system wins.

## Principles

1. **One focus per screen.** Decide what the human must act on, give it the
   only `primary` action and the strongest contrast. Everything else is
   `secondary` or `ghost`. Two primary buttons side by side means the screen
   has not decided.
2. **State before detail.** Lead with status (a badge, a banner, a count),
   then the content. Show what an item is doing now and what it expects next,
   never both as the same color.
3. **Dense, not cramped.** Kairen shows many items: use `text-sm` for body,
   `text-xs` for metadata and `text-[11px]` for pills and labels, with the
   spacing of the existing cards (`px-5 py-3` rows, `gap-3`). Do not add
   whitespace to look "airy"; do not drop below `text-[11px]`.
4. **Calm by default.** Surfaces are neutral; color carries meaning only.
   `accent` = the thing to do or the current item, `warning` = waiting on a
   human, `danger` = failed or destructive, `success` = done, `info` = neutral
   notice. Never use a status color for decoration.
5. **Every state is designed.** For each list or panel, draw or code the
   empty state (`EmptyState`), the loading or working state (`WorkingDot`,
   "Thinking…"), the error state (a `danger-soft` line saying what failed and
   what to do) and the long-content state (`truncate`, `min-w-0`, wrapping).

## Tokens, never raw values

- Colors only through the theme tokens, as Tailwind classes: `bg-surface`,
  `bg-surface-alt`, `bg-surface-elevated` (menus, popovers, dialogs),
  `border-surface-border`, `text-foreground`, `text-muted-foreground`,
  `bg-accent-soft text-accent-strong`, `bg-<status>-soft text-<status>-strong`.
  No hex, `rgb()`, Tailwind palette colors (`bg-blue-500`) or `text-white`
  outside a filled `accent`/`-emphasis` button: the dark theme redefines the
  tokens, and a raw color breaks it.
- Radii: `rounded-2xl` for cards, `rounded-xl` for tiles and banners,
  `rounded-lg` for buttons and inputs, `rounded-full` for pills and avatars.
- Fonts: Inter (`font-sans`) everywhere, JetBrains Mono (`font-mono`) only for
  code, branch names, SHAs and model IDs. Numbers that change or align get
  `tabular-nums`.
- Both themes: check every screen in light and dark. The `navy*` panels and
  the solid status fills stay the same in both.

## Use the shared components

Reach for `src/components/control/ui.tsx` before writing markup:
`Card` + `CardHeader` (title, description, count, one action), `PageHeader`
(eyebrow, title, description, actions), `buttonClass` / `ButtonLink` with the
variants `primary`, `secondary`, `ghost`, `danger`, `success` and the sizes
`sm`, `md`, `lg`, `Stat` for KPI tiles, `EmptyState`, `StatusBadge`,
`WorkingDot`, `relativeTime`. A new pattern that appears twice becomes a
component there, and gets a section in `design/README.md`.

## Layout and responsiveness

- Mobile first: unprefixed classes are the phone layout; add `sm:`, `md:`,
  `lg:` only where the wide layout differs. Multi-column content stacks into
  one column below `lg:`.
- Rows that hold a title and actions: `flex flex-col gap-2 sm:flex-row
  sm:items-center sm:justify-between`, the title `min-w-0 truncate`.
- Touch: compact controls carry `pointer-coarse:min-h-11` (44 px); a mobile
  primary action uses `buttonClass("primary", "lg")`. Nothing is reachable by
  hover alone.
- No horizontal page scroll at 360 px. A long line of tabs or links scrolls
  inside its own `overflow-x-auto` container.

## Accessibility

- Contrast: body text on its surface at least 4.5:1, which the tokens already
  give; do not lighten text with opacity below `opacity-80`.
- Every interactive element is a `button` or a link, reachable by keyboard,
  with the visible focus ring of `buttonClass` (`focus-visible:outline-2
  focus-visible:outline-accent`).
- Icon-only buttons have an `aria-label`; tabs use `role="tablist"` /
  `role="tab"` with `aria-selected`; the current navigation item has
  `aria-current="page"`; banners that report state use `role="status"`.
- Motion is short (`transition-colors`) and respects
  `prefers-reduced-motion: reduce`.

## Copy

- UI strings are in English, short and concrete: a button says what it does
  ("Create update mission", not "Submit"), a status says what is happening
  ("Thinking…", "Your turn"). Sentence case, no exclamation marks.
- An error says what failed and the next step. An empty state says why it is
  empty and how to fill it.
- When a screen's copy is listed in `design/README.md`, use it word for word.

## Mockups (Product Design)

A mockup is one self-contained HTML page with inline CSS and no script. Copy
the token values from the design system into CSS variables at the top
(`--surface`, `--accent`, …) and use only those. Draw the real content of the
screen (realistic mission titles, counts, dates), not lorem ipsum, at the
viewport the brief asks for, and include the state the brief names (empty,
waiting on the human, failed).

## Before you finish

- [ ] One primary action, and it is the thing the human must do.
- [ ] Only tokens: no raw color, no arbitrary radius.
- [ ] Empty, working, error and long-content states exist.
- [ ] The layout holds at 360 px and at 1280 px, in light and dark.
- [ ] Keyboard and screen-reader checks above pass.
- [ ] A new pattern is documented in `design/README.md`.
