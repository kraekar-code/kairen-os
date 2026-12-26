"use client";

import { usePathname, useRouter } from "next/navigation";
import { FOCUS_MAX_PROJECTS } from "@/lib/control-plane/veqi-focus-wire";
import { useVeqiFocusOpen } from "./veqi-focus-link";
import { veqiFocusHref } from "./veqi-focus-href";
import { veqiShortcut } from "./veqi-shortcuts";
import { ContextPicker } from "./veqi-focus";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionState } from "./action-state";
import type { AttentionCard } from "@/lib/control-plane/attention-card";
import { InsertIntoField, VEQI_PILL_CLASS } from "./ask-veqi-pill";
import { AssistantThread, AssistantThreadPane, AssistantVoiceBar, UnseatedNotice, type AssistantSeat } from "./assistant-chat";
import type { AttentionActionHandlers } from "./attention-buttons";
import type { Conversation } from "./assistant-conversations";
import { useAssistant, type DockSendOptions } from "./assistant-provider";
import { isProjectActive } from "./navigation";
import { RoleAvatar, VeqiBadge } from "./role-avatar";
import type { VeqiMood } from "./veqi-orb-model";
import { cx } from "./ui";

/**
 * The Assistant dock of the authenticated shell. From lg: a right side panel
 * (in the page's flex row, so it reserves its width); below lg: a full-screen
 * sheet under the 48 px mobile header. Both show one conversation, with every
 * conversation as a closable row of a bounded list above it. Minimised, both
 * leave a launcher button.
 */

/** Veqi Focus's page, where the dock stays out of the way. */

export interface DockProject {
  slug: string;
  name: string;
}

/** The project the pathname is in, if any: the same match as the navigation's `isProjectActive`. */
export function projectOfPathname(pathname: string, projects: readonly DockProject[]): DockProject | undefined {
  return projects.find((project) => isProjectActive(pathname, project.slug));
}

const TITLE_LENGTH = 28;

/** A conversation's tab title: its first question, or a placeholder before any. */
export function conversationTitle(conversation: Pick<Conversation, "messages">): string {
  const first = conversation.messages.find((message) => message.role === "user")?.content.trim().replace(/\s+/g, " ");
  if (!first) return "Untitled";
  return first.length > TITLE_LENGTH ? `${first.slice(0, TITLE_LENGTH - 1)}…` : first;
}

/**
 * The attention items Veqi's opening message shows: those of `key` (the
 * conversation shown, on its project) as they were when it opened. The same
 * key keeps them, so a refresh that drops an item just handled leaves its card
 * and result in place; a new key (another conversation or project, or the dock
 * opened again) reads them afresh.
 */
export function useOpeningAttention(key: string | null, cards: readonly AttentionCard[] | undefined): readonly AttentionCard[] | undefined {
  const [held, setHeld] = useState({ key, cards });
  if (held.key !== key) {
    setHeld({ key, cards });
    return cards;
  }
  return held.cards;
}

/** The launcher's one-shot animation when a new attention item arrives (globals.css). */
export const ATTENTION_ARRIVAL_CLASS = "animate-attention-arrival";

/**
 * Records `keys` as seen for `slug` in `seen` (one set per project) and tells
 * whether the launcher should play its arrival animation: some key was not
 * seen before for that project and motion is not reduced. A key is marked seen
 * either way, so it never animates later, even after it leaves and comes back.
 */
export function noteAttentionArrival(seen: Map<string, Set<string>>, slug: string, keys: readonly string[], reducedMotion: boolean): boolean {
  let projectSeen = seen.get(slug);
  if (!projectSeen) {
    projectSeen = new Set();
    seen.set(slug, projectSeen);
  }
  let fresh = false;
  for (const key of keys) {
    if (projectSeen.has(key)) continue;
    projectSeen.add(key);
    fresh = true;
  }
  return fresh && !reducedMotion;
}

/**
 * Plays the launcher's arrival animation once when the selected project's
 * attention items hold a key not seen before for that project: the class is
 * added to the element and removed when its animation ends.
 */
