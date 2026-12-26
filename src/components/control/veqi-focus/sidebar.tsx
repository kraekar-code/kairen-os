"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { VeqiBadge } from "../role-avatar";
import { cx, WorkingDot } from "../ui";
import { FILTER_LABELS, FOCUS_FILTERS, type FocusConversation, type FocusFilter, focusTime, groupConversations, listedConversations } from "../veqi-focus-state";
import { Icon, ICONS, useMinute, usePopover } from "./shared";

/** The conversations, and one conversation's menu. */

// ----- sidebar ------------------------------------------------------------------------------

function ConversationRow({ conversation, active, now, onOpen, onDelete }: { conversation: FocusConversation; active: boolean; now: Date; onOpen: () => void; onDelete: () => void }) {
  const status = conversation.answering ? "Veqi is answering" : conversation.awaiting ? "Decision waiting" : conversation.unread ? "New answer" : conversation.failed ? "Answer failed" : undefined;
  // An answer still running would write to a conversation that is gone.
  const deletable = !conversation.answering && !conversation.streaming;
  return (
    <li className="group/row relative">
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? "true" : undefined}
        className={cx(
          "relative flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent pointer-coarse:min-h-11",
          active ? "bg-accent-soft/80" : "hover:bg-surface-alt/70",
        )}
      >
        {active ? <span aria-hidden="true" className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-accent" /> : null}
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            {conversation.pinned ? <Icon path={ICONS.pin} className="h-3 w-3 shrink-0 self-center text-muted-foreground" /> : null}
            <span className={cx("min-w-0 flex-1 truncate text-sm text-foreground", active ? "font-semibold" : "font-medium")}>{conversation.title}</span>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{focusTime(conversation.updatedAt, now)}</span>
          </span>
          <span className="mt-0.5 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{conversation.answering ? (conversation.messages?.at(-1)?.step ?? "Thinking…") : (conversation.preview ?? (conversation.draft ? "Draft" : ""))}</span>
            {conversation.answering ? <WorkingDot className="shrink-0" /> : null}
            {!conversation.answering && conversation.awaiting ? <span className="shrink-0 rounded-full bg-warning-soft px-1.5 py-px text-[11px] font-semibold text-warning-strong">Decision</span> : null}
            {!conversation.answering && !conversation.awaiting && conversation.unread ? <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-accent" /> : null}
          </span>
          {status ? <span className="sr-only">{status}</span> : null}
        </span>
      </button>
      {deletable ? (
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Delete conversation: ${conversation.title}`}
          title="Delete conversation"
          className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-lg bg-surface-elevated text-muted-foreground opacity-0 transition-opacity hover:text-danger-strong focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent group-hover/row:opacity-100 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:opacity-100"
        >
          <Icon path={ICONS.trash} className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </li>
  );
}

export function Sidebar({
  conversations,
  activeId,
  onOpen,
  onDelete,
  onNew,
  onCollapse,
  searchRef,
  serverNow,
}: {
  serverNow: string;
  conversations: FocusConversation[];
  activeId: string | null;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onNew: () => void;
  onCollapse: () => void;
  searchRef: React.RefObject<HTMLInputElement | null>;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FocusFilter>("all");
  const minute = useMinute();
  const now = useMemo(() => new Date(minute ? minute * 60_000 : serverNow), [minute, serverNow]);
  // A new conversation shows in the list once its first message is sent; an incognito one never does.
  const listed = listedConversations(conversations);
  const groups = groupConversations(listed, now, filter, query);
  const waiting = listed.some((conversation) => conversation.unread || conversation.awaiting);
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3">
      <div className="flex items-center gap-2.5 px-1 pt-1">
        <VeqiBadge label />
        <p className="flex min-w-0 items-center gap-2 text-base font-semibold tracking-tight text-foreground">
          Veqi
          {waiting ? (
            <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-label="Answers waiting" />
          ) : null}
        </p>
        <button type="button" onClick={onCollapse} aria-label="Hide conversations" title="Hide conversations" className="ml-auto flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-alt hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11 pointer-coarse:min-w-11">
          <Icon path={ICONS.collapse} />
        </button>
      </div>
      <button type="button" onClick={onNew} className="group flex items-center gap-2.5 rounded-xl border border-accent/40 bg-accent-soft/60 px-3 py-2 text-sm font-medium text-foreground transition-colors hover:border-accent/70 hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11">
        <span className="flex h-5 w-5 items-center justify-center rounded-md bg-accent text-accent-foreground">
          <Icon path={ICONS.plus} className="h-3.5 w-3.5" />
        </span>
        New conversation
        <kbd className="ml-auto hidden font-sans text-[11px] text-muted-foreground sm:inline">⇧⌘O</kbd>
      </button>
      <label className="flex items-center gap-2 rounded-xl border border-surface-border/70 bg-background/40 px-3 py-2 text-muted-foreground transition-colors focus-within:border-accent">
        <Icon path={ICONS.search} className="h-3.5 w-3.5" />
        <span className="sr-only">Search conversations</span>
        <input ref={searchRef} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search conversations..." className="veqi-focus-bare min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none" />
        <kbd className="hidden shrink-0 font-sans text-[11px] text-muted-foreground sm:inline">⌘K</kbd>
      </label>
      <div role="tablist" aria-label="Show" className="flex gap-0.5 overflow-x-auto rounded-xl bg-background/40 p-0.5">
        {FOCUS_FILTERS.map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={filter === value}
            onClick={() => setFilter(value)}
            className={cx("flex-1 shrink-0 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11", filter === value ? "bg-surface-elevated text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
          >
            {FILTER_LABELS[value]}
          </button>
        ))}
      </div>
      <nav aria-label="Conversations" className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        {groups.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs leading-5 text-muted-foreground">{query.trim() ? "No conversation matches this search." : filter === "pinned" ? "No pinned conversation yet. Pin one from its menu." : "No conversation yet. Ask Veqi anything to start one."}</p>
        ) : (
          groups.map((group) => (
            <section key={group.label} aria-label={group.label} className="mb-3">
              <h2 className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{group.label}</h2>
              <ul className="flex flex-col gap-0.5">
                {group.conversations.map((conversation) => (
                  <ConversationRow key={conversation.id} conversation={conversation} active={conversation.id === activeId} now={now} onOpen={() => onOpen(conversation.id)} onDelete={() => onDelete(conversation.id)} />
                ))}
              </ul>
            </section>
          ))
        )}
      </nav>
    </div>
  );
}

// ----- the conversation's menu ------------------------------------------------------------

export function ConversationMenu({ conversation, onPin, onRename }: { conversation: FocusConversation | undefined; onPin: () => void; onRename: () => void }) {
  const { open, setOpen, box } = usePopover();
  const item = "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-surface-alt focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11";
  const saved = conversation && !conversation.draft;
  return (
    <div ref={box} className="relative" onKeyDown={(event) => event.key === "Escape" && setOpen(false)}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label="Conversation options" onClick={() => setOpen((was) => !was)} className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-alt hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11 pointer-coarse:min-w-11">
        <Icon path={ICONS.more} />
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 top-full z-20 mt-2 w-56 rounded-xl border border-surface-border bg-surface-elevated p-1 shadow-xl">
          {saved ? (
            <>
              <button type="button" role="menuitem" className={item} onClick={() => (setOpen(false), onPin())}>
                <Icon path={ICONS.pin} />
                {conversation.pinned ? "Unpin" : "Pin"}
              </button>
              <button type="button" role="menuitem" className={item} onClick={() => (setOpen(false), onRename())}>
                <Icon path={ICONS.chat} />
                Rename
              </button>
            </>
          ) : null}
          <Link role="menuitem" href="/veqi/settings" className={item}>
            <Icon path={ICONS.spark} />
            Veqi settings
          </Link>
        </div>
      ) : null}
    </div>
  );
}
