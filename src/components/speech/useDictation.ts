"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { pickRecordingMimeType } from "@/lib/speech/audio";
import { requestTranscription } from "@/lib/speech/client";
import {
  describeDictation,
  dictationReducer,
  INITIAL_DICTATION_STATE,
  isBusy,
  type DictationPresentation,
  type DictationState,
} from "@/lib/speech/dictation-state";
import { chooseDictationTransport } from "@/lib/speech/dictation-transport";
import { toSpeechFailure, type SpeechErrorCode } from "@/lib/speech/errors";
import {
  liveTranscriptionSupported,
  openLiveTranscription,
  type LiveTranscriber,
  type TranscriptEvent,
} from "./liveTranscriber";

/**
 * Everything a field hears from either transport. The recording transport
 * only ever sends one `final` for its single "recording" segment; the live one
 * also sends deltas, and commits carrying the `previous_item_id` chain.
 */
export type { TranscriptEvent };

/**
 * The one place in Kairen that touches a microphone (#106, #109). Every text
 * input gets dictation by composing this hook, so permission handling, the
 * recorder, the live session, cancellation and the release of the capture
 * device exist once.
 *
 * There is one microphone with two transports, not two microphones. Speaking
 * normally streams: words reach the field while the sentence is still being
 * spoken. When a deployment has streaming turned off, or the browser has no
 * audio worklet, or the session cannot be opened, the same button records and
 * transcribes on stop instead. The field cannot tell the difference — both
 * transports report the same transcript events — but the user is told which
 * one they got, and why, because it changes what they should expect to see:
 * a fallback is announced in the status line, never silent (mission #40).
 *
 * Audio never reaches Kairen's own storage on either path: a recording is held
 * in memory for one request, and a live session streams to the provider over a
 * socket Kairen only handed out a single-session credential for. The capture
 * device is stopped when dictation ends, is cancelled, hits its ceiling, or
 * the component unmounts.
 */

/** Recording ceiling for the batch transport; a longer passage is dictated in several passes. */
export const MAX_RECORDING_MS = 120_000;
/**
 * Streaming has no upload to keep small, so the ceiling is only there to stop
 * a microphone somebody forgot about.
 */
export const MAX_LIVE_MS = 600_000;
/** How long the closing notice stays before the control returns to idle. */
const COMPLETED_NOTICE_MS = 2_500;

export interface UseDictationOptions {
  /** The microphone is open: the field anchors the transcript at its caret. */
  onStart: () => void;
  /** Words for the field — a live hypothesis, a segment the provider settled — or a commit ordering them. */
  onTranscript: (event: TranscriptEvent) => void;
  /** Dictation is over: whatever is on screen is ordinary text from now on. */
  onEnd: () => void;
  /** Dictation is offered but inert (a disabled field, a request in flight). */
  disabled?: boolean;
  /** Accessible name of the microphone control, e.g. "Dictate your answer". */
  label?: string;
}

export interface Dictation {
  state: DictationState;
  presentation: DictationPresentation;
  /** False on a browser that cannot record at all; the control is not rendered. */
  supported: boolean;
  busy: boolean;
  start: () => void;
  /** Stop dictating and keep everything transcribed. */
  stop: () => void;
  /** Stop dictating without waiting for anything still in flight. */
  cancel: () => void;
  /** Toggle: starts when idle, stops while dictating. */
  toggle: () => void;
}

function canRecord(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.MediaRecorder !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

/**
 * A browser reports why capture failed by error name, not by a typed error:
 * a refused prompt and a machine with no microphone at all need different
 * things from the user, so they are told apart here.
 */
function captureFailureCode(error: unknown): SpeechErrorCode {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    return "permission_denied";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
    return "no_microphone";
  }
  return "unsupported";
}

