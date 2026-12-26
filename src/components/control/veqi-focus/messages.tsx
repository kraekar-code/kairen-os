"use client";

import Link from "next/link";
import type { ActionState } from "../action-state";
import { RichAnswerText } from "../answer-text";
import { DrawingIndicator, MockupCard, mockupHistory, ProposalCard } from "../assistant-chat";
import { VeqiBadge } from "../role-avatar";
import { WorkingDot } from "../ui";
import { FocusAttachmentCards } from "../veqi-focus-attachments";
import { type FocusChatMessage, focusTime } from "../veqi-focus-state";

/** One message, from the owner or from Veqi. */

/** The owner's message; a file they attached shows as its thumbnail or card, in place of the line Veqi reads. */
export function UserMessage({ message, initial, now }: { message: Pick<FocusChatMessage, "content" | "createdAt" | "attachments">; initial: string; now: Date }) {
  return (
    <li data-message-role="user" className="flex justify-end gap-3">
      <div className="flex min-w-0 max-w-[85%] flex-col items-end gap-1">
        {message.attachments?.length ? (
          <div data-focus-attachments="">
            <span className="sr-only">You attached: </span>
            <FocusAttachmentCards attachments={message.attachments} />
          </div>
        ) : (
          <p className="veqi-focus-glass min-w-0 whitespace-pre-wrap rounded-2xl px-4 py-3 text-sm leading-6 text-foreground [overflow-wrap:anywhere]">
            <span className="sr-only">You: </span>
            {message.content}
          </p>
        )}
        <span className="text-[11px] tabular-nums text-muted-foreground">{focusTime(message.createdAt, now)}</span>
      </div>
      <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-accent-foreground">
        {initial}
      </span>
    </li>
  );
}

export function AssistantMessage({
  message,
  active,
  now,
  confirmFor,
  slug,
  history,
}: {
  message: FocusChatMessage;
  active: boolean;
  now: Date;
  confirmFor: (project: string | undefined, key: string | undefined) => (state: ActionState, form: FormData) => Promise<ActionState>;
  slug?: string;
  history: ReturnType<typeof mockupHistory>;
}) {
  const drawing = message.status === "streaming" ? (message.drawing ?? []) : [];
  const empty = !message.content && message.proposals.length === 0 && !message.mockups?.length && drawing.length === 0;
  return (
    <li data-message-role="assistant" aria-busy={message.status === "streaming" ? "true" : undefined} className="flex min-w-0 gap-3">
      <span className="mt-1">
        <VeqiBadge size={32} label />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {message.status === "streaming" && empty ? (
          <p role={active ? "status" : undefined} className="veqi-focus-glass flex w-fit items-center gap-2 rounded-2xl px-4 py-3 text-sm text-muted-foreground">
            <WorkingDot />
            {message.step ?? "Thinking…"}
          </p>
        ) : null}
        {message.content ? (
          <div className="veqi-focus-glass veqi-focus-answer min-w-0 rounded-2xl px-5 py-4 [&_div]:text-sm [&_div]:leading-7">
            <span className="sr-only">Veqi: </span>
            <RichAnswerText text={message.content} references={slug ? { slug } : undefined} />
            {message.status === "streaming" && message.step ? (
              <p role={active ? "status" : undefined} className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                <WorkingDot />
                {message.step}
              </p>
            ) : null}
            {message.status !== "streaming" ? <p className="mt-2 text-right text-[11px] tabular-nums text-muted-foreground">{focusTime(message.createdAt, now)}</p> : null}
          </div>
        ) : null}
        {message.proposals.map(({ proposal, project, key, handled }, index) => (
          <div key={index} className="min-w-0">
            {project && proposal.kind === "mission" ? <p className="mb-1 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">{project}</p> : null}
            {handled ? (
              <p role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-l-2 border-surface-border border-l-success bg-success-soft px-4 py-3 text-sm text-success-strong">
                {handled.message}
                {handled.href ? (
                  <Link href={handled.href} className="font-semibold underline underline-offset-2">
                    Open
                  </Link>
                ) : null}
              </p>
            ) : (
              <ProposalCard proposal={proposal} action={confirmFor(project, key)} slug={project ?? slug} />
            )}
          </div>
        ))}
        {message.mockups?.map((mockup) => (
          <MockupCard key={mockup.id} mockup={mockup} versions={history.get(mockup.id)} />
        ))}
        {drawing.map((screen, index) => (
          <DrawingIndicator key={index} screen={screen} active={active} />
        ))}
        {message.status === "failed" ? (
          <p role="alert" className="rounded-xl border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-strong">
            {message.content ? "The answer stopped before the end. " : "No answer. "}
            {message.error}
          </p>
        ) : null}
      </div>
    </li>
  );
}
