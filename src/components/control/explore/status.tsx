"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useActionState, useId, useRef } from "react";
import type { ExplorationActivity, ExplorationNextAction } from "@/lib/control-plane/explorations";
import type { ActionState } from "../action-state";
import { useFlash } from "../flash";
import { ActionResult } from "../forms";
import { buttonClass, cx, WorkingDot } from "../ui";
import { useConfirmDialog } from "../use-confirm-dialog";
import { PANEL_BUTTON, PANEL_FORM, Spinner, useLockedAction } from "./shared";

/** What an exploration is doing, and closing or deleting it. */

/** What an exploration is doing now, as a small badge; nothing when it is idle. */
export function ExplorationActivityBadge({ activity }: { activity: ExplorationActivity | undefined }) {
  if (!activity) return null;
  if (activity === "failed") {
    return <span className="inline-flex items-center rounded-full bg-danger-soft px-2 py-px text-[11px] font-semibold text-danger-strong">Failed</span>;
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2 py-px text-[11px] font-semibold text-accent-strong">
      <WorkingDot /> {activity === "answering" ? "Thinking…" : "Deep analysis…"}
    </span>
  );
}

/** The English label of each next action; the values themselves stay the keys the control plane computes and compares. */
export const NEXT_ACTION_LABEL: Record<ExplorationNextAction, string> = {
  "À vous": "Your turn",
  "Brouillon prêt": "Draft ready",
  "Analyse proposée": "Analysis proposed",
  "Gardée en idée": "Saved as idea",
};

/** What the exploration expects next ("Your turn", "Draft ready", …); nothing when nothing is. */
export function ExplorationNextActionBadge({ nextAction }: { nextAction: ExplorationNextAction | undefined }) {
  if (!nextAction) return null;
  return <span className="inline-flex items-center rounded-full bg-info-soft px-2 py-px text-[11px] font-semibold text-info-strong">{NEXT_ACTION_LABEL[nextAction]}</span>;
}

/** "Set aside", the third way out of the Next step panel, under the same lock as the other two. */
export function SetAsideButton({ action }: { action: () => Promise<ActionState> }) {
  const { state, formAction, pending, locked } = useLockedAction(() => action());
  return (
    <form action={formAction} className={PANEL_FORM}>
      <button type="submit" disabled={pending || locked} className={cx(buttonClass("ghost", "sm"), PANEL_BUTTON)}>
        {pending ? "Setting aside…" : "Set aside"}
      </button>
      <ActionResult state={state} errorsOnly />
    </form>
  );
}

/**
 * Deletes the exploration for good, behind a confirmation dialog like
 * `ArchiveProjectDialog`: nothing is removed until the owner confirms, the
 * dialog stays open while the request runs and reports a refusal inline. On
 * success the action redirects to the project's explorations. With a
 * `refusal` (converted to a mission, kept as an idea) the dialog only explains
 * it: there is nothing to confirm.
 */
