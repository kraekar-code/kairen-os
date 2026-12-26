"use client";

import { useId, useState } from "react";
import type { ExplorationMessage } from "@/lib/control-plane/domain/types";
import { RichAnswerText } from "./answer-text";
import { buttonClass, cx } from "./ui";

/** Beyond this, the exploration starts folded: the summary stays the first thing read. */
export const LONG_EXPLORATION_CHARS = 1500;

/**
 * The conversation an idea came from, paragraphs, lists and line breaks
 * kept. Folded by default when long, behind a "Show exploration" button;
 * never behind hover.
 */
export function ExplorationTranscript({ messages }: { messages: Array<Pick<ExplorationMessage, "id" | "author" | "content">> }) {
  const long = messages.reduce((total, message) => total + message.content.length, 0) > LONG_EXPLORATION_CHARS;
  const [open, setOpen] = useState(!long);
  const bodyId = useId();
  return (
    <div>
      {long ? (
        <div className="border-b border-surface-border px-5 py-3">
          <button type="button" onClick={() => setOpen((current) => !current)} aria-expanded={open} aria-controls={bodyId} className={buttonClass("secondary", "sm")}>
            {open ? "Hide exploration" : "Show exploration"}
          </button>
        </div>
      ) : null}
      <ol id={bodyId} hidden={!open} className="divide-y divide-surface-border">
        {messages.map((message) => (
          <li key={message.id} className={cx("px-5 py-4", message.author === "human" && "bg-surface-alt/60")}>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{message.author === "human" ? "You" : "Explorer"}</p>
            {message.author === "human" ? <p className="whitespace-pre-wrap text-[13px] leading-6 text-foreground">{message.content}</p> : <RichAnswerText text={message.content} />}
          </li>
        ))}
      </ol>
    </div>
  );
}
