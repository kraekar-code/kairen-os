"use client";

import Link from "next/link";
import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AsciiFace } from "@/components/speech/ascii-face/ascii-face";
import type { VeqiPhase } from "@/components/speech/voice-phase";
import { SPEAKING_LEVEL, voicePhase } from "@/components/speech/voice-phase";
import { cx } from "./ui";

/**
 * Veqi Focus's avatar: Veqi's face drawn in characters, large, in the page's blues. It is
 * also the voice control: a click on Veqi (or on "Talk to Veqi") starts the
 * spoken conversation, another ends it. Its motion follows what Veqi is
 * doing: listening to the owner, thinking (a written answer is coming, or a
 * spoken question is out), speaking. With reduced motion, a still glow stands
 * in for the face.
 */

export interface FocusVoice {
  state: "idle" | "connecting" | "live" | "failed";
  error?: string;
  muted: boolean;
  waiting: boolean;
  levels: () => { you: number; veqi: number };
  toggleMute: () => void;
}

/** What the avatar shows when no call is running: Veqi thinking while an answer is written, at rest otherwise. */
export function restingPhase(busy: boolean): VeqiPhase {
  return busy ? "thinking" : "idle";
}

export const PHASE_LABELS: Record<VeqiPhase, string> = { idle: "Ready", listening: "Listening", thinking: "Thinking", speaking: "Speaking" };

function canAnimate(): boolean {
  if (typeof window === "undefined") return false;
  return !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

const noSubscription = () => () => {};

/** The face's scale factor in its canvas (it was 0.6, and 0.44 before that): a close-up, as in the voice panel, on the same canvas, halo and controls. */
export const FOCUS_FACE_SCALE = 1.5;

/**
 * Width of the avatar before any conversation text shows: 200% of its former `w-36 sm:w-56`
 * (144 / 224 px), held to what the thread area (a size container while the conversation is empty)
 * can hold with its paddings, talk button and status row, so the button shows without scrolling.
 * Never under 4rem: a very short window scrolls rather than lose the face.
 */
export const AVATAR_ALONE_SIZE = "w-[max(4rem,min(100%,14.4rem,calc((100cqh-12rem)/2.34)))] sm:w-[max(4rem,min(100%,22.4rem,calc((100cqh-12rem)/2.34)))]";

/**
 * Width of the avatar once the thread shows on its right: 150% of its former `w-[min(100%,26rem)]`,
 * held to what its column (a size container, veqi-focus.tsx) can hold: the avatar with its two clearances
 * is 2.34 widths tall, over 11rem of paddings, talk button and status row. Measured on the window instead,
 * the button landed on the composer.
 */
export const AVATAR_BESIDE_THREAD_SIZE = "w-[min(100%,31.2rem,calc((100cqh-11rem)/2.34))]";

const WAVE_SHAPE = [0.3, 0.55, 0.8, 1, 0.7, 0.45];

/** Bar height (px) for a bar of the wave at a voice level; the bars are 34 px tall and scaled down to this. */
function waveBarHeight(value: number, level: number): number {
  return 6 + 28 * value * Math.max(0.12, level);
}

/** The bars are scaled on the compositor, written straight from the frame loop: no React render or layout per frame. */
function Wave({ bars, mirrored }: { bars: RefObject<HTMLElement | null>; mirrored?: boolean }) {
  return (
    <span ref={bars} aria-hidden="true" className={cx("flex h-10 items-center gap-1", mirrored && "flex-row-reverse")}>
      {WAVE_SHAPE.map((value, index) => (
        <i key={index} className="h-[34px] w-[3px] origin-center rounded-full bg-accent opacity-80 will-change-transform" style={{ transform: `scaleY(${waveBarHeight(value, 0) / 34})` }} />
      ))}
    </span>
  );
}

function drawWave(bars: HTMLElement | null, level: number) {
  if (!bars) return;
  Array.from(bars.children).forEach((bar, index) => {
    (bar as HTMLElement).style.transform = `scaleY(${waveBarHeight(WAVE_SHAPE[index] ?? 0, level) / 34})`;
  });
}

const PILL =
  "flex items-center gap-3 rounded-full border border-accent/60 bg-accent px-6 py-3 text-sm font-semibold text-accent-foreground shadow-[0_0_40px_color-mix(in_oklab,var(--accent)_45%,transparent)] transition-colors hover:bg-accent-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:min-h-11";

function MicrophoneIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>

  );
}

