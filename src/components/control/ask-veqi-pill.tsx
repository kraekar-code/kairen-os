"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AsciiFace } from "@/components/speech/ascii-face/ascii-face";
import type { ChatMessage } from "./assistant-chat";
import { clearFieldTarget, framedText, insertableText, setFieldTarget, useFieldTarget, useOpenAssistant, type FieldTarget } from "./assistant-open-context";
import { buttonClass } from "./ui";

/**
 * "Ask Veqi" beside a composer: Veqi's ASCII face and a label. A click opens
 * the Veqi dock on the project's conversation with a first message that says
 * where the owner clicked (which field, which project) and what the field
 * already holds, so Veqi starts with that context.
 */

export interface VeqiFieldContext {
  slug: string;
  title: string;
  /** What the field is for, as Veqi should read it: "a mission brief", "an exploration question". */
  field: string;
}

/** The first message sent to Veqi from a field: the project, the field, and its draft when there is one. */
export function veqiFieldMessage({ title, field }: Pick<VeqiFieldContext, "title" | "field">, draft: string): string {
  const text = draft.trim();
  const intro = `I'm writing ${field} for ${title}. Help me shape it: ask me what you need, then give me the final text between two lines of "---", so I can insert it in the field.`;
  return text ? `${intro}\n\nWhat I have so far:\n\n${text}` : intro;
}

/** The first message of a voice brief: Veqi interviews by voice and rewrites the whole brief, framed, after each answer. */
export function veqiVoiceBriefMessage({ title, field }: Pick<VeqiFieldContext, "title" | "field">, draft: string): string {
  const text = draft.trim();
  const intro = `I'm going to brief ${field} for ${title} out loud. Interview me like a Product Owner, one short question at a time (goal, scope, what done looks like, platforms). After each of my answers, write the whole brief so far between two lines of "---": it goes into the field as you write it.`;
  return text ? `${intro}\n\nWhat I have so far:\n\n${text}` : intro;
}

function canAnimate(): boolean {
  if (typeof window === "undefined") return false;
  return !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
const noSubscription = () => () => {};

/** The pill's look, shared by Ask Veqi and the dock's launcher: navy, Veqi's face on the left, its label on the right. */
export const VEQI_PILL_CLASS =
  "flex h-9 items-center gap-2 rounded-full border border-navy-border bg-navy py-0 pl-0.5 pr-3.5 text-xs font-semibold text-white transition-colors hover:bg-navy-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:min-h-11";

/** Veqi's ASCII face in a 32 px circle; a still glow under reduced motion. */
export function VeqiFace({ className = "h-8 w-8" }: { className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const animated = useSyncExternalStore(noSubscription, canAnimate, () => false);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !animated || typeof element.getContext !== "function") return;
    let disposed = false;
    let face: AsciiFace | undefined;
    let observer: ResizeObserver | undefined;
    void import("@/components/speech/ascii-face/ascii-face").then(({ AsciiFace }) => {
      if (disposed) return;
      face = new AsciiFace(element, { scale: 0.9 });
      observer = new ResizeObserver(([entry]) => face?.resize(entry.contentRect.width, entry.contentRect.height));
      observer.observe(element);
    });
    return () => {
      disposed = true;
      observer?.disconnect();
      face?.dispose();
    };
  }, [animated]);

  return (
    <span aria-hidden="true" data-veqi-face="" className={`relative shrink-0 overflow-hidden rounded-full bg-navy ${className}`}>
      {animated ? (
        <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
      ) : (
        <span className="absolute inset-[18%] rounded-full bg-[radial-gradient(circle_at_40%_35%,var(--accent-strong),var(--accent)_45%,transparent_72%)]" />
      )}
    </span>
  );
}

export function AskVeqiPill({ context, draft, onInsert }: { context: VeqiFieldContext; draft: string; /** Puts Veqi's text in the field ("Insert into …" in the dock). */ onInsert?: (text: string) => void }) {
  const openers = useOpenAssistant();
  const target = useRef<FieldTarget | null>(null);
  // The field going away takes its target with it.
  useEffect(() => () => {
    if (target.current) clearFieldTarget(target.current);
  }, []);

  if (!openers) return null;
  const aim = (live: boolean) => {
    if (!onInsert) return;
    target.current = { slug: context.slug, field: context.field, insert: onInsert, live };
    setFieldTarget(target.current);
  };
  return (
    <span className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => {
          aim(false);
          openers.open(context.slug, context.title, veqiFieldMessage(context, draft));
        }}
        aria-label={`Ask Veqi about ${context.field}`}
        className={VEQI_PILL_CLASS}
      >
        <VeqiFace />
        Ask Veqi
      </button>
      {onInsert ? (
        <button
          type="button"
          onClick={() => {
            aim(true);
            openers.openWithVoice(context.slug, context.title, veqiVoiceBriefMessage(context, draft));
          }}
          aria-label={`Brief ${context.field} out loud with Veqi`}
          title="Brief out loud with Veqi"
          className="flex h-9 w-9 items-center justify-center rounded-full border border-navy-border bg-navy text-white transition-colors hover:bg-navy-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
          </svg>
        </button>
      ) : null}
    </span>
  );
}

/** Veqi's last finished reply, the one "Insert into …" puts in the field; none while a reply streams or before the first. */
export function lastFinishedReply(messages: readonly ChatMessage[]): ChatMessage | undefined {
  const last = messages[messages.length - 1];
  return last && last.role === "assistant" && last.status === "done" && last.content.trim() ? last : undefined;
}

/** Above the dock's composer: puts Veqi's last reply in the field Ask Veqi was clicked from, when this is its project. */
export function InsertIntoField({ slug, messages }: { slug: string; messages: readonly ChatMessage[] }) {
  const target = useFieldTarget();
  const reply = lastFinishedReply(messages);
  const [inserted, setInserted] = useState<string | null>(null);
  const mine = target && target.slug === slug ? target : null;
  const framed = reply ? framedText(reply.content) : undefined;
  // A voice brief writes itself into the field: each finished reply that frames a brief goes in once.
  const written = useRef<string | null>(null);
  useEffect(() => {
    if (!mine?.live || !reply || framed === undefined || written.current === reply.id) return;
    written.current = reply.id;
    mine.insert(framed);
  }, [mine, reply, framed]);
  if (!mine || !reply) return null;
  const aimed = mine;
  const done = inserted === reply.id;
  if (aimed.live && framed !== undefined) {
    return (
      <p role="status" className="mb-2 rounded-lg bg-accent-soft px-3 py-1.5 text-xs text-accent-strong">
        Veqi wrote its latest version into {aimed.field}. Edit it there; Send stays your call.
      </p>
    );
  }
  return (
    <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-accent-soft px-3 py-1.5">
      <p role="status" className="min-w-0 truncate text-xs text-accent-strong">
        {done ? `Inserted into ${aimed.field}.` : `Use Veqi's last reply as ${aimed.field}.`}
      </p>
      <button
        type="button"
        onClick={() => {
          aimed.insert(insertableText(reply.content));
          setInserted(reply.id);
        }}
        className={buttonClass("secondary", "sm")}
      >
        {done ? "Insert again" : "Insert into the field"}
      </button>
    </div>
  );
}