export function useDictation({
  onStart,
  onTranscript,
  onEnd,
  disabled = false,
  label = "Dictate",
}: UseDictationOptions): Dictation {
  const [state, dispatch] = useReducer(dictationReducer, INITIAL_DICTATION_STATE);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const liveRef = useRef<LiveTranscriber | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const autoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * Identifies the current dictation. Every async continuation checks it, so
   * a cancelled or superseded run can never write into a field or move the
   * state of the run that replaced it.
   */
  const runRef = useRef(0);
  const mountedRef = useRef(true);
  /** The live ceiling is armed before `stop` is defined; this closes the loop. */
  const stopRef = useRef<() => void>(() => {});

  const handlersRef = useRef({ onStart, onTranscript, onEnd });
  // Kept current in an effect rather than during render, so a dictation that
  // started several renders ago still reports into today's field.
  useEffect(() => {
    handlersRef.current = { onStart, onTranscript, onEnd };
  }, [onStart, onTranscript, onEnd]);

  const releaseMicrophone = useCallback(() => {
    if (autoStopRef.current) {
      clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
    const live = liveRef.current;
    liveRef.current = null;
    live?.close();
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // A recorder already torn down by the browser needs nothing from us.
      }
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => {
    // Re-armed on every mount: React remounts a component in development, and
    // the cleanup below would otherwise leave the hook permanently unmounted.
    mountedRef.current = true;
    if (!canRecord()) dispatch({ type: "unsupported" });
    return () => {
      mountedRef.current = false;
      runRef.current += 1;
      abortRef.current?.abort();
      if (noticeRef.current) clearTimeout(noticeRef.current);
      releaseMicrophone();
    };
  }, [releaseMicrophone]);

  const fail = useCallback((error: unknown) => {
    if (!mountedRef.current) return;
    dispatch({ type: "failed", code: toSpeechFailure(error).code });
  }, []);

  /** The closing notice, after which the control goes quiet again. */
  const announceCompletion = useCallback(() => {
    dispatch({ type: "transcribed" });
    noticeRef.current = setTimeout(() => {
      if (mountedRef.current) dispatch({ type: "acknowledge" });
    }, COMPLETED_NOTICE_MS);
  }, []);

  const transcribe = useCallback(
    async (run: number, audio: Blob) => {
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const { text, language } = await requestTranscription(audio, { signal: controller.signal });
        if (run !== runRef.current || !mountedRef.current) return;
        const settled: TranscriptEvent = { type: "final", segment: "recording", text, language };
        handlersRef.current.onTranscript(settled);
        handlersRef.current.onEnd();
        announceCompletion();
      } catch (error) {
        if (run !== runRef.current) return;
        handlersRef.current.onEnd();
        fail(error);
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [announceCompletion, fail],
  );

  /**
   * Record now, transcribe on stop. Used when a live session is unavailable
   * for any reason — this is the whole of dictation as #106 shipped it, and it
   * stays the floor the feature never falls below.
   */
  const startRecording = useCallback(
    (run: number, stream: MediaStream, fallback: SpeechErrorCode) => {
      const mimeType = pickRecordingMimeType(
        typeof MediaRecorder.isTypeSupported === "function"
          ? (candidate) => MediaRecorder.isTypeSupported(candidate)
          : undefined,
      );
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      } catch {
        releaseMicrophone();
        if (run === runRef.current && mountedRef.current) dispatch({ type: "failed", code: "recording_failed" });
        return;
      }

      recorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        releaseMicrophone();
        if (run === runRef.current) dispatch({ type: "failed", code: "recording_failed" });
      };
      recorder.onstop = () => {
        const chunks = chunksRef.current;
        chunksRef.current = [];
        releaseMicrophone();
        if (run !== runRef.current || !mountedRef.current) return;
        const audio = new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" });
        if (audio.size === 0) {
          handlersRef.current.onEnd();
          dispatch({ type: "failed", code: "empty_audio" });
          return;
        }
        void transcribe(run, audio);
      };

      recorder.start();
      handlersRef.current.onStart();
      // Said out loud, not left for the user to infer from an empty field.
      dispatch({ type: "granted", fallback });
      autoStopRef.current = setTimeout(() => {
        if (run === runRef.current && recorderRef.current?.state === "recording") {
          dispatch({ type: "stop" });
          recorderRef.current.stop();
        }
      }, MAX_RECORDING_MS);
    },
    [releaseMicrophone, transcribe],
  );

  /**
   * Stream now, see the words as they are spoken. Returns null once streaming,
   * or why it could not, which is the signal to record instead.
   */
  const startStreaming = useCallback(
    async (run: number, stream: MediaStream): Promise<SpeechErrorCode | null> => {
      const supported = liveTranscriptionSupported();
      if (supported) dispatch({ type: "connect" });
      const choice = await chooseDictationTransport({
        supported,
        open: () =>
          openLiveTranscription({
            stream,
            handlers: {
              onTranscript: (event) => {
                if (run === runRef.current && mountedRef.current) handlersRef.current.onTranscript(event);
              },
              onInterrupted: () => {
                if (run === runRef.current && mountedRef.current) dispatch({ type: "interrupted" });
              },
              onResumed: () => {
                if (run === runRef.current && mountedRef.current) dispatch({ type: "granted", live: true });
              },
              onFailed: (code) => {
                if (run !== runRef.current || !mountedRef.current) return;
                // Whatever has already been transcribed stays in the field: a
                // failure ends the dictation, it does not undo it.
                releaseMicrophone();
                handlersRef.current.onEnd();
                dispatch({ type: "failed", code });
              },
            },
          }),
      });
      if (choice.transport === "recording") return choice.reason;

      const transcriber = choice.transcriber;
      if (run !== runRef.current || !mountedRef.current) {
        transcriber.close();
        return null;
      }

      liveRef.current = transcriber;
      handlersRef.current.onStart();
      dispatch({ type: "granted", live: true });
      autoStopRef.current = setTimeout(() => {
        if (run === runRef.current) stopRef.current();
      }, MAX_LIVE_MS);
      return null;
    },
    [releaseMicrophone],
  );

  const start = useCallback(() => {
    if (disabled || isBusy(state.status) || state.status === "unsupported") return;
    if (noticeRef.current) clearTimeout(noticeRef.current);
    const run = runRef.current + 1;
    runRef.current = run;
    dispatch({ type: "request" });

    void (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (error) {
        if (run !== runRef.current || !mountedRef.current) return;
        dispatch({ type: "failed", code: captureFailureCode(error) });
        return;
      }
      // The user cancelled, or the field went away, while the prompt was open:
      // the granted device is released immediately rather than left recording.
      if (run !== runRef.current || !mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;

      const fallback = await startStreaming(run, stream);
      if (fallback === null) return;
      if (run !== runRef.current || !mountedRef.current) {
        releaseMicrophone();
        return;
      }
      startRecording(run, stream, fallback);
    })();
  }, [disabled, releaseMicrophone, startRecording, startStreaming, state.status]);

  const stop = useCallback(() => {
    const live = liveRef.current;
    if (live) {
      const run = runRef.current;
      dispatch({ type: "stop" });
      void live.finish().finally(() => {
        if (liveRef.current === live) liveRef.current = null;
        releaseMicrophone();
        if (run !== runRef.current || !mountedRef.current) return;
        handlersRef.current.onEnd();
        announceCompletion();
      });
      return;
    }

    const recorder = recorderRef.current;
    if (recorder?.state === "recording") {
      dispatch({ type: "stop" });
      recorder.stop();
      return;
    }
    // Stopping before the microphone is actually open is a cancellation:
    // there is nothing recorded and nothing streamed to keep.
    if (state.status === "requesting-permission" || state.status === "connecting") {
      runRef.current += 1;
      releaseMicrophone();
      dispatch({ type: "cancel" });
    }
  }, [announceCompletion, releaseMicrophone, state.status]);

  useEffect(() => {
    stopRef.current = stop;
  }, [stop]);

  const cancel = useCallback(() => {
    const streaming = liveRef.current !== null;
    runRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    chunksRef.current = [];
    releaseMicrophone();
    // A cancelled recording never reached the field, so there is nothing to
    // settle. A cancelled live session already put words there, and they are
    // the user's to keep — cancelling stops the microphone, it does not erase.
    if (streaming) handlersRef.current.onEnd();
    dispatch({ type: "cancel" });
  }, [releaseMicrophone]);

  const presentation = useMemo(() => describeDictation(state, label), [state, label]);

  const toggle = useCallback(() => {
    if (presentation.intent === "stop") stop();
    else if (presentation.intent === "start") start();
  }, [presentation.intent, start, stop]);

  return {
    state,
    presentation,
    supported: state.status !== "unsupported",
    busy: isBusy(state.status),
    start,
    stop,
    cancel,
    toggle,
  };
}
