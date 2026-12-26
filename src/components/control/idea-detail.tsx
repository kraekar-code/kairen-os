"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useId, useRef, useState, type ReactNode } from "react";
import type { ActionState } from "@/app/(app)/actions";
import type { MissionDraftInput } from "@/lib/control-plane/explorations";
import type { IdeaListItem } from "@/lib/control-plane/service";
import { DictationButton } from "@/components/speech/DictationButton";
import { useVoiceInput, VoiceTextarea } from "@/components/speech/VoiceTextarea";
import { DecisionActions, DraftForm, type MockupChoice } from "./explore";
import { useFlash } from "./flash";
import { MissionModeSelect } from "./forms";
import { buttonClass, Card, CardHeader, cx } from "./ui";
import { useConfirmDialog } from "./use-confirm-dialog";

/**
 * The idea detail screen's commands: launching a mission from the idea
 * through the usual mission form, prefilled and editable, and deleting it
 * after a confirmation. The page wraps `IdeaDetailView`'s content in them.
 */

/** The request an idea's mission starts from: its title, then its rationale. */
export function ideaRequest(idea: Pick<IdeaListItem, "title" | "summary">): string {
  return `${idea.title}\n\n${idea.summary}`;
}

/** Creates the mission from the submitted form (`createMissionFromIdeaAction`, given the idea's id first). */
export type CreateMissionAction = (id: string, state: ActionState, form: FormData) => Promise<ActionState>;

/**
 * The request and mode form of "Créer une mission": the request prefilled
 * with the idea's title and rationale, editable and uncapped, the mode on the
 * project's composer default. A failure shows under the field; success opens
 * the new mission.
 */