export function VeqiFocusAvatar({ voice, busy, onToggleVoice, missingKey, compact = false, size = "lg" }: { voice: FocusVoice; busy: boolean; onToggleVoice: () => void; /** The provider whose API key the voice lacks: the pill says so and leads to where it is added. */ missingKey?: string; compact?: boolean; /** `md` on a phone's empty conversation, `lg` beside the thread. */ size?: "md" | "lg" }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<AsciiFace | null>(null);
  const latest = useRef({ voice, busy });
  const [phase, setPhase] = useState<VeqiPhase>("idle");
  const leftWave = useRef<HTMLElement>(null);
  const rightWave = useRef<HTMLElement>(null);
  const animated = useSyncExternalStore(noSubscription, canAnimate, () => false);
  const live = voice.state === "live";

  useEffect(() => {
    latest.current = { voice, busy };
  });

  // The phase and the voice level, every frame: the face and the waves follow them.
  useEffect(() => {
    let frame = 0;
    let veqiHeardAt = -Infinity;
    let shown = { phase: "idle" as VeqiPhase, level: 0 };
    let smoothed = 0;
    let last = performance.now();
    const loop = () => {
      frame = requestAnimationFrame(loop);
      const { voice: current, busy: writing } = latest.current;
      const { you, veqi } = current.levels();
      const now = performance.now();
      if (veqi > SPEAKING_LEVEL) veqiHeardAt = now;
      const next = current.state === "live" ? voicePhase({ live: true, waiting: current.waiting || writing, veqiHeardAgoMs: now - veqiHeardAt }) : restingPhase(writing);
      const voiceLevel = current.state === "live" && (next === "speaking" || next === "listening") ? (next === "speaking" ? veqi : you) : 0;
      if (scene.current) scene.current.state = next;
      // Fast attack, slower release, so the bars glide instead of jumping between frames.
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      smoothed += (voiceLevel - smoothed) * (1 - Math.exp(-dt * (voiceLevel > smoothed ? 20 : 8)));
      if (Math.abs(smoothed - shown.level) > 0.005) {
        drawWave(leftWave.current, smoothed);
        drawWave(rightWave.current, smoothed);
      }
      if (next !== shown.phase) setPhase(next);
      shown = { phase: next, level: smoothed };
    };
    loop();
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !animated) return;
    let disposed = false;
    let observer: ResizeObserver | undefined;
    void import("@/components/speech/ascii-face/ascii-face").then(({ AsciiFace }) => {
      if (disposed) return;
      const face = new AsciiFace(element, { scale: compact ? 0.5 : FOCUS_FACE_SCALE });
      face.level = () => {
        const { you, veqi } = latest.current.voice.levels();
        return face.state === "speaking" ? veqi : you;
      };
      scene.current = face;
      observer = new ResizeObserver(([entry]) => face.resize(entry.contentRect.width, entry.contentRect.height));
      observer.observe(element);
    });
    return () => {
      disposed = true;
      observer?.disconnect();
      scene.current?.dispose();
      scene.current = null;
    };
  }, [animated, compact]);

  const connecting = voice.state === "connecting";
  const toggleLabel = live || connecting ? "End the voice conversation with Veqi" : "Talk to Veqi";
  // No "Listening" caption: it carries nothing the waves do not already show.
  const status = live ? (voice.muted && phase === "listening" ? "Muted" : phase === "listening" ? undefined : PHASE_LABELS[phase]) : connecting ? "Connecting…" : busy ? "Thinking" : missingKey ? `Talking with Veqi uses an ${missingKey} API key.` : undefined;

  return (
    <div data-veqi-focus-avatar="" data-phase={phase} className={cx("mx-auto flex min-w-0 flex-col items-center text-center", compact ? "gap-2" : "w-full max-w-full gap-4 pt-4 pb-6")}>
      <div className={cx("mx-auto flex shrink-0 flex-col", compact ? "h-12 w-12" : cx("transition-[width] duration-500 ease-in-out motion-reduce:transition-none", size === "md" ? AVATAR_ALONE_SIZE : AVATAR_BESIDE_THREAD_SIZE))}>
      {/* The same room above the button as below it: the face reaches about 0.67 button widths past each edge, so it starts inside the frame and stays centred with the button. */}
      {animated && !compact ? <div aria-hidden="true" data-veqi-focus-avatar-clearance-top="" className="aspect-[100/67] w-full" /> : null}
      <button
        type="button"
        onClick={onToggleVoice}
        aria-label={toggleLabel}
        aria-pressed={live || connecting}
        className={cx("veqi-avatar-depth group relative block shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent", compact ? "h-12 w-12" : "aspect-square w-full")}
      >
        {animated ? (
          <>
            {/* The canvas overflows the button so the face has room around it; it is drawn at full opacity, with no mask over it.
                The face is sized by the canvas width (the smaller side), so the canvas is taller than wide (240% x 150%, same centre) and forehead and chin are not clipped. */}
            <canvas ref={canvas} aria-hidden="true" className="pointer-events-none absolute inset-x-[-25%] inset-y-[-70%] h-[240%] w-[150%]" />
          </>
        ) : (
          <span aria-hidden="true" className="absolute inset-[12%] rounded-full bg-[radial-gradient(circle_at_40%_35%,var(--accent-strong),var(--accent)_35%,var(--accent-soft)_70%,transparent_72%)] opacity-90 motion-safe:animate-pulse" />
        )}
        <span aria-hidden="true" className="pointer-events-none absolute inset-[18%] rounded-full opacity-0 ring-1 ring-accent/40 transition-opacity group-hover:opacity-100" />
      </button>
      {/* The face is drawn larger than the button (about 0.67 button widths past its bottom edge): this block holds that
          room in the layout, so the "Veqi" label and the button below start under the face, not on it. */}
      {animated && !compact ? <div aria-hidden="true" data-veqi-focus-avatar-clearance="" className="aspect-[100/67] w-full" /> : null}
      </div>
      {compact ? null : (
        <div className="mt-6 flex max-w-full items-center justify-center gap-3">
          <Wave bars={leftWave} mirrored />
          {missingKey && !live && !connecting ? (
            <Link href="/settings/connection" className={PILL}>
              <MicrophoneIcon />
              Add a key to talk
            </Link>
          ) : (
            <button type="button" onClick={onToggleVoice} aria-pressed={live || connecting} className={PILL}>
              <MicrophoneIcon />
              {live ? "End conversation" : connecting ? "Connecting…" : "Talk to Veqi"}
            </button>
          )}
          <Wave bars={rightWave} />
        </div>
      )}
      {/* Under the button, in a row that always holds one line: the label can change or vanish without moving the face or the button. */}
      {compact ? null : (
        <p role="status" data-veqi-focus-status="" className="-mt-2 h-5 text-sm leading-5 text-muted-foreground">
          {status}
        </p>
      )}
      {voice.state === "failed" && voice.error ? (
        <p role="alert" className="max-w-xs rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-strong">
          {voice.error}
        </p>
      ) : null}
    </div>
  );
}
