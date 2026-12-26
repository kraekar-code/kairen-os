"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useReducer, useRef, useState } from "react";
import { IDEA_SESSION_MAX_MESSAGE_CHARS } from "@/lib/control-plane/assistant-wire";
import type { IdeaSessionMessage } from "@/lib/control-plane/domain/types";
import type { BriefProposal } from "@/lib/control-plane/project-brief";
import type { ActionState } from "./action-state";
import type { AttentionActionHandlers } from "./attention-buttons";
import { BriefProposalCard } from "./project-brief-panel";
import { useProjectLaunch, type ProjectLaunchProps } from "./project-launch-flow";
import { AssistantComposer, AssistantThreadPane, chatReducer, STREAM_BROKEN, type ChatAction, type ChatMessage } from "./assistant-chat";
import { readAssistantStream } from "./assistant-conversations";
import { RoleAvatar } from "./role-avatar";
import { cx, relativeTime } from "./ui";
import { pollWhileVisible } from "./visible-poll";

/**
 * The "New idea with Veqi" conversation: the assistant chat bound to an idea
 * session instead of a project. The server keeps the session's messages; the
 * page passes those saved so far, and each message posts
 * `{ ideaSession, message }` to /api/assistant and reads the streamed answer.
 * A new conversation creates its session on the first message.
 */

/** A saved session's messages as the chat shows them, in the order they were saved; Veqi's build message on a decision shows its attention card. */
export function chatMessagesOf(messages: readonly IdeaSessionMessage[]): ChatMessage[] {
  return messages.map((message) => ({
    id: message.id,
    role: message.author === "human" ? "user" : "assistant",
    content: message.content,
    proposals: message.attention ? [{ kind: "attention", card: message.attention }] : [],
    status: "done",
  }));
}

/** How often the conversation reads the launch's progress again while it runs. */
const LAUNCH_POLL_MS = 2000;

// An idea session proposes no card: nothing to confirm.
const noConfirm = async (): Promise<ActionState> => ({});

export function IdeaSessionChat({
  sessionId,
  messages: saved,
  createSession,
  proposals = [],
  applyProposal,
  launch,
  attentionActions = null,
}: {
  /** The session to resume; none starts a new one on the first message. */
  sessionId?: string;
  messages: readonly IdeaSessionMessage[];
  /** Opens a session titled from the opening message; `href` is the page that resumes it. */
  createSession: (openingMessage: string) => Promise<ActionState & { id?: string }>;
  /** Veqi's pending changes on brief sections the owner edited by hand, shown after the messages with an Apply button. */
  proposals?: readonly BriefProposal[];
  /** Applies one of them, bound to the session. */
  applyProposal?: (proposalId: string) => Promise<ActionState>;
  /** "Launch the project", once the session exists: the button, the recap and the pipeline's step messages. */
  launch?: ProjectLaunchProps;
  /** The Server Actions behind the buttons of the attention cards Veqi posts during the build; without them a card links to its page only. */
  attentionActions?: AttentionActionHandlers | null;
}) {
  const router = useRouter();
  const launchFlow = useProjectLaunch(launch);
  const launchRunning = launchFlow.running;

  // The pipeline runs on the server: follow its saved progress while it runs.
  useEffect(() => {
    if (!launchRunning) return;
    // A hidden tab refreshes nothing; shown again, it catches up at once.
    return pollWhileVisible(() => router.refresh(), LAUNCH_POLL_MS);
  }, [launchRunning, router]);
  const [messages, dispatch] = useReducer(chatReducer, saved, chatMessagesOf);
  const [id, setId] = useState(sessionId);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  async function send(text: string) {
    if (busy) return;
    setBusy(true);
    setNotice(undefined);
    try {
      let session = id;
      if (!session) {
        const created = await createSession(text);
        if (!created.id) {
          setNotice(created.error ?? "Couldn’t start the conversation. Try again.");
          return;
        }
        session = created.id;
        setId(session);
        // The address now resumes this session, so a reload finds it.
        if (created.href) window.history.replaceState(null, "", created.href);
      }
      const uid = crypto.randomUUID();
      dispatch({ type: "ask", userId: `u-${uid}`, assistantId: `a-${uid}`, text });
      const apply = (action: ChatAction) => dispatch(action);
      const controller = new AbortController();
      abort.current = controller;
      try {
        const response = await fetch("/api/assistant", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ideaSession: session, message: text }),
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          apply({ type: "failure", message: body?.error ?? `Veqi answered with status ${response.status}.` });
          return;
        }
        if (!(await readAssistantStream(response.body, apply))) apply({ type: "failure", message: STREAM_BROKEN });
        // "Ideas in progress" picks up the new or newly active session.
        router.refresh();
      } catch (error) {
        if (!controller.signal.aborted) apply({ type: "failure", message: STREAM_BROKEN });
        else if (error instanceof Error && error.name !== "AbortError") throw error;
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div data-assistant-scroll="" className="flex min-h-0 flex-1 flex-col overflow-x-clip overflow-y-auto">
        {messages.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
            <RoleAvatar role="assistant" size={48} className="h-12 w-12 rounded-full" />
            <p className="mt-1 text-base font-semibold text-foreground">Tell Veqi about your idea</p>
            <p className="max-w-md text-sm text-muted-foreground">No project needed. Pitch it in a few words or at length, typed or dictated: Veqi restates it, challenges it and asks a question or two.</p>
          </div>
        ) : (
          <AssistantThreadPane messages={messages} confirm={noConfirm} attentionActions={attentionActions} />
        )}
        {proposals.length > 0 && applyProposal ? (
          <ul aria-label="Brief proposals" className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 pb-5 sm:px-5">
            {proposals.map((proposal) => (
              <li key={proposal.id}>
                <BriefProposalCard proposal={proposal} apply={applyProposal} />
              </li>
            ))}
          </ul>
        ) : null}
        {launchFlow.thread}
      </div>
      {launchFlow.bar}
      <footer className="shrink-0 border-t border-surface-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto w-full max-w-3xl">
          <AssistantComposer busy={busy} notice={notice} onSend={send} maxChars={IDEA_SESSION_MAX_MESSAGE_CHARS} />
        </div>
      </footer>
    </div>
  );
}

/** A row of "Ideas in progress", with the page that resumes it. */
export interface IdeaSessionRow {
  id: string;
  title: string;
  messageCount: number;
  updatedAt: string;
  href: string;
}

/** "Ideas in progress": the owner's open sessions, most recently active first; the current one is marked. */
export function IdeasInProgress({ sessions, currentId, now }: { sessions: readonly IdeaSessionRow[]; currentId?: string; now: number }) {
  return (
    <nav aria-label="Ideas in progress" className="flex min-h-0 flex-col">
      <h2 className="px-4 pt-4 pb-2 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Ideas in progress</h2>
      {sessions.length === 0 ? (
        <p className="px-4 pb-4 text-xs text-muted-foreground">No idea yet: your conversations with Veqi will be listed here.</p>
      ) : (
        <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto px-2 pb-3">
          {sessions.map((session) => {
            const current = session.id === currentId;
            return (
              <li key={session.id}>
                <Link
                  href={session.href}
                  aria-current={current ? "page" : undefined}
                  className={cx(
                    "flex flex-col rounded-lg px-3 py-2 pointer-coarse:min-h-11",
                    current ? "bg-accent-soft text-accent-strong" : "text-foreground hover:bg-surface-alt",
                  )}
                >
                  <span className="truncate text-sm font-medium">{session.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {session.messageCount} message{session.messageCount === 1 ? "" : "s"} · {relativeTime(session.updatedAt, now)}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </nav>
  );
}