function useAttentionArrival(slug: string | undefined, cards: readonly AttentionCard[] | undefined, open: boolean) {
  const seen = useRef(new Map<string, Set<string>>());
  const launcher = useRef<HTMLButtonElement>(null);
  // One string, so a refresh with the same items does not run the effect again.
  const keys = cards?.map((card) => card.key).join("\n");
  useEffect(() => {
    if (!slug || keys === undefined) return;
    const reducedMotion = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const animate = noteAttentionArrival(seen.current, slug, keys ? keys.split("\n") : [], reducedMotion);
    const element = launcher.current;
    if (!animate || open || !element) return;
    const stop = () => element.classList.remove(ATTENTION_ARRIVAL_CLASS);
    // Restart it if it is still playing for an earlier key.
    stop();
    void element.offsetWidth;
    element.classList.add(ATTENTION_ARRIVAL_CLASS);
    element.addEventListener("animationend", stop, { once: true });
    return () => {
      element.removeEventListener("animationend", stop);
      stop();
    };
  }, [slug, keys, open]);
  return launcher;
}

const ICON_BUTTON = "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-alt hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:min-w-11";

export interface AssistantDockViewProps {
  open: boolean;
  conversations: readonly Conversation[];
  activeId: string | null;
  projects: readonly DockProject[];
  seats: Readonly<Record<string, AssistantSeat>>;
  /** The project whose conversation the dock shows. */
  targetSlug: string | undefined;
  /** The project the selector starts on, until one is picked by hand; none when absent. */
  defaultProjectSlug?: string | undefined;
  onTarget: (slug: string) => void;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onMinimize: () => void;
  onOpen: () => void;
  onSend: (id: string, text: string, options?: DockSendOptions) => void;
  /** The server action that confirms a card, bound to the active conversation's project. */
  confirm: (state: ActionState, form: FormData) => Promise<ActionState>;
  /** The Server Actions of Veqi's attention cards; without them a card only links to its page. */
  attentionActions?: AttentionActionHandlers;
  /** Each project's attention cards (by slug), for Veqi's opening message; absent (the ren-attention-cards flag off), no such message. */
  attention?: Readonly<Record<string, readonly AttentionCard[]>>;
}

/**
 * The project the dock starts an empty conversation on by itself: the target
 * project, while the dock shows and that project has no conversation (other
 * projects' conversations do not count). None while it is minimised, without
 * a target, or when that project's Veqi seat is empty (the unseated notice
 * shows instead).
 */
export function autoStartProject({
  open,
  conversations,
  targetSlug,
  projects,
  seats,
}: {
  open: boolean;
  conversations: readonly Conversation[];
  targetSlug: string | undefined;
  projects: readonly DockProject[];
  seats: Readonly<Record<string, AssistantSeat>>;
}): DockProject | undefined {
  if (!open || !targetSlug || conversations.some((conversation) => conversation.slug === targetSlug)) return undefined;
  if (seats[targetSlug]?.available === false) return undefined;
  return projects.find((project) => project.slug === targetSlug);
}

/**
 * Where a question asked from the header's search field goes: a new
 * conversation on the target project, with the question sent as its first
 * message. None without a target project, or when that project's Veqi seat is
 * empty (the dock only opens, on the unseated notice).
 */
export function askProject({
  targetSlug,
  projects,
  seats,
}: {
  targetSlug: string | undefined;
  projects: readonly DockProject[];
  seats: Readonly<Record<string, AssistantSeat>>;
}): DockProject | undefined {
  if (!targetSlug || seats[targetSlug]?.available === false) return undefined;
  return projects.find((project) => project.slug === targetSlug);
}

/** The launcher's state on Veqi's face: an amber dot while items wait, a blue ring while Veqi thinks, nothing at rest. */
function LauncherMoodMark({ mood }: { mood: VeqiMood }) {
  if (mood === "attention") return <span aria-hidden="true" data-veqi-ring="attention" className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-navy bg-warning" />;
  if (mood === "thinking") return <span aria-hidden="true" data-veqi-ring="thinking" className="absolute inset-0 rounded-full ring-2 ring-accent motion-safe:animate-pulse" />;
  return null;
}