export function DeleteExplorationDialog({
  action,
  number,
  title,
  messages,
  images,
  refusal,
}: {
  action: () => Promise<ActionState | void>;
  number: number;
  title?: string;
  /** How many messages its conversation holds. */
  messages: number;
  /** How many distinct images are attached to it, removed from storage with it. */
  images: number;
  refusal?: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [state, formAction, pending] = useActionState(async (): Promise<ActionState> => {
    if (refusal) return {};
    const result = (await action()) ?? {};
    if (result.ok) dialogRef.current?.close();
    return result;
  }, {} as ActionState);
  const { triggerRef, close } = useConfirmDialog(pending, dialogRef);

  return (
    <>
      <button ref={triggerRef} type="button" onClick={() => dialogRef.current?.showModal()}
        aria-haspopup="dialog"
        title={refusal}
        className={cx(buttonClass(refusal ? "secondary" : "danger", "sm"), "pointer-coarse:min-h-11")}
      >
        {refusal ? "Can’t delete" : "Delete"}
      </button>
      <dialog
        ref={dialogRef}
        role="alertdialog"
        aria-labelledby={titleId}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-danger-border bg-surface-elevated p-0 text-foreground shadow-xl backdrop:bg-black/40 sm:w-full dark:backdrop:bg-black/60"
      >
        <form action={formAction} className="flex flex-col">
          <div className="space-y-3 p-5">
            <h2 id={titleId} className="text-base font-semibold text-foreground">
              {refusal ? "This exploration cannot be deleted" : "Delete exploration?"}
            </h2>
            <p className="text-sm text-foreground">
              <strong>
                Exploration #{number}
                {title ? ` · ${title}` : ""}
              </strong>
            </p>
            {refusal ? (
              <div role="alert" className="space-y-1 rounded-lg border border-surface-border bg-surface-alt px-3 py-2 text-xs text-foreground">
                <p>{refusal}.</p>
                <p className="text-muted-foreground">Deleting it would break the link from its mission or idea back to it. Nothing was changed.</p>
              </div>
            ) : (
              <>
                <p className="text-sm text-foreground">This permanently removes:</p>
                <ul className="list-disc space-y-1 pl-5 text-sm text-foreground">
                  <li>
                    its conversation ({messages} {messages === 1 ? "message" : "messages"}), with its mockups and drafts;
                  </li>
                  <li>{images ? `${images} attached ${images === 1 ? "image" : "images"}, deleted from storage.` : "no image: none is attached."}</li>
                </ul>
                <p className="text-xs text-muted-foreground">There is no undo; to keep it readable, set it aside instead.</p>
              </>
            )}
            {state.error ? (
              <div role="alert" className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-strong">
                {state.error}
              </div>
            ) : null}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-surface-border bg-surface-elevated p-4">
            <button type="button" onClick={close} disabled={pending} className={cx(buttonClass("secondary", "sm"), "min-h-11 min-w-11")}>
              {refusal ? "Close" : "Cancel"}
            </button>
            {refusal ? null : (
              <button type="submit" disabled={pending} className={cx(buttonClass("danger", "sm"), "min-h-11 min-w-11")}>
                {pending ? "Deleting…" : state.error ? "Try again" : "Delete permanently"}
              </button>
            )}
          </div>
        </form>
      </dialog>
    </>
  );
}

/**
 * What a closed exploration is, at the top of its page: set aside (with the
 * reopen action as children), or became a mission (linking to it). Nothing
 * while it is open.
 */
export function ExplorationStateBanner({
  status,
  mission,
  missionHref,
  children,
}: {
  status: "open" | "converted" | "archived";
  mission?: { number: number };
  missionHref: string;
  children?: ReactNode;
}) {
  if (status === "archived") {
    return (
      <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-surface-border bg-surface-alt px-5 py-3">
        <p className="text-sm text-foreground">
          <span className="font-semibold">Set aside.</span> <span className="text-muted-foreground">This exploration is closed; nothing is being built from it.</span>
        </p>
        {children}
      </div>
    );
  }
  if (status === "converted" && mission) {
    return (
      <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-surface-border bg-accent-soft px-5 py-3">
        <div>
          <p className="text-sm font-semibold text-accent-strong">Converted to Mission #{mission.number}</p>
          <p className="mt-0.5 text-xs text-foreground">The Product Owner is refining it; follow it on its mission page.</p>
        </div>
        <Link href={missionHref} className="text-xs font-semibold text-accent-strong hover:underline pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:items-center">
          Open mission →
        </Link>
        {children}
      </div>
    );
  }
  return null;
}

/**
 * Keeps the exploration for later instead of creating a mission. The
 * Explorer writes the summary; on success the page refreshes and shows the
 * idea it kept (the owner stays on the exploration). On failure the
 * exploration stays as it is, and the button comes back for a retry.
 */
export function SaveIdeaButton({ action, unavailable }: { action: (direction: string) => Promise<ActionState>; unavailable?: string }) {
  const router = useRouter();
  const flash = useFlash();
  const hintId = useId();
  const { state, formAction, pending, locked } = useLockedAction(action, (result) => {
    if (!result.ok) return;
    flash(result.message ?? "Idea saved");
    router.refresh();
  });
  return (
    <form action={formAction} className={PANEL_FORM}>
      <button type="submit" disabled={pending || locked || Boolean(unavailable)} aria-describedby={unavailable ? hintId : undefined} className={cx(buttonClass("secondary", "sm"), PANEL_BUTTON)}>
        {pending ? (
          <>
            <Spinner /> Saving idea…
          </>
        ) : (
          "Keep as idea"
        )}
      </button>
      {unavailable ? (
        <span id={hintId} className="text-[11px] text-muted-foreground">
          {unavailable}
        </span>
      ) : null}
      <ActionResult state={state} errorsOnly />
    </form>
  );
}