export function CreateMissionForm({ idea, action, onCancel }: { idea: IdeaListItem; action: CreateMissionAction; onCancel: () => void }) {
  const router = useRouter();
  const flash = useFlash();
  const id = useId();
  const [state, formAction, pending] = useActionState(async (previous: ActionState, form: FormData): Promise<ActionState> => {
    const result = await action(idea.id, previous, form);
    if (result.ok && result.href) {
      flash(result.message ?? "Mission created");
      router.push(result.href);
    }
    return result;
  }, {} as ActionState);
  // Controlled, so the request can be dictated into; the microphone sits left of the submit button, outside the field (#337).
  const [request, setRequest] = useState(() => ideaRequest(idea));
  const voice = useVoiceInput({ label: "Dictate the request" });
  return (
    <form action={formAction} className="space-y-3 rounded-xl border border-surface-border bg-surface p-4">
      <div className="space-y-1">
        <label htmlFor={`${id}-request`} className="text-xs font-medium text-foreground">
          Demande
        </label>
        <VoiceTextarea
          id={`${id}-request`}
          name="request"
          value={request}
          onValueChange={setRequest}
          voice={voice}
          rows={6}
          aria-invalid={state.error ? true : undefined}
          className="w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground focus:border-accent focus:outline-none sm:text-sm"
        />
      </div>
      <MissionModeSelect name="mode" defaultValue={idea.defaultMode ?? "guided"} />
      {state.error ? (
        <p role="alert" className="text-xs text-danger-strong">
          {state.error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <DictationButton dictation={voice} />
        <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>
          {pending ? "Création…" : "Créer la mission"}
        </button>
        <button type="button" onClick={onCancel} disabled={pending} className={buttonClass("secondary", "sm")}>
          Annuler
        </button>
      </div>
    </form>
  );
}

/**
 * An idea's mission entry: "Mission #N" linking to it once it has one, else
 * the "Créer une mission" action that opens the form under it. Used on the
 * idea page and on each row of the Ideas list.
 */
export function IdeaMissionAction({ idea, action }: { idea: IdeaListItem; action: CreateMissionAction }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const formId = useId();
  if (idea.missionNumber !== undefined) {
    return (
      <Link href={`/projects/${idea.projectSlug}/missions/${idea.missionNumber}`} className={buttonClass("secondary", "sm")}>
        Mission #{idea.missionNumber}
      </Link>
    );
  }
  if (idea.status !== "saved") return null;
  return (
    <div className="space-y-3">
      <button ref={triggerRef} type="button" onClick={() => setOpen(true)} aria-expanded={open} aria-controls={formId} disabled={open} className={buttonClass("secondary", "sm")}>
        Créer une mission
      </button>
      {open ? (
        <div id={formId}>
          <CreateMissionForm
            idea={idea}
            action={action}
            onCancel={() => {
              setOpen(false);
              requestAnimationFrame(() => triggerRef.current?.focus());
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

function Spinner() {
  return <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />;
}

/**
 * The page's action area and, once "Launch mission" is chosen, the mission
 * form under it. Nothing changes until the form is submitted: cancelling
 * leaves the idea active. A converted idea points to its mission instead.
 */
export interface IdeaCommands {
  /** Launches the mission from the submitted form (`launchIdeaAction`, bound to the idea). */
  launch: (state: ActionState, form: FormData) => Promise<ActionState>;
  /** Deletes the idea (`deleteIdeaAction`, bound to the idea). */
  remove: () => Promise<ActionState>;
  /** Creates a mission straight from the idea (`createMissionFromIdeaAction`); absent: no such action. */
  createMission?: CreateMissionAction;
}

export function IdeaActions({
  idea,
  draft,
  mockups,
  commands,
  children,
}: {
  idea: IdeaListItem;
  draft: MissionDraftInput;
  /** The exploration's mockups, the most recent first, for the human to tick the ones the mission carries. */
  mockups?: readonly MockupChoice[];
  commands: IdeaCommands;
  children?: ReactNode;
}) {
  const router = useRouter();
  const flash = useFlash();
  const formId = useId();
  const launchRef = useRef<HTMLButtonElement>(null);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string>();
  const converted = idea.status !== "saved";

  function cancel() {
    setLaunching(false);
    requestAnimationFrame(() => launchRef.current?.focus());
  }

  function launched(result: ActionState) {
    if (!result.ok || !result.href) return;
    flash(result.message ?? "Mission launched");
    router.push(result.href);
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" aria-label="Idea actions" role="group">
        {converted ? (
          idea.mission ? (
            <Link href={`/projects/${idea.projectSlug}/missions/${idea.mission.number}`} className={buttonClass("primary", "sm")}>
              View Mission #{idea.mission.number}
            </Link>
          ) : (
            <span className="text-xs text-muted-foreground">A mission is being launched from this idea…</span>
          )
        ) : (
          <button
            ref={launchRef}
            type="button"
            onClick={() => setLaunching(true)}
            disabled={launching}
            aria-expanded={launching}
            aria-controls={formId}
            className={buttonClass("primary", "sm")}
          >
            Launch mission
          </button>
        )}
        <DeleteIdeaDialog idea={idea} action={commands.remove} onError={setError} />
      </div>
      {commands.createMission ? <IdeaMissionAction idea={idea} action={commands.createMission} /> : null}
      {error ? (
        <p role="alert" className="text-xs text-danger-strong">
          {error}
        </p>
      ) : null}
      {launching && !converted ? (
        <div id={formId}>
          <Card>
            <CardHeader
              title="Launch a mission from this idea"
              description="Prefilled from the idea’s summary and its exploration. Edit anything, then launch: the Product Owner refines it like any request. Cancel leaves the idea as it is."
            />
            <div className="p-5">
              <DecisionActions>
                <DraftForm draft={draft} mockups={mockups} action={commands.launch} submitLabel="Launch mission" pendingLabel="Launching…" onCancel={cancel} onDone={launched} />
              </DecisionActions>
            </div>
          </Card>
        </div>
      ) : null}
      {children}
    </>
  );
}

/**
 * "Delete idea" and its confirmation: a modal dialog (`showModal` keeps
 * focus inside it), both buttons disabled while deleting. On success the
 * Ideas list opens; on failure or cancel the dialog closes and focus goes
 * back to the trigger, with the error beside it for a retry.
 */
export function DeleteIdeaDialog({
  idea,
  action,
  onError,
}: {
  idea: Pick<IdeaListItem, "title">;
  action: () => Promise<ActionState>;
  onError?: (message: string | undefined) => void;
}) {
  const router = useRouter();
  const flash = useFlash();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  const [, formAction, pending] = useActionState(async (): Promise<ActionState> => {
    const result = await action();
    if (result.ok) {
      flash(result.message ?? "Idea deleted");
      router.push(result.href ?? "/ideas");
    } else {
      onError?.(result.error);
      dialogRef.current?.close();
    }
    return result;
  }, {} as ActionState);
  const { triggerRef, close } = useConfirmDialog(pending, dialogRef);

  function open() {
    onError?.(undefined);
    dialogRef.current?.showModal();
    requestAnimationFrame(() => cancelRef.current?.focus());
  }

  return (
    <>
      <button ref={triggerRef} type="button" onClick={open} className={buttonClass("ghost", "sm")}>
        <span className="text-danger-strong">Delete idea</span>
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-surface-border bg-surface-elevated p-0 text-foreground shadow-xl backdrop:bg-black/40 sm:w-full dark:backdrop:bg-black/60"
      >
        <form action={formAction}>
          <div className="space-y-3 p-5">
            <h2 id={titleId} className="text-base font-semibold text-foreground">
              Delete idea?
            </h2>
            <p id={descriptionId} className="text-sm text-foreground">
              This permanently deletes <strong>{idea.title}</strong>. It cannot be undone. A mission already launched from this idea is not affected.
            </p>
            <div aria-live="polite" role="status">
              {pending ? (
                <p className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <Spinner /> Deleting…
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-surface-border p-4">
            <button ref={cancelRef} type="button" onClick={close} disabled={pending} className={cx(buttonClass("secondary", "sm"), "min-h-11 min-w-11")}>
              Cancel
            </button>
            <button type="submit" disabled={pending} className={cx(buttonClass("danger", "sm"), "min-h-11 min-w-11")}>
              {pending ? "Deleting…" : "Delete idea"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
