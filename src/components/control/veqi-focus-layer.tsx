"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { FocusConversationSummary } from "@/lib/control-plane/veqi-focus-wire";
import type { ActionState } from "./action-state";
import type { AttentionActionHandlers } from "./attention-buttons";
import { VeqiFocus, type FocusProject } from "./veqi-focus";
import { VEQI_FOCUS_NEW, VEQI_FOCUS_PARAM, VEQI_FOCUS_PROJECT_PARAM } from "./veqi-focus-href";
import { WorkingDot } from "./ui";

const noSubscription = () => () => {};

type Loaded = { conversations: FocusConversationSummary[]; at: string } | "failed";

/**
 * Veqi Focus as a glass layer over the page the owner is on (`?veqi=`, see
 * veqi-focus-link.tsx): the page stays behind it, blurred, and comes back as
 * it was when the layer closes (Esc, the close button or the backdrop).
 */
export function VeqiFocusLayer({
  projects,
  initial,
  confirmAction,
  attentionActions,
  attachments = false,
}: {
  projects: readonly FocusProject[];
  initial: string;
  confirmAction: (slug: string, state: ActionState, form: FormData) => Promise<ActionState>;
  attentionActions?: AttentionActionHandlers;
  /** A Blob store is connected: the composer offers to attach files. */
  attachments?: boolean;
}) {
  const params = useSearchParams();
  const open = Boolean(params.get(VEQI_FOCUS_PARAM));
  // Through the History API, which Next follows: the page behind is not rendered again.
  const close = useCallback(() => {
    const url = new URL(window.location.href);
    url.searchParams.delete(VEQI_FOCUS_PARAM);
    url.searchParams.delete(VEQI_FOCUS_PROJECT_PARAM);
    window.history.pushState(null, "", url);
  }, []);

  // Esc closes the layer, unless a menu inside it handled the key first; the page behind does not scroll.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !(event.target instanceof Element && event.target.closest("[role=menu],[role=listbox],[aria-expanded=true]"))) close();
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [open, close]);

  // Mounted afresh on each opening, so it reads the address and the conversations once.
  // In <body>, out of the shell's stacking contexts, so the glass blurs the whole page behind it.
  const mounted = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  return open && mounted ? createPortal(<LayerBody projects={projects} initial={initial} confirmAction={confirmAction} attentionActions={attentionActions} attachments={attachments} close={close} />, document.body) : null;
}

function LayerBody({
  projects,
  initial,
  confirmAction,
  attentionActions,
  attachments,
  close,
}: {
  projects: readonly FocusProject[];
  initial: string;
  confirmAction: (slug: string, state: ActionState, form: FormData) => Promise<ActionState>;
  attentionActions?: AttentionActionHandlers;
  attachments: boolean;
  close: () => void;
}) {
  const params = useSearchParams();
  // The conversation shown first, and the project a new one starts with.
  const [opening] = useState(() => {
    const requested = params.get(VEQI_FOCUS_PARAM);
    const project = params.get(VEQI_FOCUS_PROJECT_PARAM);
    return {
      ...(requested && requested !== VEQI_FOCUS_NEW ? { id: requested } : {}),
      projects: project && projects.some((candidate) => candidate.slug === project) ? [project] : [],
    };
  });
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const response = await fetch("/api/veqi/focus/conversations", { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const body = (await response.json()) as { conversations: FocusConversationSummary[] };
        if (live) setLoaded({ conversations: body.conversations, at: new Date().toISOString() });
      } catch {
        if (live) setLoaded("failed");
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  return (
    <div role="dialog" aria-modal="true" aria-label="Veqi" className="veqi-focus-layer fixed inset-0 z-50 flex p-0 sm:p-3 lg:p-5">
      <button type="button" aria-hidden="true" tabIndex={-1} onClick={close} className="veqi-focus-backdrop absolute backdrop-blur-sm inset-0 cursor-default" />
      <div className="veqi-focus-sheet relative backdrop-blur-md min-h-0 min-w-0 flex-1 overflow-hidden sm:rounded-[1.75rem]">
        {loaded && loaded !== "failed" ? (
          <VeqiFocus
            projects={projects}
            initial={initial}
            initialConversations={loaded.conversations}
            {...(opening.id ? { initialId: opening.id } : {})}
            initialProjects={opening.projects}
            confirmAction={confirmAction}
            attentionActions={attentionActions}
            attachments={attachments}
            serverNow={loaded.at}
            onClose={close}
          />
        ) : (
          <div className="veqi-focus flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
            {loaded === "failed" ? (
              <>
                <p role="alert" className="rounded-xl border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-strong">
                  Your conversations could not be loaded. Close Veqi and open it again in a moment.
                </p>
                <button type="button" onClick={close} className="rounded-lg px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-surface-alt focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11">
                  Close Veqi
                </button>
              </>
            ) : (
              <p role="status" className="flex items-center gap-2">
                <WorkingDot />
                Opening Veqi…
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
