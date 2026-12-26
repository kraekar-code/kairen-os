"use client";

import { useCallback, useEffect, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode, type Ref } from "react";
import {
  applyTranscriptCommit,
  applyTranscriptDelta,
  applyTranscriptFinal,
  applyUserEdit,
  beginLiveTranscript,
  endLiveTranscript,
  interimRange,
  placeCursor,
  textSplice,
  type LiveTranscriptState,
  type TextSelection,
} from "@/lib/speech/live-transcript";
import { DictationButton, DictationStatus } from "./DictationButton";
import { useDictation, type Dictation, type TranscriptEvent, type UseDictationOptions } from "./useDictation";

/**
 * A textarea that can be dictated into (#106), while it is being dictated into
 * (#109). It is a drop-in replacement for a controlled `<textarea>`: typing,
 * keyboard shortcuts and submission behave exactly as before, and speech
 * arrives as ordinary editable text at the caret rather than taking the field
 * over.
 *
 * The field stays the UI. There is no transcript panel and no dictation mode:
 * words appear where the user is already writing, the latest unstable ones
 * lightly marked, and everything the provider has settled — or the user has
 * corrected — is plain text they can edit mid-sentence without waiting for the
 * microphone to stop.
 *
 * New free-form inputs get voice by using this component rather than a raw
 * textarea; no screen owns microphone logic of its own.
 *
 * The microphone is never drawn inside the field (#334). By default it sits
 * beside it; a parent that wants it elsewhere — left of its Send button, say —
 * creates the dictation with `useVoiceInput`, hands it to the field as `voice`
 * and renders `<DictationButton dictation={voice} />` wherever it likes.
 */

/** What the field does with what the microphone hears. */
export type DictationHandlers = Pick<UseDictationOptions, "onStart" | "onTranscript" | "onEnd">;

/** A dictation a parent owns, bound to the one VoiceTextarea it is passed to. */
export interface VoiceInput extends Dictation {
  /**
   * The field registers its handlers here and gets back the call that
   * unregisters them; until a field is bound, transcripts go nowhere.
   */
  bind: (handlers: DictationHandlers) => () => void;
}

/**
 * Stable callbacks for `useDictation` that forward to whichever field is
 * bound, so the hook can be created before the field exists.
 */
export function createDictationBinding(): Pick<VoiceInput, "bind"> & { forward: DictationHandlers } {
  let bound: DictationHandlers | null = null;
  return {
    bind: (handlers) => {
      bound = handlers;
      return () => {
        if (bound === handlers) bound = null;
      };
    },
    forward: {
      onStart: () => bound?.onStart(),
      onTranscript: (event) => bound?.onTranscript(event),
      onEnd: () => bound?.onEnd(),
    },
  };
}

/**
 * The dictation for a VoiceTextarea whose microphone the parent renders
 * itself. Pass the result to the field as `voice` and to a `DictationButton`.
 */
export function useVoiceInput({ label = "Dictate", disabled = false }: { label?: string; disabled?: boolean } = {}): VoiceInput {
  const [{ bind, forward }] = useState(createDictationBinding);
  const dictation = useDictation({ ...forward, label, disabled });
  return { ...dictation, bind };
}

type TextareaProps = Omit<ComponentPropsWithoutRef<"textarea">, "value" | "onChange" | "ref">;

export interface VoiceTextareaProps extends TextareaProps {
  value: string;
  /** Receives both typed and dictated text, so callers keep one setter. */
  onValueChange: (next: string) => void;
  onChange?: ComponentPropsWithoutRef<"textarea">["onChange"];
  ref?: Ref<HTMLTextAreaElement>;
  /** Layout classes for the wrapper (e.g. `flex-1`); `className` styles the field. */
  wrapperClassName?: string;
  /** Accessible name of the microphone, e.g. "Dictate your answer". */
  dictationLabel?: string;
  /** Leaves the field editable while making dictation unavailable. */
  dictationDisabled?: boolean;
  /**
   * A dictation from `useVoiceInput`, whose `DictationButton` the parent
   * renders itself: the field then renders no microphone of its own, and
   * `dictationLabel` / `dictationDisabled` are set on the hook instead.
   */
  voice?: VoiceInput;
  /** Controls placed at the right inside the field (e.g. a Send icon button). */
  actions?: ReactNode;
}

/** The mark under the words the provider is still revising. */
const INTERIM_STYLE: CSSProperties = {
  color: "transparent",
  backgroundColor: "var(--accent-soft)",
  borderRadius: "3px",
  // The text under this mark is transparent — it is the real textarea's text
  // that shows through — but a decoration colour is independent of it, so the
  // underline follows the words through every line break.
  textDecorationLine: "underline",
  textDecorationStyle: "dotted",
  textDecorationColor: "var(--accent)",
  textUnderlineOffset: "3px",
};

