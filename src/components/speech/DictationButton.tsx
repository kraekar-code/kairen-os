"use client";

import { isCapturing } from "@/lib/speech/dictation-state";
import type { Dictation } from "./useDictation";

/**
 * The microphone control. It renders nothing but the states the shared
 * dictation machine reports, so every input in Kairen shows the same idle,
 * connecting, listening, reconnecting, transcribing, completed,
 * permission-denied and error UI.
 *
 * It renders wherever it is put: beside its VoiceTextarea by default, or
 * anywhere a parent places it with the dictation from `useVoiceInput`.
 *
 * It never takes focus. The caret is where dictation lands, so lending it to a
 * button — even for the instant of a click — would move where the next words
 * go and where the user's own typing resumes.
 */

function MicrophoneIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" strokeLinecap="round" />
      <path d="M12 18v3" strokeLinecap="round" />
    </svg>
  );
}

function StopIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor">
      <rect x="7" y="7" width="10" height="10" rx="2" />
    </svg>
  );
}

export function DictationButton({ dictation, disabled = false }: { dictation: Dictation; disabled?: boolean }) {
  const { presentation, state, busy, toggle, cancel } = dictation;
  if (!dictation.supported) return null;

  const capturing = isCapturing(state.status);
  const listening = state.status === "listening" || state.status === "reconnecting";
  // Both ends of a dictation wait on something: the session opening, and the
  // last words landing.
  const waiting = state.status === "connecting" || state.status === "transcribing";

  return (
    <span className="flex items-center gap-1">
      {busy ? (
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={cancel}
          className="rounded-full px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-surface-alt"
        >
          Cancel
        </button>
      ) : null}
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={toggle}
        disabled={disabled || presentation.intent === "none"}
        aria-label={presentation.action}
        title={presentation.action}
        aria-pressed={capturing}
        aria-busy={waiting}
        data-dictation-status={state.status}
        className={`inline-flex h-8 w-8 items-center justify-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
          capturing
            ? `border-red-200 bg-red-50 text-red-700 hover:bg-red-100 dark:border-red-800/60 dark:bg-red-950/40 dark:text-red-300 dark:hover:bg-red-900/40 ${state.status === "reconnecting" ? "motion-safe:animate-pulse" : ""}`
            : state.status === "error" || state.status === "denied"
              ? "border-red-200 bg-surface text-red-700 hover:bg-red-50 dark:border-red-800/60 dark:text-red-300 dark:hover:bg-red-950/40"
              : "border-surface-border bg-surface text-muted-foreground hover:bg-surface-alt hover:text-foreground"
        }`}
      >
        {listening || state.status === "requesting-permission" ? (
          <StopIcon className="h-3.5 w-3.5" />
        ) : waiting ? (
          <span className="h-3.5 w-3.5 motion-safe:animate-spin rounded-full border-2 border-surface-border border-t-accent" />
        ) : (
          <MicrophoneIcon className="h-4 w-4" />
        )}
      </button>
    </span>
  );
}

/** The one-line state report, announced politely and shown under the field. */
export function DictationStatus({ dictation }: { dictation: Dictation }) {
  const { presentation } = dictation;
  if (!dictation.supported) return null;
  // The live region stays in the DOM whatever the state: a region inserted at
  // the same moment as its text is not reliably announced. Empty, it collapses
  // to nothing, so no layout moves while dictation is idle.
  return (
    <p
      role="status"
      aria-live="polite"
      className={
        presentation.message
          ? `mt-1 text-[11px] ${
              presentation.tone === "error"
                ? "font-medium text-red-700 dark:text-red-300"
                : presentation.tone === "success"
                  ? "text-accent-strong"
                  : "text-muted-foreground"
            }`
          : undefined
      }
    >
      {presentation.message}
    </p>
  );
}