/** Veqi's ASCII face in the dock's header, with the launcher's state marks; dimmed while no agent holds the seat. */
function HeaderFace({ mood, dimmed }: { mood: VeqiMood; dimmed: boolean }) {
  return (
    <span data-veqi-mood={mood} className={cx("relative shrink-0", dimmed && "opacity-50")}>
      <VeqiBadge size={32} />
      <LauncherMoodMark mood={mood} />
    </span>
  );
}

/** Veqi's mood on the closed launcher: thinking while any conversation streams, attention while the selected project has items waiting, else at rest. */
export function launcherMood(conversations: readonly Conversation[], waiting: readonly unknown[] | undefined): VeqiMood {
  if (conversations.some((conversation) => conversation.status === "streaming")) return "thinking";
  return waiting && waiting.length > 0 ? "attention" : "idle";
}

/** Veqi's mood in the open dock's header: at rest while the seat is empty, thinking while the conversation shown streams, attention while its project has items waiting. */
export function headerMood(seated: boolean, streaming: boolean, waiting: readonly unknown[] | undefined): VeqiMood {
  if (!seated) return "idle";
  if (streaming) return "thinking";
  return waiting && waiting.length > 0 ? "attention" : "idle";
}

/** The slug of the Kairen platform project (KRN), as in `KAIREN_PLATFORM_PROJECT_SLUG` (not imported: that module is server-side). */
export const DOCK_DEFAULT_PROJECT_SLUG = "kairen";

/** The project the selector starts on: none on a project's page (as before), KRN anywhere else when it exists. */
export function defaultProjectSlug({ current, projects }: { current: DockProject | undefined; projects: readonly DockProject[] }): string | undefined {
  if (current) return undefined;
  return projects.find((project) => project.slug === DOCK_DEFAULT_PROJECT_SLUG)?.slug;
}

/** The selection after toggling `slug`, as in Veqi Focus: removed when picked, else added up to `FOCUS_MAX_PROJECTS`; none picked stays an empty list. */
export function toggleProjectSelection(selected: readonly string[], slug: string): string[] {
  return selected.includes(slug) ? selected.filter((candidate) => candidate !== slug) : [...selected, slug].slice(0, FOCUS_MAX_PROJECTS);
}