/**
 * Focus is elsewhere than the field, but only lent: to nothing, or to the
 * microphone — beside it, or wherever the parent placed it. Focus the user
 * moved to another control is theirs.
 */
function focusLent(field: HTMLTextAreaElement, wrapper: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  return (
    active !== field &&
    (active === null ||
      active === document.body ||
      (wrapper?.contains(active) ?? false) ||
      active.closest("[data-dictation-status]") !== null)
  );
}

export function VoiceTextarea({ voice, dictationLabel = "Dictate", dictationDisabled = false, ...props }: VoiceTextareaProps) {
  return voice ? (
    <VoiceField {...props} voice={voice} />
  ) : (
    <OwnVoiceField {...props} label={dictationLabel} dictationDisabled={dictationDisabled} />
  );
}

type FieldProps = Omit<VoiceTextareaProps, "voice" | "dictationLabel" | "dictationDisabled">;

/** A field with no parent-held dictation: it makes its own and puts the microphone beside itself. */
function OwnVoiceField({ label, dictationDisabled, ...props }: FieldProps & { label: string; dictationDisabled: boolean }) {
  const voice = useVoiceInput({ label, disabled: props.disabled || dictationDisabled });
  return <VoiceField {...props} voice={voice} microphone={<DictationButton dictation={voice} disabled={props.disabled || dictationDisabled} />} />;
}

function VoiceField({
  value,
  onValueChange,
  onChange,
  ref,
  className = "",
  wrapperClassName = "",
  voice: dictation,
  microphone,
  actions,
  disabled = false,
  style,
  ...textareaProps
}: FieldProps & { voice: VoiceInput; microphone?: ReactNode }) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef(value);
  /** The live reconciliation for the dictation in progress, if there is one. */
  const sessionRef = useRef<LiveTranscriptState | null>(null);
  /**
   * Where the selection belongs once a transcript-driven value has rendered,
   * and whether it is following the speech (and so may take focus back).
   */
  const caretRef = useRef<{ selection: TextSelection; follow: boolean } | null>(null);
  /** Where live transcription last put the caret; a caret still there is watching the words land. */
  const lastPlacedRef = useRef<number | null>(null);
  const [interim, setInterim] = useState<{ start: number; end: number } | null>(null);

  const attachRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      fieldRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  // A dictation reconciles against the value as it stands when each fragment
  // arrives, which is not the value captured when it started. A value that
  // arrives from outside — a parent clearing the draft on submit, a restored
  // draft — is reconciled exactly like a keystroke, so the live range can never
  // be left pointing at text that is no longer there.
  useEffect(() => {
    if (value === valueRef.current) return;
    valueRef.current = value;
    const session = sessionRef.current;
    if (!session || session.value === value) return;
    const reconciled = applyUserEdit(session, value);
    sessionRef.current = reconciled;
    setInterim(interimRange(reconciled));
  }, [value]);

  useEffect(() => {
    const pending = caretRef.current;
    if (pending === null) return;
    caretRef.current = null;
    const field = fieldRef.current;
    if (!field) return;
    // Focus comes back to the field when the caret is following the speech and
    // focus was only ever lent to the microphone — never taken from wherever
    // the user has moved on to.
    if (pending.follow && focusLent(field, wrapperRef.current)) field.focus();
    // Touched only when the rendered value left the selection somewhere other
    // than where it belongs: a caret the user is working with stays theirs.
    const { start, end } = pending.selection;
    if (field.selectionStart !== start || field.selectionEnd !== end) field.setSelectionRange(start, end);
  }, [value]);

  // The mark sits in a layer behind the text, so it has to scroll with it.
  useEffect(() => {
    const field = fieldRef.current;
    const mirror = mirrorRef.current;
    if (field && mirror) mirror.scrollTop = field.scrollTop;
  }, [value, interim]);

  /** Publish a reconciled state: the field's value, its mark, and where the selection goes. */
  const publish = useCallback(
    (next: LiveTranscriptState, selection: { selection: TextSelection; follow: boolean } | null) => {
      sessionRef.current = next;
      setInterim(interimRange(next));
      if (selection) caretRef.current = selection;
      if (next.value !== valueRef.current) {
        valueRef.current = next.value;
        onValueChange(next.value);
      }
    },
    [onValueChange],
  );

  const handleStart = useCallback(() => {
    const field = fieldRef.current;
    // An untouched field reports a caret at 0, which is not where the user
    // means to dictate into text they have not put a cursor in: speech
    // continues what is written rather than prefixing it.
    const focused = field !== null && typeof document !== "undefined" && document.activeElement === field;
    const begun = beginLiveTranscript(
      valueRef.current,
      focused ? field.selectionStart : undefined,
      focused ? field.selectionEnd : undefined,
    );
    lastPlacedRef.current = begun.caret;
    const caret = { start: begun.caret, end: begun.caret };
    publish(begun, begun.value !== valueRef.current ? { selection: caret, follow: true } : null);
  }, [publish]);

  const handleTranscript = useCallback(
    (event: TranscriptEvent) => {
      const session = sessionRef.current;
      if (!session) return;
      if (event.type === "committed") {
        // Only the speech-order chain changes; no text moves, so neither does the caret.
        publish(applyTranscriptCommit(session, event), null);
        return;
      }
      const next = event.type === "delta" ? applyTranscriptDelta(session, event) : applyTranscriptFinal(session, event);
      if (next.value === session.value && next.caret === session.caret) {
        publish(next, null);
        return;
      }
      const field = fieldRef.current;
      const lastPlaced = lastPlacedRef.current;
      // A field whose focus went to the microphone is still being watched,
      // wherever its selection was left: it reads as the caret speech placed.
      const current: TextSelection =
        field === null || (lastPlaced !== null && focusLent(field, wrapperRef.current))
          ? { start: lastPlaced ?? next.caret, end: lastPlaced ?? next.caret }
          : { start: field.selectionStart, end: field.selectionEnd };
      const selection = placeCursor(current, lastPlaced, next.caret, [textSplice(session.value, next.value)]);
      const follow = current.start === lastPlaced && current.end === lastPlaced;
      lastPlacedRef.current = next.caret;
      publish(next, { selection, follow });
    },
    [publish],
  );

  const handleEnd = useCallback(() => {
    const session = sessionRef.current;
    if (session) publish(endLiveTranscript(session), null);
    sessionRef.current = null;
    lastPlacedRef.current = null;
    setInterim(null);
  }, [publish]);

  // Kept current in an effect, like useDictation's own handlers, so a
  // dictation that started several renders ago reports into today's field.
  const bind = dictation.bind;
  useEffect(
    () => bind({ onStart: handleStart, onTranscript: handleTranscript, onEnd: handleEnd }),
    [bind, handleStart, handleTranscript, handleEnd],
  );

  // Both layers wrap identically or the mark drifts off its words, so the
  // padding the actions need is part of the shared class list.
  const fieldClassName = `${className} ${actions ? "pr-12" : ""}`;

  const box = (
    <div ref={wrapperRef} className="relative min-w-0 flex-1">
      {interim ? (
        <div
          ref={mirrorRef}
          aria-hidden="true"
          className={`${fieldClassName} pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words`}
          // Inline, not a utility class: the field's own colour utilities
          // would otherwise win by stylesheet order rather than by intent.
          style={{ ...style, color: "transparent" }}
        >
          {value.slice(0, interim.start)}
          <mark style={INTERIM_STYLE}>{value.slice(interim.start, interim.end)}</mark>
          {value.slice(interim.end)}
        </div>
      ) : null}
      <textarea
        {...textareaProps}
        ref={attachRef}
        value={value}
        disabled={disabled}
        style={interim ? { ...style, position: "relative", backgroundColor: "transparent" } : style}
        onScroll={(event) => {
          if (mirrorRef.current) mirrorRef.current.scrollTop = event.currentTarget.scrollTop;
          textareaProps.onScroll?.(event);
        }}
        onChange={(event) => {
          const next = event.target.value;
          // Typing during a dictation moves the live range rather than
          // fighting it: what the user writes is never recomputed from a
          // transcript, and a later fragment lands around it.
          const session = sessionRef.current;
          if (session) {
            const reconciled = applyUserEdit(session, next);
            sessionRef.current = reconciled;
            setInterim(interimRange(reconciled));
          }
          valueRef.current = next;
          onValueChange(next);
          onChange?.(event);
        }}
        onKeyDown={(event) => {
          // Escape abandons a dictation in progress. Words already
          // transcribed stay: the microphone closes, the text is the user's.
          if (event.key === "Escape" && dictation.busy) {
            event.preventDefault();
            dictation.cancel();
            return;
          }
          textareaProps.onKeyDown?.(event);
        }}
        className={fieldClassName}
      />
      {actions ? <span className="absolute bottom-2 right-2 flex items-center gap-1">{actions}</span> : null}
    </div>
  );

  return (
    <div className={wrapperClassName}>
      {/* The microphone sits beside the field, never over it. */}
      {microphone && dictation.supported ? (
        <div className="flex items-end gap-2">
          {box}
          {microphone}
        </div>
      ) : (
        box
      )}
      <DictationStatus dictation={dictation} />
    </div>
  );
}