/** The dock without state; `AssistantDock` below wires it to the shell's conversations. */
export function AssistantDockView(props: AssistantDockViewProps) {
  const { open, conversations, activeId, projects, seats, targetSlug, defaultProjectSlug, onTarget, onActivate, onClose, onMinimize, onOpen, onSend, confirm, attentionActions, attention } = props;
  const active = conversations.find((conversation) => conversation.id === activeId) ?? conversations[0];
  // The projects picked for the next messages, as in Veqi Focus: the default one (KRN outside a project's pages, else none) until the user picks by hand.
  const [pickedProjects, setPickedProjects] = useState<string[] | null>(null);
  const selectedProjects = pickedProjects ?? (defaultProjectSlug ? [defaultProjectSlug] : []);
  const toggleProject = (slug: string) => setPickedProjects(toggleProjectSelection(selectedProjects, slug));
  // Veqi's opening message is about the conversation shown (the selected project's before any), whatever its seat.
  const openingSlug = active?.slug ?? targetSlug;
  const opening = useOpeningAttention(open && openingSlug ? `${openingSlug}|${active?.id ?? ""}` : null, openingSlug && attention ? attention[openingSlug] : undefined);
  const openingMessage =
    opening && opening.length > 0 ? <AssistantThread messages={[]} confirm={confirm} slug={openingSlug} attentionActions={attentionActions ?? null} attention={opening} /> : null;
  // New attention items of the selected project wiggle the closed launcher once.
  const launcher = useAttentionArrival(openingSlug, openingSlug && attention ? attention[openingSlug] : undefined, open);
  if (!open) {
    return (
      // z-[19]: one level under the topbar's z-20, so where the two overlap the topbar
      // (and the gutter cover above it) hides the launcher whatever their DOM order,
      // while it stays above the page's z-10 layers.
      <button
        ref={launcher}
        type="button"
        onClick={onOpen}
        aria-label="Open Veqi"
        data-assistant-launcher=""
        data-veqi-mood={launcherMood(conversations, openingSlug && attention ? attention[openingSlug] : undefined)}
        className={cx(VEQI_PILL_CLASS, "fixed bottom-20 right-6 z-[19] h-12 cursor-pointer pl-1 pr-4 text-sm shadow-lg")}
      >
        <span className="relative">
          <VeqiBadge size={32} />
          <LauncherMoodMark mood={launcherMood(conversations, openingSlug && attention ? attention[openingSlug] : undefined)} />
        </span>
        Ask Veqi
      </button>
    );
  }
  const projectName =(slug: string) => projects.find((project) => project.slug === slug)?.name ?? slug;
  const targetSeat = targetSlug ? seats[targetSlug] : undefined;
  const activeSeat: AssistantSeat = (active && seats[active.slug]) || { available: false, reason: "This project is not available." };
  // The seat the header shows: the active conversation's, or the target project's before any.
  const headerSeat = active ? activeSeat : targetSeat;
  const seated = headerSeat?.available === true;
  const streaming = active?.status === "streaming";
  const noTarget = !targetSlug || projects.length === 0;
  const targetName = targetSlug ? projectName(targetSlug) : "";
  // The project name prefixes a tab's title only when the conversations span projects.
  const multiProject = new Set(conversations.map((conversation) => conversation.slug)).size >= 2;
  return (
    <aside
      aria-label="Veqi"
      data-assistant-dock=""
      // An ink panel, like the sidebar: the tokens inside keep their names (design/README.md, "Ink regions").
      className="theme-ink fixed inset-x-0 bottom-0 top-12 z-20 flex flex-col bg-surface lg:sticky lg:inset-auto lg:top-0 lg:h-dvh lg:w-96 lg:shrink-0 lg:self-start lg:border-l lg:border-surface-border app-sidebar-glass"
    >
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-(--surface-border-soft) px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <HeaderFace mood={headerMood(seated, streaming, openingSlug && attention ? attention[openingSlug] : undefined)} dimmed={!seated} />
          <div className="flex min-w-0 flex-col leading-tight">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">Veqi</h2>
            {!seated ? (
              <span className="mt-0.5 inline-flex self-start rounded-full bg-warning-soft px-1.5 text-[11px] font-semibold leading-4 text-warning-strong">Not seated</span>
            ) : null}
          </div>
        </div>
        <div className={cx("relative flex h-8 shrink-0 items-center rounded-full border border-(--surface-border-soft) bg-surface-alt/70 text-foreground transition-colors hover:bg-surface-alt", noTarget && "opacity-50")}>
          <span aria-hidden="true" className="pointer-events-none absolute left-1 flex h-[22px] w-[22px] items-center justify-center rounded-md bg-accent-soft text-[11px] font-bold text-accent-strong">
            {noTarget ? "–" : targetName.slice(0, 1).toUpperCase()}
          </span>
          <select
            aria-label="Project"
            value={targetSlug ?? ""}
            onChange={(event) => onTarget(event.target.value)}
            disabled={noTarget}
            className="h-full w-32 min-w-0 appearance-none truncate rounded-full bg-transparent pl-8 pr-6 text-base font-medium text-foreground focus:outline-none focus-visible:outline-2 focus-visible:outline-accent sm:text-xs pointer-coarse:min-h-11"
          >
            {projects.map((project) => (
              <option key={project.slug} value={project.slug}>
                {project.name}
              </option>
            ))}
          </select>
          <svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="pointer-events-none absolute right-2 h-3 w-3 text-muted-foreground">
            <path d="M3 4.5l3 3 3-3" />
          </svg>
        </div>
        <div className="flex shrink-0">
          <button type="button" onClick={onMinimize} aria-label="Minimise Veqi" className={ICON_BUTTON}>
            <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
              <path d="M4 6l4 4 4-4" />
            </svg>
          </button>
        </div>
      </div>

      {conversations.length > 0 ? (
        // A bounded list on every width (desktop panel and mobile sheet): it scrolls by itself instead of pushing the thread down.
        <div role="tablist" aria-label="Conversations" aria-orientation="vertical" className="scrollbar-none flex max-h-36 shrink-0 flex-col gap-0.5 overflow-y-auto border-b border-(--surface-border-soft) px-3 py-2">
          {conversations.map((conversation) => {
            const selected = conversation.id === active?.id;
            const title = conversationTitle(conversation);
            const project = multiProject ? projectName(conversation.slug) : null;
            return (
              <div
                key={conversation.id}
                data-conversation-row=""
                className={cx(
                  "flex min-w-0 shrink-0 items-center gap-1 rounded-lg pr-1 hover:bg-surface-alt has-[:focus-visible]:bg-surface-alt has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent",
                  selected ? "bg-accent-soft text-accent-strong" : "bg-transparent text-muted-foreground",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-label={project ? `${project} · ${title}` : title}
                  onClick={() => onActivate(conversation.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 pl-2.5 text-left focus-visible:bg-surface-alt focus-visible:outline-none pointer-coarse:min-h-11"
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
                  {project ? <span className="max-w-24 shrink-0 truncate text-xs text-muted-foreground">{project}</span> : null}
                </button>
                <button
                  type="button"
                  onClick={() => onClose(conversation.id)}
                  aria-label="Close"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-sm text-muted-foreground transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                >
                  <span aria-hidden="true">×</span>
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      <div data-assistant-scroll="" className="flex min-h-0 flex-1 flex-col overflow-x-clip overflow-y-auto">
        {active ? (
          activeSeat.available ? (
            <AssistantThreadPane
              // One thread and composer per conversation, so a draft stays with its own.
              key={active.id}
              messages={active.messages}
              confirm={confirm}
              slug={active.slug}
              agent={activeSeat.agent}
              attentionActions={attentionActions ?? null}
              attention={opening}
              // A starter question goes through the composer's send, so it streams and persists like a typed one.
              onStart={streaming ? undefined : (question) => onSend(active.id, question, { projects: selectedProjects })}
            />
          ) : (
            // With the seat empty, Veqi's opening message still shows: it needs no model.
            <>
              {openingMessage}
              <div className="p-4">
                <UnseatedNotice reason={activeSeat.reason} />
              </div>
            </>
          )
        ) : targetSeat && !targetSeat.available ? (
          <>
            {openingMessage}
            <div className="p-4">
              <UnseatedNotice reason={targetSeat.reason} />
            </div>
          </>
        ) : noTarget ? (
          <div className="flex min-h-full flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
            <RoleAvatar role="assistant" size={48} className="h-12 w-12 rounded-full" />
            <p className="mt-1 text-sm font-semibold text-foreground">Pas encore de projet</p>
            <p className="max-w-xs text-xs text-muted-foreground">No project yet. Veqi talks about a project: create one first.</p>
          </div>
        ) : openingMessage ? (
          openingMessage
        ) : (
          // The dock opens on a conversation by itself (`autoStartProject`): nothing to click while it starts.
          <div className="flex min-h-full flex-1 flex-col items-center justify-center px-6 py-10">
            <RoleAvatar role="assistant" size={40} className="h-10 w-10 rounded-full" />
          </div>
        )}
      </div>

      {active && activeSeat.available ? (
        <footer className="shrink-0 border-t border-(--surface-border-soft) px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <InsertIntoField slug={active.slug} messages={active.messages} />
          <AssistantVoiceBar
            key={active.id}
            busy={active.status === "streaming"}
            notice={active.notice}
            // The message goes with the projects picked in the selector, none by default: not the page's project.
            onSend={(text, options) => onSend(active.id, text, { ...options, projects: selectedProjects })}
            leading={<ContextPicker projects={projects} selected={selectedProjects} onToggle={toggleProject} />}
            conversation={active.messages}
            confirm={confirm}
            slug={active.slug}
            attentionActions={attentionActions ?? null}
          />
        </footer>
      ) : null}
    </aside>
  );
}

/** The dock of the shell: reads the conversations from the provider and starts new ones on the current project. */
export function AssistantDock({
  projects,
  seats,
  confirmAction,
  attentionActions,
  attention,
}: {
  projects: readonly DockProject[];
  seats: Readonly<Record<string, AssistantSeat>>;
  /** The server action that confirms a proposal card, given the project's slug first. */
  confirmAction: (slug: string, state: ActionState, form: FormData) => Promise<ActionState>;
  /** The Server Actions of Veqi's attention cards (the app shell always passes them); without them a card only links to its page. */
  attentionActions?: AttentionActionHandlers;
  /** Each project's attention cards, for Veqi's opening message (only while ren-attention-cards is on). */
  attention?: Readonly<Record<string, readonly AttentionCard[]>>;
}) {
  const pathname = usePathname();
  const focusOpen = useVeqiFocusOpen();
  const { state, open, pendingAsk, takeAsk, openDock, openDockWithVoice, activate, close, send, dockOpen, setDockOpen, selection } = useAssistant();
  const current = projectOfPathname(pathname, projects);
  // A project picked by hand holds only on the page it was picked on; a new page defaults to its own project.
  const [picked, setPicked] = useState<{ pathname: string; slug: string } | null>(null);
  // A notification on Veqi: its project becomes the target, on the page it leads to, in the same render that sees it.
  const [seenSeq, setSeenSeq] = useState(0);
  if (selection && selection.seq !== seenSeq) {
    setSeenSeq(selection.seq);
    if (projects.some((project) => project.slug === selection.slug)) setPicked({ pathname: selection.pathname, slug: selection.slug });
  }
  const selectedSeq = selection?.seq;
  const selectedSlug = selection?.slug;
  useEffect(() => {
    if (selectedSlug) openDock(selectedSlug);
  }, [selectedSlug, selectedSeq, openDock]);
  const targetSlug = (picked?.pathname === pathname ? picked.slug : undefined) ?? current?.slug ?? projects[0]?.slug;
  // A question from the header's search field: sent in the target project's conversation.
  useEffect(() => {
    if (!pendingAsk) return;
    takeAsk();
    const project = askProject({ targetSlug, projects, seats });
    if (project) open(project.slug, project.name, pendingAsk.text);
  }, [pendingAsk, takeAsk, targetSlug, projects, seats, open]);
  // Shown with no conversation on the target project (opened, or its last one closed): opens it, its thread loaded, no button to click.
  // Not while a question waits: it opens the conversation itself.
  const autoStart = autoStartProject({ open: dockOpen && !pendingAsk, conversations: state.conversations, targetSlug, projects, seats });
  useEffect(() => {
    if (autoStart) open(autoStart.slug, autoStart.name);
  }, [autoStart, open]);
  // ⌘K shows or hides the dock, ⇧⌘K opens Focus on the target project. Over Focus, Focus keeps ⌘K for its search.
  const router = useRouter();
  useEffect(() => {
    if (focusOpen) return;
    const onKey = (event: KeyboardEvent) => {
      const shortcut = veqiShortcut(event);
      if (!shortcut) return;
      event.preventDefault();
      if (shortcut === "focus") router.push(veqiFocusHref(pathname, { project: targetSlug }), { scroll: false });
      else if (dockOpen) setDockOpen(false);
      else openDock(targetSlug);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusOpen, router, pathname, targetSlug, dockOpen, setDockOpen, openDock]);
  const activeSlug = (state.conversations.find((conversation) => conversation.id === state.activeId) ?? state.conversations[0])?.slug ?? "";
  const confirm = useMemo(() => confirmAction.bind(null, activeSlug), [confirmAction, activeSlug]);
  // Over Veqi Focus the dock would only repeat it.
  if (focusOpen) return null;
  return (
    <AssistantDockView
      open={dockOpen}
      conversations={state.conversations}
      activeId={state.activeId}
      projects={projects}
      seats={seats}
      targetSlug={targetSlug}
      defaultProjectSlug={defaultProjectSlug({ current, projects })}
      onTarget={(slug) => {
        setPicked({ pathname, slug });
        // Lands on the project's conversation (opened when it is not), so Veqi's opening message is that project's.
        openDock(slug);
      }}
      onActivate={activate}
      onClose={close}
      onMinimize={() => setDockOpen(false)}
      // The avatar opens Veqi in voice mode: the voice button starts the call as soon as it shows.
      onOpen={() => openDockWithVoice(targetSlug)}
      onSend={send}
      confirm={confirm}
      attentionActions={attentionActions}
      attention={attention}
    />
  );
}
